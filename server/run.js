'use strict';
// Run Manager: start / stop / restart any command as a managed background process, with logs.
const express = require('express'), fs = require('fs'), path = require('path'), crypto = require('crypto'), { spawn } = require('child_process');
const C = require('./lib/core'); const { db, save, sh, httpErr, audit, resolveIn, DATA, hasSystemd } = C;
const RUN = path.join(DATA, 'run'); fs.mkdirSync(RUN, { recursive: true, mode: 0o700 });
db.launch = db.launch || [];
const router = express.Router(), wrap = f => (q, s, n) => Promise.resolve(f(q, s, n)).catch(n);
const unit = id => `vfrun-${id}`, logOf = id => path.join(RUN, id + '.log');
const ownerOf = L => db.users.find(x => x.id === L.owner);
const mine = (q, L) => q.user.role === 'admin' || L.owner === q.user.id;
const getL = (q) => { const L = db.launch.find(x => x.id === q.params.id); if (!L || !mine(q, L)) throw httpErr(404, 'not found'); return L; };

async function running(L) {
  if (hasSystemd) { const o = (await sh('systemctl', ['is-active', unit(L.id)])).out.trim(); return o === 'active' || o === 'activating'; }
  if (!L.pid) return false; try { process.kill(L.pid, 0); return true; } catch { return false; }
}
async function start(L) {
  if (await running(L)) return;
  const log = logOf(L.id), u = ownerOf(L), tenant = u && u.role === 'tenant';
  fs.appendFileSync(log, `\n--- start ${new Date().toISOString()} ---\n`, { mode: 0o600 });
  const cwd = L.cwd || (tenant ? u.home : (process.env.HOME || '/root')), home = tenant ? u.home : (process.env.HOME || '/root');
  if (hasSystemd) {
    const a = ['--quiet', '--collect', '--unit=' + unit(L.id), '-p', 'WorkingDirectory=' + cwd, '-p', 'StandardOutput=append:' + log, '-p', 'StandardError=append:' + log];
    if (L.auto) a.push('-p', 'Restart=on-failure', '-p', 'RestartSec=3');
    if (tenant) a.push('--slice=user-' + u.uid + '.slice', '--uid=' + u.linux);
    a.push('-E', 'HOME=' + home, '/bin/bash', '-lc', L.cmd);
    const o = await sh('systemd-run', a); if (o.code) throw httpErr(500, o.err.trim().slice(0, 300));
  } else {
    const fd = fs.openSync(log, 'a'), opt = { cwd, detached: true, stdio: ['ignore', fd, fd], env: { ...process.env, HOME: home } };
    const p = tenant ? spawn('runuser', ['-u', u.linux, '--', '/bin/bash', '-lc', L.cmd], opt) : spawn('/bin/bash', ['-lc', L.cmd], opt);
    p.on('error', e => fs.appendFileSync(log, 'spawn error: ' + e.message + '\n')); p.unref(); fs.closeSync(fd); L.pid = p.pid; save();
  }
}
async function stop(L) {
  if (hasSystemd) { await sh('systemctl', ['stop', unit(L.id)], { timeout: 30000 }); return; }
  if (!L.pid) return;
  try { process.kill(-L.pid, 'SIGTERM'); } catch { try { process.kill(L.pid, 'SIGTERM'); } catch {} }
  setTimeout(() => { try { process.kill(-L.pid, 'SIGKILL'); } catch {} }, 5000).unref();
}

router.get('/', wrap(async (q, s) => {
  const list = db.launch.filter(L => mine(q, L)), out = [];
  for (const L of list) out.push({ id: L.id, name: L.name, cmd: L.cmd, cwd: L.cwd, auto: !!L.auto, owner: (ownerOf(L) || {}).username || '?', running: await running(L) });
  s.json(out);
}));
router.post('/', wrap(async (q, s) => {
  const b = q.body || {}, name = String(b.name || '').trim().slice(0, 40), cmd = String(b.cmd || '').trim();
  if (!name || !cmd || cmd.length > 2000 || /\0/.test(cmd)) throw httpErr(400, 'name and command needed (max 2000 chars)');
  const root = q.user.role === 'admin' ? '/' : q.user.home;
  const cwd = b.cwd ? resolveIn(root, b.cwd) : '';
  const L = { id: crypto.randomBytes(5).toString('hex'), owner: q.user.id, name, cmd, cwd, auto: !!b.auto, created: Date.now() };
  db.launch.push(L); save(); audit(q.user.username, 'run_create', name);
  if (b.startNow !== false) await start(L);
  s.json({ ok: true, id: L.id });
}));
router.post('/exec', C.adminOnly, (q, s) => { // one-off command with live output (admin)
  const cmd = String((q.body || {}).cmd || '').slice(0, 2000); if (!cmd) return s.status(400).json({ error: 'no command' });
  audit(q.user.username, 'exec', cmd);
  s.setHeader('Content-Type', 'text/plain; charset=utf-8'); s.setHeader('Cache-Control', 'no-cache'); s.setHeader('X-Accel-Buffering', 'no');
  const p = spawn('bash', ['-c', cmd], { env: process.env, timeout: 600000 });
  p.stdout.pipe(s, { end: false }); p.stderr.pipe(s, { end: false });
  p.on('error', e => s.end('\n' + e.message)); p.on('close', c => s.end(`\n[exit code ${c}]\n`)); s.on('close', () => p.kill());
});
router.post('/:id/:action', wrap(async (q, s) => {
  const L = getL(q), a = q.params.action;
  if (a === 'start') await start(L); else if (a === 'stop') await stop(L);
  else if (a === 'restart') { await stop(L); await new Promise(r => setTimeout(r, 1200)); await start(L); }
  else if (a === 'auto') { L.auto = !L.auto; save(); } else throw httpErr(400, 'bad action');
  audit(q.user.username, 'run_' + a, L.name); s.json({ ok: true });
}));
router.get('/:id/logs', wrap(async (q, s) => {
  const L = getL(q); let text = ''; try { const f = logOf(L.id), st = fs.statSync(f), n = Math.min(st.size, 65536), fd = fs.openSync(f, 'r'), b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, st.size - n); fs.closeSync(fd); text = b.toString('utf8'); } catch {}
  s.json({ out: text });
}));
router.delete('/:id', wrap(async (q, s) => {
  const L = getL(q); await stop(L); db.launch = db.launch.filter(x => x !== L); save(); try { fs.unlinkSync(logOf(L.id)); } catch {}
  audit(q.user.username, 'run_delete', L.name); s.json({ ok: true });
}));

async function wipeAll() { for (const L of [...db.launch]) { await stop(L).catch(() => {}); try { fs.unlinkSync(logOf(L.id)); } catch {} } db.launch = []; save(); }
async function purgeOwner(uid) { for (const L of db.launch.filter(x => x.owner === uid)) { await stop(L).catch(() => {}); try { fs.unlinkSync(logOf(L.id)); } catch {} } db.launch = db.launch.filter(x => x.owner !== uid); save(); }
const boot = () => setTimeout(() => db.launch.filter(L => L.auto).forEach(L => start(L).catch(() => {})), 4000).unref();
module.exports = { router, boot, wipeAll, purgeOwner };
