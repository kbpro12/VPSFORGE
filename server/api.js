'use strict';
const express = require('express'), fs = require('fs'), fsp = fs.promises, path = require('path'), os = require('os');
const crypto = require('crypto'), { spawn } = require('child_process'), bcrypt = require('bcryptjs'), multer = require('multer');
const C = require('./lib/core'), stats = require('./lib/stats');
const { db, save, sh, httpErr, audit, resolveIn, rel, duBytes, TENANT_ROOT, DATA, hasSystemd } = C;
const PORT = +process.env.PORT || 8088;
const router = express.Router(), admin = C.adminOnly;
const wrap = f => (q, s, n) => Promise.resolve(f(q, s, n)).catch(n);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clean = o => o.code && !o.out ? { error: (o.err || 'failed').trim().slice(0, 500) } : { out: (o.out + o.err).trim() };

// ================= public =================
const fails = new Map();
router.post('/login', wrap(async (q, s) => {
  const f = fails.get(q.ip) || { n: 0, until: 0 };
  if (f.until > Date.now()) throw httpErr(429, 'too many tries, wait 5 min');
  const { username = '', password = '' } = q.body || {};
  const u = db.users.find(x => x.username === String(username).toLowerCase() && !x.disabled);
  const ok = u && await bcrypt.compare(String(password), u.hash);
  if (!ok) {
    if (++f.n >= 8) { f.until = Date.now() + 300000; f.n = 0; }
    fails.set(q.ip, f); audit(String(username).slice(0, 40), 'login_fail', q.ip);
    throw httpErr(401, 'bad username or password');
  }
  fails.delete(q.ip);
  s.setHeader('Set-Cookie', `vf=${C.sign(u)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200` + (q.secure ? '; Secure' : ''));
  audit(u.username, 'login', q.ip); s.json({ ok: true });
}));
router.post('/logout', (q, s) => { s.setHeader('Set-Cookie', 'vf=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'); s.json({ ok: true }); });

// public share links  (mounted at /s/:id by index.js)
router.shareHandler = wrap(async (q, s) => {
  const L = db.shares.find(x => x.id === q.params.id);
  if (!L || L.exp < Date.now()) throw httpErr(404, 'link dead or expired');
  const file = resolveIn(L.root, L.rel); // re-check jail every time
  const st = await fsp.stat(file).catch(() => null);
  if (!st) throw httpErr(404, 'file gone');
  L.hits = (L.hits || 0) + 1; save();
  if (!st.isDirectory()) return s.download(file, path.basename(file), { dotfiles: 'allow' });
  tarStream(s, path.dirname(file), path.basename(file));
});
function tarStream(s, cwd, name) {
  s.setHeader('Content-Type', 'application/gzip');
  s.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\w.\-]/g, '_')}.tar.gz"`);
  const p = spawn('tar', ['czf', '-', '-C', cwd, '--', name]);
  p.stdout.pipe(s); p.on('error', () => s.end()); s.on('close', () => p.kill());
}

// ================= everything below needs login =================
router.use(C.auth);
const home = u => u.role === 'admin' ? (db.settings.fsRoot || '/') : u.home;

router.get('/me', (q, s) => s.json({ username: q.user.username, role: q.user.role, limits: q.user.limits || null, host: os.hostname() }));
router.get('/me/usage', wrap(async (q, s) => {
  const u = q.user; if (u.role === 'admin') return s.json({});
  const p = await sh('pgrep', ['-c', '-u', u.linux]);
  s.json({ disk: await duBytes(u.home, true), limits: u.limits, procs: parseInt(p.out) || 0, linux: u.linux });
}));
router.post('/me/password', wrap(async (q, s) => {
  const { old, pw } = q.body || {};
  if (!(await bcrypt.compare(String(old || ''), q.user.hash))) throw httpErr(403, 'old password wrong');
  C.checkPw(pw);
  q.user.hash = await bcrypt.hash(pw, 11);
  if (q.user.role === 'tenant') await sh('chpasswd', [], { input: `${q.user.linux}:${pw}\n` });
  save(); audit(q.user.username, 'password_change'); s.json({ ok: true });
}));

// ---------- dashboard ----------
router.get('/stats', admin, (q, s) => s.json(stats.last()));
router.get('/sysinfo', admin, wrap(async (q, s) => {
  const features = {}; for (const c of ['docker', 'ufw', 'tailscale', 'crontab']) features[c] = await C.has(c);
  let pretty = ''; try { pretty = (fs.readFileSync('/etc/os-release', 'utf8').match(/^PRETTY_NAME="?([^"\n]*)/m) || [])[1] || ''; } catch {}
  s.json({ host: os.hostname(), os: pretty, kernel: `${os.release()} ${os.arch()}`, cpu: (os.cpus()[0] || {}).model, cores: os.cpus().length, mem: os.totalmem(), node: process.version, systemd: hasSystemd, features, uptime: os.uptime() });
}));

// ---------- files ----------
const P = (q, p) => resolveIn(home(q.user), p);
const chownT = async (q, f) => { if (q.user.role !== 'admin') await fsp.chown(f, q.user.uid, q.user.gid).catch(() => {}); };
async function quotaLeft(u) { return u.role === 'admin' || !u.limits.disk ? Infinity : u.limits.disk * 1048576 - await duBytes(u.home, true); }

router.get('/fs/list', wrap(async (q, s) => {
  const dir = P(q, q.query.path);
  const ents = await fsp.readdir(dir, { withFileTypes: true });
  const items = (await Promise.all(ents.map(async e => {
    try { const st = await fsp.lstat(path.join(dir, e.name)); return { name: e.name, dir: e.isDirectory(), link: e.isSymbolicLink(), size: st.size, mtime: st.mtimeMs, mode: (st.mode & 0o777).toString(8) }; }
    catch { return null; }
  }))).filter(Boolean).sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name));
  s.json({ path: rel(home(q.user), dir), items });
}));
router.get('/fs/read', wrap(async (q, s) => {
  const f = P(q, q.query.path), st = await fsp.stat(f);
  if (!st.isFile()) throw httpErr(400, 'not a file'); if (st.size > 2097152) throw httpErr(413, 'file > 2MB, download it');
  s.json({ content: await fsp.readFile(f, 'utf8') });
}));
router.post('/fs/write', wrap(async (q, s) => {
  const f = P(q, q.body.path); const body = String(q.body.content ?? '');
  if (q.user.role !== 'admin' && Buffer.byteLength(body) > await quotaLeft(q.user)) throw httpErr(413, 'quota full');
  const isNew = !fs.existsSync(f); await fsp.writeFile(f, body); if (isNew) await chownT(q, f);
  audit(q.user.username, 'file_write', q.body.path); s.json({ ok: true });
}));
router.post('/fs/mkdir', wrap(async (q, s) => {
  const d = P(q, q.body.path); await fsp.mkdir(d, { recursive: true }); await chownT(q, d); s.json({ ok: true });
}));
router.post('/fs/rename', wrap(async (q, s) => {
  const src = P(q, q.body.path), to = String(q.body.to || '');
  if (!to || /[\/\\\0]/.test(to) || to === '..' || to === '.') throw httpErr(400, 'bad name');
  const dest = path.join(path.dirname(src), to); P(q, rel(home(q.user), dest));
  await fsp.rename(src, dest); audit(q.user.username, 'file_rename', `${q.body.path} -> ${to}`); s.json({ ok: true });
}));
router.post('/fs/delete', wrap(async (q, s) => {
  const f = P(q, q.body.path); if (f === path.resolve(home(q.user)) || f === '/') throw httpErr(400, 'cannot delete root');
  await fsp.rm(f, { recursive: true, force: true }); audit(q.user.username, 'file_delete', q.body.path); s.json({ ok: true });
}));
router.get('/fs/download', wrap(async (q, s) => {
  const f = P(q, q.query.path), st = await fsp.stat(f);
  if (st.isDirectory()) return tarStream(s, path.dirname(f), path.basename(f) || 'root');
  s.download(f, path.basename(f), { dotfiles: 'allow' });
}));
const upload = multer({ storage: multer.diskStorage({ destination: path.join(DATA, 'tmp'), filename: (q, f, cb) => cb(null, crypto.randomUUID()) }), limits: { fileSize: 10 * 1024 ** 3 } });
router.post('/fs/upload', wrap(async (q, s, n) => {
  P(q, q.query.path);
  if (Number(q.headers['content-length'] || 0) > await quotaLeft(q.user)) throw httpErr(413, 'quota full');
  n();
}), upload.array('files'), wrap(async (q, s) => {
  const dir = P(q, q.query.path); let n = 0;
  for (const f of q.files) {
    const name = path.basename(f.originalname).replace(/[\x00-\x1f\/\\]/g, '_') || 'file';
    const dest = path.join(dir, name);
    try { await fsp.rename(f.path, dest); } catch { await fsp.copyFile(f.path, dest); await fsp.unlink(f.path); }
    await chownT(q, dest); n++;
  }
  audit(q.user.username, 'upload', `${n} file(s) -> ${q.query.path}`); s.json({ ok: true, n });
}));

// ---------- share links ----------
router.post('/share', wrap(async (q, s) => {
  const full = P(q, q.body.path); await fsp.stat(full);
  const mins = Math.min(Math.max(+q.body.minutes || 60, 1), 60 * 24 * 30);
  const L = { id: crypto.randomBytes(12).toString('base64url'), owner: q.user.username, root: home(q.user), rel: rel(home(q.user), full), exp: Date.now() + mins * 60000, hits: 0 };
  db.shares.push(L); save(); audit(q.user.username, 'share', L.rel); s.json({ id: L.id });
}));
router.get('/shares', (q, s) => {
  db.shares = db.shares.filter(x => x.exp > Date.now());
  s.json(db.shares.filter(x => q.user.role === 'admin' || x.owner === q.user.username).map(x => ({ id: x.id, owner: x.owner, rel: x.rel, exp: x.exp, hits: x.hits })));
});
router.delete('/shares/:id', (q, s) => {
  db.shares = db.shares.filter(x => !(x.id === q.params.id && (q.user.role === 'admin' || x.owner === q.user.username))); save(); s.json({ ok: true });
});

// ---------- slices (tenants) ----------
const pubT = u => ({ id: u.id, username: u.username, linux: u.linux, limits: u.limits, disabled: !!u.disabled, created: u.created });
async function applyLimits(u) {
  if (!hasSystemd) return;
  const { cpu, mem } = u.limits;
  await sh('systemctl', ['set-property', `user-${u.uid}.slice`, cpu ? `CPUQuota=${cpu}%` : 'CPUQuota=', mem ? `MemoryMax=${mem}M` : 'MemoryMax=infinity', 'TasksMax=1024']);
}
const lim = b => ({ cpu: Math.min(Math.max(+b.cpu || 0, 0), 6400), mem: Math.max(+b.mem || 0, 0), disk: Math.max(+b.disk || 0, 0) });
router.get('/tenants', admin, wrap(async (q, s) => {
  const out = [];
  for (const u of db.users.filter(x => x.role === 'tenant')) out.push({ ...pubT(u), disk: await duBytes(u.home), procs: parseInt((await sh('pgrep', ['-c', '-u', u.linux])).out) || 0 });
  s.json(out);
}));
router.post('/tenants', admin, wrap(async (q, s) => {
  const b = q.body || {}, name = String(b.username || '').toLowerCase();
  if (!/^[a-z][a-z0-9_-]{2,20}$/.test(name)) throw httpErr(400, 'username: 3-21 chars a-z 0-9 _ -');
  C.checkPw(b.password);
  if (db.users.some(x => x.username === name)) throw httpErr(409, 'name taken');
  const linux = 'vf_' + name, home = path.join(TENANT_ROOT, name);
  fs.mkdirSync(TENANT_ROOT, { recursive: true, mode: 0o755 });
  const o = await sh('useradd', ['-m', '-d', home, '-s', '/bin/bash', linux]); if (o.code) throw httpErr(500, o.err.trim());
  await sh('chpasswd', [], { input: `${linux}:${b.password}\n` });
  fs.chmodSync(home, 0o750);
  const st = fs.statSync(home);
  if (b.sshKey && /^(ssh-|ecdsa-|sk-)[^\r\n]+$/.test(String(b.sshKey).trim())) {
    const d = path.join(home, '.ssh'); fs.mkdirSync(d, { mode: 0o700 }); fs.writeFileSync(path.join(d, 'authorized_keys'), b.sshKey.trim() + '\n', { mode: 0o600 });
    await sh('chown', ['-R', `${st.uid}:${st.gid}`, d]);
  }
  const u = { id: crypto.randomUUID(), username: name, hash: await bcrypt.hash(b.password, 11), role: 'tenant', linux, home, uid: st.uid, gid: st.gid, limits: lim(b), created: Date.now() };
  db.users.push(u); save(); await applyLimits(u); audit(q.user.username, 'slice_create', name); s.json(pubT(u));
}));
router.patch('/tenants/:id', admin, wrap(async (q, s) => {
  const u = db.users.find(x => x.id === q.params.id && x.role === 'tenant'); if (!u) throw httpErr(404, 'no slice');
  const b = q.body || {};
  if (b.cpu !== undefined || b.mem !== undefined || b.disk !== undefined) { u.limits = lim({ ...u.limits, ...b }); await applyLimits(u); }
  if (b.password) { C.checkPw(b.password); u.hash = await bcrypt.hash(b.password, 11); await sh('chpasswd', [], { input: `${u.linux}:${b.password}\n` }); }
  if (b.disabled !== undefined) { u.disabled = !!b.disabled; await sh('usermod', [u.disabled ? '-L' : '-U', u.linux]); if (u.disabled) await sh('pkill', ['-KILL', '-u', u.linux]); }
  save(); audit(q.user.username, 'slice_edit', u.username); s.json(pubT(u));
}));
router.delete('/tenants/:id', admin, wrap(async (q, s) => {
  const u = db.users.find(x => x.id === q.params.id && x.role === 'tenant'); if (!u) throw httpErr(404, 'no slice');
  await require('./run').purgeOwner(u.id); await sh('pkill', ['-KILL', '-u', u.linux]); await sh('userdel', q.query.keep ? [u.linux] : ['-r', u.linux]);
  db.users = db.users.filter(x => x !== u); db.shares = db.shares.filter(x => x.owner !== u.username); save();
  audit(q.user.username, 'slice_delete', u.username); s.json({ ok: true });
}));

// ---------- processes ----------
router.get('/processes', wrap(async (q, s) => {
  const o = await sh('ps', ['-eo', 'pid,user:32,pcpu,pmem,etime,args', '--sort=-pcpu', '--no-headers']);
  let rows = o.out.split('\n').map(l => l.match(/^\s*(\d+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(\S+)\s+(.*)$/)).filter(Boolean)
    .map(m => ({ pid: +m[1], user: m[2], cpu: +m[3], mem: +m[4], time: m[5], cmd: m[6].slice(0, 160) }));
  if (q.user.role !== 'admin') rows = rows.filter(r => r.user === q.user.linux);
  s.json(rows.slice(0, 150));
}));
router.post('/processes/kill', wrap(async (q, s) => {
  const pid = +q.body.pid, sig = String(q.body.signal || 'TERM');
  if (!Number.isInteger(pid) || pid < 2 || !['TERM', 'KILL', 'HUP', 'STOP', 'CONT'].includes(sig)) throw httpErr(400, 'bad request');
  if (q.user.role !== 'admin' && (await sh('ps', ['-o', 'user=', '-p', String(pid)])).out.trim() !== q.user.linux) throw httpErr(403, 'not your process');
  try { process.kill(pid, 'SIG' + sig); } catch (e) { throw httpErr(400, e.message); }
  audit(q.user.username, 'kill', `${pid} ${sig}`); s.json({ ok: true });
}));

// ---------- services ----------
const unit = n => { if (!/^[\w@.\-]+$/.test(n)) throw httpErr(400, 'bad name'); return n; };
router.get('/services', admin, wrap(async (q, s) => {
  const o = await sh('systemctl', ['list-units', '--type=service', '--all', '--no-pager', '--plain', '--no-legend']);
  if (o.code && !o.out) return s.json({ error: 'systemd not available here', items: [] });
  s.json({ items: o.out.split('\n').filter(Boolean).map(l => { const m = l.trim().match(/^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/); return m && { name: m[1], load: m[2], active: m[3], sub: m[4], desc: m[5] }; }).filter(Boolean) });
}));
router.post('/services/:name/:action', admin, wrap(async (q, s) => {
  if (!['start', 'stop', 'restart', 'enable', 'disable'].includes(q.params.action)) throw httpErr(400, 'bad action');
  const o = await sh('systemctl', [q.params.action, unit(q.params.name)], { timeout: 60000 });
  audit(q.user.username, 'service_' + q.params.action, q.params.name); o.code ? s.status(500).json({ error: o.err.trim() }) : s.json({ ok: true });
}));
router.get('/services/:name/logs', admin, wrap(async (q, s) => s.json(clean(await sh('journalctl', ['-u', unit(q.params.name), '-n', '300', '--no-pager'])))));

// ---------- docker ----------
const dk = id => { if (!/^[\w.\-]+$/.test(id)) throw httpErr(400, 'bad id'); return id; };
router.get('/docker', admin, wrap(async (q, s) => {
  const o = await sh('docker', ['ps', '-a', '--format', '{{json .}}']);
  if (o.code) return s.json({ error: o.err.trim().slice(0, 300), items: [] });
  s.json({ items: o.out.split('\n').filter(Boolean).map(l => { try { const j = JSON.parse(l); return { id: j.ID, name: j.Names, image: j.Image, state: j.State, status: j.Status, ports: j.Ports }; } catch { return null; } }).filter(Boolean) });
}));
router.post('/docker/:id/:action', admin, wrap(async (q, s) => {
  const a = q.params.action; if (!['start', 'stop', 'restart', 'rm'].includes(a)) throw httpErr(400, 'bad action');
  const o = await sh('docker', a === 'rm' ? ['rm', '-f', dk(q.params.id)] : [a, dk(q.params.id)], { timeout: 60000 });
  audit(q.user.username, 'docker_' + a, q.params.id); o.code ? s.status(500).json({ error: o.err.trim() }) : s.json({ ok: true });
}));
router.get('/docker/:id/logs', admin, wrap(async (q, s) => s.json(clean(await sh('docker', ['logs', '--tail', '300', dk(q.params.id)])))));

// ---------- network: ports, firewall, tailscale ----------
router.get('/ports', admin, wrap(async (q, s) => s.json(clean(await sh('ss', ['-tulpnH'])))));
router.get('/firewall', admin, wrap(async (q, s) => { const o = await sh('ufw', ['status', 'numbered']); s.json({ raw: (o.out || o.err).trim() }); }));
router.post('/firewall/rule', admin, wrap(async (q, s) => {
  const { port, proto = 'tcp', action = 'allow', from = '' } = q.body || {};
  if (!/^\d{1,5}(:\d{1,5})?$/.test(String(port)) || !['tcp', 'udp', 'any'].includes(proto) || !['allow', 'deny', 'limit'].includes(action) || (from && !/^[0-9a-fA-F:.\/]+$/.test(from))) throw httpErr(400, 'bad rule');
  const args = from ? [action, 'from', from, 'to', 'any', 'port', String(port)].concat(proto === 'any' ? [] : ['proto', proto]) : [action, proto === 'any' ? String(port) : `${port}/${proto}`];
  const o = await sh('ufw', args); audit(q.user.username, 'firewall', args.join(' ')); o.code ? s.status(500).json({ error: o.err.trim() }) : s.json({ ok: true });
}));
router.post('/firewall/delete', admin, wrap(async (q, s) => {
  const n = +q.body.n; if (!Number.isInteger(n) || n < 1) throw httpErr(400, 'bad number');
  const o = await sh('ufw', ['--force', 'delete', String(n)]); audit(q.user.username, 'firewall_delete', n); o.code ? s.status(500).json({ error: o.err.trim() }) : s.json({ ok: true });
}));
router.post('/firewall/power', admin, wrap(async (q, s) => {
  if (q.body.on) { await sh('ufw', ['allow', '22/tcp']); await sh('ufw', ['allow', 'in', 'on', 'tailscale0']); } // do not lock yourself out
  const o = await sh('ufw', q.body.on ? ['--force', 'enable'] : ['disable']); audit(q.user.username, 'firewall_power', q.body.on);
  o.code ? s.status(500).json({ error: o.err.trim() }) : s.json({ ok: true });
}));

const ts = (a, o) => sh('tailscale', a, o);
router.get('/tailscale', admin, wrap(async (q, s) => {
  const o = await ts(['status', '--json']);
  let j; try { j = JSON.parse(o.out); } catch { return s.json({ installed: !/ENOENT|not found/.test(o.err), state: 'Unavailable', error: o.err.trim().slice(0, 300) }); }
  const dns = x => (x || '').replace(/\.$/, '');
  s.json({ installed: true, state: j.BackendState, ips: (j.Self && j.Self.TailscaleIPs) || [], dns: dns(j.Self && j.Self.DNSName), host: j.Self && j.Self.HostName, authUrl: j.AuthURL || '', tailnet: j.CurrentTailnet && j.CurrentTailnet.Name,
    peers: Object.values(j.Peer || {}).map(p => ({ name: p.HostName, dns: dns(p.DNSName), ips: p.TailscaleIPs || [], os: p.OS, online: p.Online })) });
}));
router.post('/tailscale/up', admin, wrap(async (q, s) => {
  const { authKey, hostname, ssh = true } = q.body || {}; const args = ['up'];
  if (authKey) { if (!/^tskey-[\w-]+$/.test(authKey)) throw httpErr(400, 'bad auth key'); args.push('--authkey=' + authKey); }
  if (hostname) { if (!/^[a-z0-9-]{1,40}$/i.test(hostname)) throw httpErr(400, 'bad hostname'); args.push('--hostname=' + hostname); }
  if (ssh) args.push('--ssh');
  const p = spawn('tailscale', args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', dead = false;
  p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d); p.on('error', e => { out += e.message; dead = true; }); p.on('exit', () => dead = true); p.unref();
  for (let i = 0; i < 40 && !dead && !/https:\/\/login\.tailscale\.com\S+/.test(out); i++) await sleep(300);
  audit(q.user.username, 'tailscale_up'); const m = out.match(/https:\/\/login\.tailscale\.com\S+/);
  s.json({ url: m ? m[0] : '', out: out.slice(-400) });
}));
router.post('/tailscale/down', admin, wrap(async (q, s) => { audit(q.user.username, 'tailscale_down'); s.json(clean(await ts(['down']))); }));
router.post('/tailscale/serve', admin, wrap(async (q, s) => { s.json(clean(await ts(q.body.on ? ['serve', '--bg', `http://127.0.0.1:${PORT}`] : ['serve', 'reset']))); }));

// ---------- cron ----------
router.get('/cron', admin, wrap(async (q, s) => { const o = await sh('crontab', ['-l']); s.json({ text: o.code ? '' : o.out }); }));
router.put('/cron', admin, wrap(async (q, s) => {
  let t = String(q.body.text || ''); if (t && !t.endsWith('\n')) t += '\n';
  const o = await sh('crontab', ['-'], { input: t }); audit(q.user.username, 'cron_save'); o.code ? s.status(400).json({ error: o.err.trim() }) : s.json({ ok: true });
}));

// ---------- app store + tweaks ----------
const dkr = 'command -v docker >/dev/null || { echo "Docker missing: install the Docker app first"; exit 1; }\n';
// Docker apps bind to your Tailscale IP when available (private), else 0.0.0.0. ports: [host, container, 'pub'?, proto?]
const BIND = 'BIND=$(tailscale ip -4 2>/dev/null | head -n1); { [ -n "$BIND" ] && ip -4 addr show 2>/dev/null | grep -q "$BIND"; } || BIND=0.0.0.0\n';
const dk8 = (name, image, ports, extra = '', url = 0) => dkr + BIND + `docker rm -f ${name} >/dev/null 2>&1\ndocker run -d --restart=always --name ${name} ${ports.map(([h, c, pub, pr]) => `-p ${pub ? '0.0.0.0' : '$BIND'}:${h}:${c}${pr ? '/' + pr : ''}`).join(' ')} ${extra} ${image} && echo "✔ ${name} is running"${url ? ` && echo "Open: http://$BIND:${url}"` : ''}`;
const apt = pk => `apt-get update && apt-get install -y ${pk}`;
const APPS = [
  // ---- runtimes ----
  { id: 'docker', c: 'Runtime', n: 'Docker', i: '🐳', d: 'Container engine (needed for Docker apps)', run: 'curl -fsSL https://get.docker.com | sh' },
  { id: 'node', c: 'Runtime', n: 'Node.js 22', i: '🟩', d: 'JavaScript runtime', run: 'curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs' },
  { id: 'pm2', c: 'Runtime', n: 'PM2', i: '♻️', d: 'Node process manager (needs Node.js)', run: 'npm install -g pm2 && pm2 -v' },
  { id: 'python', c: 'Runtime', n: 'Python + venv', i: '🐍', d: 'Python 3, pip, venv', run: apt('python3 python3-pip python3-venv') },
  { id: 'java', c: 'Runtime', n: 'Java (JRE)', i: '☕', d: 'Default headless Java runtime', run: apt('default-jre-headless') },
  { id: 'go', c: 'Runtime', n: 'Go', i: '🐹', d: 'Go compiler from apt', run: apt('golang-go') },
  { id: 'php', c: 'Runtime', n: 'PHP + Composer', i: '🐘', d: 'PHP-FPM, common extensions, Composer', run: apt('php-cli php-fpm php-mysql php-curl php-mbstring php-xml php-zip composer') },
  { id: 'bun', c: 'Runtime', n: 'Bun', i: '🥟', d: 'Fast JS runtime and bundler', run: 'apt-get install -y unzip && curl -fsSL https://bun.sh/install | bash' },
  { id: 'rust', c: 'Runtime', n: 'Rust (rustup)', i: '🦀', d: 'Rust toolchain', run: "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y" },
  // ---- web ----
  { id: 'nginx', c: 'Web', n: 'Nginx', i: '🌐', d: 'Web server / reverse proxy', run: apt('nginx') },
  { id: 'certbot', c: 'Web', n: 'Certbot', i: '🔒', d: 'Free HTTPS certificates', run: apt('certbot') },
  { id: 'npm', c: 'Web', n: 'Nginx Proxy Manager', i: '🔀', d: 'Proxy + SSL with a web UI (admin :81)', run: dk8('npm', 'jc21/nginx-proxy-manager:latest', [[80, 80, 1], [443, 443, 1], [81, 81]], '-v npm-data:/data -v npm-letsencrypt:/etc/letsencrypt', 81) },
  // ---- databases ----
  { id: 'mariadb', c: 'Database', n: 'MariaDB', i: '🗄️', d: 'MySQL-compatible database (localhost)', run: apt('mariadb-server') + ' && systemctl enable --now mariadb' },
  { id: 'redis', c: 'Database', n: 'Redis', i: '🧠', d: 'In-memory cache (localhost)', run: apt('redis-server') + ' && systemctl enable --now redis-server' },
  { id: 'postgres', c: 'Database', n: 'PostgreSQL 16', i: '🐘', d: 'Container on localhost:5432, random password', run: dkr + 'PW=$(openssl rand -hex 12); docker rm -f postgres >/dev/null 2>&1; docker run -d --restart=always --name postgres -e POSTGRES_PASSWORD=$PW -p 127.0.0.1:5432:5432 -v pgdata:/var/lib/postgresql/data postgres:16 && echo "POSTGRES PASSWORD: $PW"' },
  { id: 'mongo', c: 'Database', n: 'MongoDB 7', i: '🍃', d: 'Container on localhost:27017', run: dkr + 'docker rm -f mongo >/dev/null 2>&1; docker run -d --restart=always --name mongo -p 127.0.0.1:27017:27017 -v mongo-data:/data/db mongo:7 && echo "✔ mongo is running"' },
  // ---- docker apps ----
  { id: 'portainer', c: 'Docker apps', n: 'Portainer', i: '⚓', d: 'Docker web UI (https :9443)', run: dk8('portainer', 'portainer/portainer-ce:latest', [[9443, 9443]], '-v /var/run/docker.sock:/var/run/docker.sock -v portainer_data:/data', 9443) },
  { id: 'vaultwarden', c: 'Docker apps', n: 'Vaultwarden', i: '🔐', d: 'Bitwarden-compatible password manager (:8081)', run: dk8('vaultwarden', 'vaultwarden/server:latest', [[8081, 80]], '-v vw-data:/data', 8081) },
  { id: 'gitea', c: 'Docker apps', n: 'Gitea', i: '🍵', d: 'Self-hosted Git (:3000, ssh :2222)', run: dk8('gitea', 'gitea/gitea:latest', [[3000, 3000], [2222, 22]], '-v gitea-data:/data', 3000) },
  { id: 'nextcloud', c: 'Docker apps', n: 'Nextcloud', i: '☁️', d: 'Your own cloud storage (:8083)', run: dk8('nextcloud', 'nextcloud:latest', [[8083, 80]], '-v nextcloud-data:/var/www/html', 8083) },
  { id: 'filebrowser', c: 'Docker apps', n: 'File Browser', i: '📁', d: 'Web file manager for /srv (:8082)', run: dk8('filebrowser', 'filebrowser/filebrowser:latest', [[8082, 80]], '-v /srv:/srv -v fb-db:/database -e FB_DATABASE=/database/filebrowser.db', 8082) },
  { id: 'n8n', c: 'Docker apps', n: 'n8n', i: '🔗', d: 'Workflow automation (:5678)', run: dk8('n8n', 'n8nio/n8n:latest', [[5678, 5678]], '-v n8n-data:/home/node/.n8n -e N8N_SECURE_COOKIE=false', 5678) },
  { id: 'memos', c: 'Docker apps', n: 'Memos', i: '📝', d: 'Lightweight notes (:5230)', run: dk8('memos', 'neosmemo/memos:stable', [[5230, 5230]], '-v memos-data:/var/opt/memos', 5230) },
  { id: 'jellyfin', c: 'Docker apps', n: 'Jellyfin', i: '🎬', d: 'Media server, media in /srv/media (:8096)', run: dk8('jellyfin', 'jellyfin/jellyfin:latest', [[8096, 8096]], '-v jf-config:/config -v jf-cache:/cache -v /srv/media:/media', 8096) },
  { id: 'ollama', c: 'Docker apps', n: 'Ollama (local AI)', i: '🤖', d: 'Run LLMs locally. Needs lots of RAM (:11434)', run: dk8('ollama', 'ollama/ollama:latest', [[11434, 11434]], '-v ollama:/root/.ollama', 11434) },
  { id: 'minecraft', c: 'Docker apps', n: 'Minecraft Java', i: '⛏️', d: 'Server on public port 25565 (accepts EULA)', run: dk8('minecraft', 'itzg/minecraft-server', [[25565, 25565, 1]], '-e EULA=TRUE -v mc-data:/data') },
  { id: 'bedrock', c: 'Docker apps', n: 'Minecraft Bedrock', i: '🧱', d: 'Phone/console edition, UDP 19132 (accepts EULA)', run: dk8('bedrock', 'itzg/minecraft-bedrock-server', [[19132, 19132, 1, 'udp']], '-e EULA=TRUE -v bedrock-data:/data') },
  { id: 'codeserver', c: 'Docker apps', n: 'VS Code (code-server)', i: '💻', d: 'VS Code in the browser, localhost:8080', run: 'curl -fsSL https://code-server.dev/install.sh | sh && systemctl enable --now code-server@root || true' },
  // ---- monitoring ----
  { id: 'kuma', c: 'Monitoring', n: 'Uptime Kuma', i: '📈', d: 'Uptime monitor with alerts (:3001)', run: dk8('uptime-kuma', 'louislam/uptime-kuma:1', [[3001, 3001]], '-v uptime-kuma:/app/data', 3001) },
  { id: 'grafana', c: 'Monitoring', n: 'Grafana', i: '📊', d: 'Dashboards and graphs (:3002)', run: dk8('grafana', 'grafana/grafana-oss:latest', [[3002, 3000]], '-v grafana-data:/var/lib/grafana', 3002) },
  { id: 'dozzle', c: 'Monitoring', n: 'Dozzle', i: '📜', d: 'Live Docker log viewer (:8888)', run: dk8('dozzle', 'amir20/dozzle:latest', [[8888, 8080]], '-v /var/run/docker.sock:/var/run/docker.sock:ro', 8888) },
  { id: 'watchtower', c: 'Monitoring', n: 'Watchtower', i: '🗼', d: 'Auto-update your Docker containers daily', run: dkr + 'docker rm -f watchtower >/dev/null 2>&1; docker run -d --restart=always --name watchtower -v /var/run/docker.sock:/var/run/docker.sock containrrr/watchtower --interval 86400 && echo "✔ watchtower is running"' },
  // ---- security ----
  { id: 'fail2ban', c: 'Security', n: 'Fail2ban', i: '🛡️', d: 'Auto-ban SSH brute-force bots', run: apt('fail2ban') + ' && systemctl enable --now fail2ban' },
  { id: 'ufw', c: 'Security', n: 'UFW firewall', i: '🧱', d: 'Install ufw (enable in Network page)', run: apt('ufw') },
  { id: 'unattended', c: 'Security', n: 'Auto security updates', i: '🔄', d: 'unattended-upgrades patches automatically', run: apt('unattended-upgrades') + ' && dpkg-reconfigure -f noninteractive unattended-upgrades' },
  { id: 'lynis', c: 'Security', n: 'Lynis audit', i: '🔎', d: 'Runs a full security audit now', run: apt('lynis') + ' && lynis audit system --quick --no-colors 2>&1 | tail -n 80' },
  { id: 'rkhunter', c: 'Security', n: 'Rootkit scan', i: '🕵️', d: 'rkhunter rootkit / backdoor check', run: apt('rkhunter') + ' && rkhunter --update; rkhunter --check --sk --rwo' },
  { id: 'clamav', c: 'Security', n: 'ClamAV virus scan', i: '🦠', d: 'Scans /root /srv /var/www /tmp (needs ~1 GB RAM)', run: apt('clamav') + ' && (systemctl stop clamav-freshclam; freshclam; systemctl start clamav-freshclam); clamscan -ri /root /srv /var/www /tmp 2>/dev/null | tail -n 40' },
  // ---- tools ----
  { id: 'htop', c: 'Tools', n: 'Admin toolkit', i: '🧰', d: 'htop btop ncdu tmux iotop iftop nload tree jq zip', run: apt('htop btop ncdu tmux iotop iftop nload tree jq zip unzip') },
  { id: 'git', c: 'Tools', n: 'Git', i: '🌱', d: 'Version control', run: apt('git') },
  { id: 'ffmpeg', c: 'Tools', n: 'FFmpeg', i: '🎞️', d: 'Video / audio converter', run: apt('ffmpeg') },
  { id: 'rclone', c: 'Tools', n: 'rclone', i: '🔁', d: 'Sync to Google Drive, S3, etc.', run: 'curl -fsSL https://rclone.org/install.sh | bash' },
  { id: 'speedtest', c: 'Tools', n: 'Speed test', i: '⚡', d: 'Test this VPS internet speed now', run: apt('speedtest-cli') + ' && speedtest-cli --simple' },
  { id: 'wireguard', c: 'Tools', n: 'WireGuard tools', i: '🐉', d: 'wg and wg-quick', run: apt('wireguard-tools') },
  // ---- tweaks ----
  { id: 'update', c: 'Tweaks', n: 'System update', i: '⬆️', d: 'apt update + upgrade', run: 'apt-get update && DEBIAN_FRONTEND=noninteractive apt-get -y upgrade' },
  { id: 'swap', c: 'Tweaks', n: 'Add 2GB swap', i: '🧠', d: 'More memory headroom', run: '[ -f /swapfile ] && { echo "swapfile exists"; exit 0; }; fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo "/swapfile none swap sw 0 0" >> /etc/fstab && echo done' },
  { id: 'bbr', c: 'Tweaks', n: 'Enable BBR', i: '🚀', d: 'Faster TCP congestion control', run: 'printf "net.core.default_qdisc=fq\\nnet.ipv4.tcp_congestion_control=bbr\\n" > /etc/sysctl.d/99-bbr.conf && sysctl --system | tail -n 3' },
  { id: 'tz', c: 'Tweaks', n: 'Timezone = UTC', i: '🕒', d: 'Set server timezone to UTC and enable NTP', run: 'timedatectl set-timezone UTC; timedatectl set-ntp true; timedatectl' },
  { id: 'jlimit', c: 'Tweaks', n: 'Limit journal size', i: '📏', d: 'Keep system logs under 200 MB forever', run: "mkdir -p /etc/systemd/journald.conf.d && printf '[Journal]\\nSystemMaxUse=200M\\n' > /etc/systemd/journald.conf.d/99-vpsforge.conf && systemctl restart systemd-journald && echo done" }
];
router.get('/apps', admin, (q, s) => s.json(APPS.map(({ id, c, n, i, d }) => ({ id, c, n, i, d }))));
router.post('/apps/run', admin, (q, s) => {
  const a = APPS.find(x => x.id === (q.body || {}).id); if (!a) return s.status(404).json({ error: 'no such app' });
  audit(q.user.username, 'app_run', a.id);
  s.setHeader('Content-Type', 'text/plain; charset=utf-8'); s.setHeader('Cache-Control', 'no-cache'); s.setHeader('X-Accel-Buffering', 'no');
  s.write(`$ ${a.n}\n`);
  const p = spawn('bash', ['-c', 'set -o pipefail\n' + a.run], { env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' } });
  p.stdout.pipe(s, { end: false }); p.stderr.pipe(s, { end: false });
  p.on('error', e => s.end('\n' + e.message)); p.on('close', c => s.end(`\n[finished, exit code ${c}]\n`));
});

// ---------- backups ----------
const BK = path.join(DATA, 'backups'), bkName = n => { if (!/^[\w.\-]+$/.test(n)) throw httpErr(400, 'bad name'); return path.join(BK, n); };
router.get('/backups', admin, wrap(async (q, s) => {
  const out = []; for (const n of await fsp.readdir(BK)) { const st = await fsp.stat(path.join(BK, n)); out.push({ name: n, size: st.size, mtime: st.mtimeMs }); }
  s.json(out.sort((a, b) => b.mtime - a.mtime));
}));
router.post('/backups', admin, wrap(async (q, s) => {
  const p = resolveIn(db.settings.fsRoot || '/', q.body.path || '/');
  const base = path.basename(p) || 'root', out = path.join(BK, `backup-${new Date().toISOString().replace(/[:.]/g, '-')}-${base}.tar.gz`);
  const isRoot = p === '/', cwd = isRoot ? '/' : path.dirname(p), target = isRoot ? '.' : base, args = ['czf', out];
  for (const x of isRoot ? ['proc', 'sys', 'dev', 'run', 'tmp'] : []) args.push(`--exclude=./${x}`);
  const rb = path.relative(cwd, BK); if (!rb.startsWith('..')) args.push('--exclude=' + (isRoot ? './' : '') + rb);
  args.push('-C', cwd, target);
  const o = await sh('tar', args, { timeout: 3600000 }); if (o.code > 1) throw httpErr(500, o.err.slice(0, 300));
  audit(q.user.username, 'backup', q.body.path); s.json({ ok: true, name: path.basename(out) });
}));
router.get('/backups/:name', admin, (q, s) => s.download(bkName(q.params.name)));
router.delete('/backups/:name', admin, wrap(async (q, s) => { await fsp.unlink(bkName(q.params.name)); s.json({ ok: true }); }));

// ---------- settings, audit, power ----------
router.get('/settings', admin, (q, s) => s.json({ alerts: db.settings.alerts }));
router.put('/settings', admin, (q, s) => {
  const a = (q.body || {}).alerts || {}, n = v => Math.min(Math.max(+v || 90, 1), 100);
  if (a.url && !/^https?:\/\//.test(a.url)) throw httpErr(400, 'webhook must be http(s) URL');
  db.settings.alerts = { on: !!a.on, url: String(a.url || ''), cpu: n(a.cpu), mem: n(a.mem), disk: n(a.disk) }; save(); audit(q.user.username, 'settings'); s.json({ ok: true });
});
router.post('/settings/test-alert', admin, wrap(async (q, s) => s.json({ ok: await C.notify(`✅ VPSForge test alert from ${os.hostname()}`) })));
router.get('/audit', admin, (q, s) => s.json(db.audit.slice(-200).reverse()));
router.post('/system/reboot', admin, wrap(async (q, s) => { audit(q.user.username, 'reboot'); s.json({ ok: true }); setTimeout(() => sh('reboot'), 1000); }));

router.use('/run', require('./run').router);
router.use('/wipe', admin, require('./wipe'));
router.use('/guard', admin, require('./lib/guard').router);
router.use('/opt', admin, require('./optimize'));

module.exports = router;
