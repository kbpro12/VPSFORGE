'use strict';
// Process Guard: finds miners / temp-dir binaries / hogs / zombies, kills them (manual or auto).
const fs = require('fs'), path = require('path'), os = require('os'), express = require('express'), C = require('./core');
const { db, save, sh, httpErr, audit } = C;

const MINER_NAME = /^(xmrig|minerd|cpuminer|cgminer|bfgminer|ethminer|nbminer|t-rex|trex|lolminer|kdevtmpfsi|kinsing|nanominer|minergate|phoenixminer|gminer|teamredminer|srbminer)/i;
const MINER_ARGS = /stratum\+(tcp|ssl)|--donate-level|cryptonight/i;
const HARD = /^(systemd|init|sshd|tailscaled|containerd|dockerd|dbus-daemon|login|agetty|getty|rsyslogd|cron|polkitd|networkd-dispatcher|systemd-.*)$/; // never killed
const SOFT = /^(nginx|apache2|caddy|mysqld|mariadbd|postgres|redis-server|mongod|php-fpm.*|docker-proxy|containerd-shim.*|bash|sh|zsh|tmux|screen|sudo|su|script|ps)$/; // not flagged as hogs
const RE = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(\d+)\s+(.*)$/;
const SEV = { high: 0, med: 1, low: 2 };
const events = [];
const wrap = f => (q, s, n) => Promise.resolve(f(q, s, n)).catch(n);

async function scanAll() {
  const o = await sh('ps', ['-eo', 'pid,ppid,user:32,stat,pcpu,pmem,rss,etimes,args', '--no-headers']);
  const g = db.settings.guard;
  const rules = (g.rules || []).map(r => { try { return { re: new RegExp(r.pat, 'i'), note: r.pat }; } catch { return null; } }).filter(Boolean);
  const all = [], parent = new Map();
  for (const l of o.out.split('\n')) {
    const m = l.match(RE); if (!m) continue;
    all.push({ pid: +m[1], ppid: +m[2], user: m[3], stat: m[4], cpu: +m[5], mem: +m[6], rssMB: Math.round(+m[7] / 1024), age: +m[8], cmd: m[9] });
  }
  all.forEach(p => parent.set(p.pid, p.ppid));
  const mine = new Set(); let x = process.pid; while (x > 1 && !mine.has(x)) { mine.add(x); x = parent.get(x) || 0; } // panel + its parents
  for (const p of all) {
    p.name = path.basename(p.cmd.split(' ')[0]).replace(/:$/, '');
    p.kernel = p.cmd.startsWith('[');
    p.hard = p.pid <= 2 || p.kernel || mine.has(p.pid) || HARD.test(p.name);
    p.soft = SOFT.test(p.name); p.flags = [];
    if (p.kernel) continue;
    if (MINER_NAME.test(p.name) || MINER_ARGS.test(p.cmd)) p.flags.push({ k: 'miner', sev: 'high', why: 'Crypto-miner signature' });
    let exe = ''; try { exe = fs.readlinkSync('/proc/' + p.pid + '/exe'); } catch {}
    if (/^\/(tmp|var\/tmp|dev\/shm)\//.test(exe)) p.flags.push({ k: 'tmp', sev: 'med', why: 'Runs from temp dir: ' + exe.replace(' (deleted)', '') });
    if (p.stat[0] === 'Z') p.flags.push({ k: 'zombie', sev: 'low', why: `Zombie (dead, parent PID ${p.ppid})` });
    if (!p.soft && !p.hard && p.age >= 120) {
      if (p.cpu >= g.hogCpu) p.flags.push({ k: 'hog', sev: 'med', why: `High CPU (avg ${p.cpu}%)` });
      if (p.mem >= 40) p.flags.push({ k: 'hog', sev: 'med', why: `High RAM (${p.mem}%)` });
    }
    const rule = !p.hard && rules.find(r => r.re.test(p.cmd));
    if (rule) p.flags.push({ k: 'rule', sev: 'high', why: 'Matches your rule: ' + rule.note });
  }
  return all;
}
const pub = p => ({ pid: p.pid, ppid: p.ppid, user: p.user, cpu: p.cpu, mem: p.mem, rssMB: p.rssMB, age: p.age, name: p.name, cmd: p.cmd.slice(0, 220), flags: p.flags, hard: p.hard });
const worst = p => Math.min(...p.flags.map(f => SEV[f.sev]));

// ---- auto guard loop ----
const streak = new Map();
async function tick() {
  const g = db.settings.guard; if (!g.on) return;
  const all = await scanAll(), hogNow = new Set();
  for (const p of all) {
    if (p.hard || !p.flags.length) continue;
    let why = '';
    for (const f of p.flags) {
      if ((f.k === 'miner' && g.miners) || f.k === 'rule' || (f.k === 'tmp' && g.tmp)) why = f.why;
      if (f.k === 'hog' && g.hog) { hogNow.add(p.pid); if ((streak.get(p.pid) || 0) + 1 >= 3) why = f.why; }
    }
    if (why) {
      try {
        process.kill(p.pid, 'SIGKILL');
        events.unshift({ t: Date.now(), pid: p.pid, name: p.name, why }); events.length = Math.min(events.length, 50);
        audit('guard', 'auto_kill', `${p.pid} ${p.name}: ${why}`); C.notify(`🛡️ ${os.hostname()}: killed ${p.name} (PID ${p.pid}) - ${why}`);
      } catch {}
    }
  }
  for (const pid of [...streak.keys()]) if (!hogNow.has(pid)) streak.delete(pid);
  for (const pid of hogNow) streak.set(pid, (streak.get(pid) || 0) + 1);
}

// ---- routes ----
const router = express.Router();
router.get('/scan', wrap(async (q, s) => {
  const all = await scanAll(), flagged = all.filter(p => p.flags.length).sort((a, b) => worst(a) - worst(b) || b.cpu - a.cpu);
  s.json({ total: all.length, zombies: all.filter(p => p.stat[0] === 'Z').length, procs: flagged.map(pub), events, settings: db.settings.guard });
}));
router.post('/kill', wrap(async (q, s) => {
  const sig = ['KILL', 'TERM', 'CHLD'].includes(q.body.signal) ? q.body.signal : 'KILL';
  const pids = (Array.isArray(q.body.pids) ? q.body.pids : []).map(Number).filter(Number.isInteger).slice(0, 300);
  const all = await scanAll(), done = [], skip = [];
  for (const pid of pids) {
    const p = all.find(x => x.pid === pid);
    if (!p || (p.hard && sig !== 'CHLD')) { skip.push(pid); continue; }
    try { process.kill(pid, 'SIG' + sig); done.push(pid); audit(q.user.username, 'guard_' + sig.toLowerCase(), `${pid} ${p.name}`); } catch { skip.push(pid); }
  }
  s.json({ done, skip });
}));
router.put('/settings', wrap(async (q, s) => {
  const b = q.body || {}, rules = [];
  for (const r of (Array.isArray(b.rules) ? b.rules : []).slice(0, 30)) {
    const pat = String((r && r.pat) || '').slice(0, 120); if (!pat) continue;
    try { new RegExp(pat); } catch { throw httpErr(400, 'bad pattern: ' + pat); }
    rules.push({ pat });
  }
  db.settings.guard = { on: !!b.on, miners: !!b.miners, tmp: !!b.tmp, hog: !!b.hog, hogCpu: Math.min(Math.max(+b.hogCpu || 90, 20), 100), rules };
  save(); audit(q.user.username, 'guard_settings', b.on ? 'on' : 'off'); s.json({ ok: true });
}));

const BLOAT = {
  'snapd.service': 'Snap package daemon', 'snapd.socket': 'Snap socket', 'apport.service': 'Crash report collector', 'cups.service': 'Printing service',
  'cups-browsed.service': 'Printer discovery', 'avahi-daemon.service': 'mDNS / network discovery', 'bluetooth.service': 'Bluetooth', 'ModemManager.service': 'Modem manager',
  'packagekit.service': 'PackageKit', 'whoopsie.service': 'Error reporting', 'multipathd.service': 'Multipath storage', 'motd-news.timer': 'MOTD news fetcher',
  'fwupd.service': 'Firmware updater', 'udisks2.service': 'Disk auto-mount'
};
router.get('/bloat', wrap(async (q, s) => {
  const o = await sh('systemctl', ['list-units', '--all', '--plain', '--no-legend', '--type=service,socket,timer']);
  if (o.code && !o.out) return s.json({ error: 'systemd not available here', items: [] });
  const active = o.out.split('\n').map(l => l.trim().split(/\s+/)).filter(a => BLOAT[a[0]] && a[2] === 'active').map(a => a[0]);
  const items = await Promise.all(active.map(async n => {
    const m = (await sh('systemctl', ['show', n, '-p', 'MemoryCurrent', '--value'])).out.trim(); const b = /^\d+$/.test(m) && m.length < 16 ? +m : 0;
    return { name: n, desc: BLOAT[n], mem: b };
  }));
  s.json({ items });
}));
router.post('/bloat/disable', wrap(async (q, s) => {
  const n = String(q.body.name || ''); if (!BLOAT[n]) throw httpErr(400, 'not in the list');
  const o = await sh('systemctl', ['disable', '--now', n], { timeout: 60000 }); audit(q.user.username, 'bloat_disable', n);
  o.code ? s.status(500).json({ error: o.err.trim() }) : s.json({ ok: true });
}));

module.exports = { router, start: () => setInterval(() => tick().catch(() => {}), 30000).unref() };
