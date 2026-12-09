'use strict';
// Core: JSON db, auth, safe paths, helpers.
const fs = require('fs'), fsp = fs.promises, path = require('path'), crypto = require('crypto');
const { execFile } = require('child_process');
const jwt = require('jsonwebtoken'), bcrypt = require('bcryptjs');

const DATA = process.env.DATA_DIR || '/var/lib/vpsforge';
const TENANT_ROOT = process.env.TENANT_ROOT || '/srv/vpsforge/tenants';
for (const d of ['', 'backups', 'tmp']) fs.mkdirSync(path.join(DATA, d), { recursive: true, mode: 0o700 });
const DBF = path.join(DATA, 'db.json');
const hasSystemd = fs.existsSync('/run/systemd/system');

let db = { users: [], shares: [], audit: [], settings: {} };
if (fs.existsSync(DBF)) db = Object.assign(db, JSON.parse(fs.readFileSync(DBF, 'utf8')));
db.settings = Object.assign({
  secret: crypto.randomBytes(32).toString('hex'), fsRoot: '/',
  alerts: { on: false, url: '', cpu: 90, mem: 90, disk: 90 },
  guard: { on: false, miners: true, tmp: false, hog: false, hogCpu: 90, rules: [] }
}, db.settings);

let timer;
function save() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    fs.writeFileSync(DBF + '.tmp', JSON.stringify(db), { mode: 0o600 });
    fs.renameSync(DBF + '.tmp', DBF);
  }, 50);
}
save();

const httpErr = (status, msg) => Object.assign(new Error(msg), { status });
function audit(u, a, d = '') {
  db.audit.push({ t: Date.now(), u, a, d: String(d).slice(0, 300) });
  if (db.audit.length > 500) db.audit.splice(0, db.audit.length - 500);
  save();
}

// Run a command, never throws. Returns {code,out,err}.
function sh(cmd, args = [], o = {}) {
  return new Promise(res => {
    const p = execFile(cmd, args, { timeout: o.timeout || 20000, maxBuffer: 16 * 1024 * 1024, env: process.env },
      (e, out, err) => res({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: String(out || ''), err: String(err || (e && e.message) || '') }));
    if (o.input !== undefined && p.stdin) { p.stdin.on('error', () => {}); p.stdin.end(o.input); }
  });
}
const has = async c => (await sh('sh', ['-c', 'command -v ' + c])).code === 0;

// ---------- auth ----------
const sign = u => jwt.sign({ id: u.id }, db.settings.secret, { expiresIn: '12h' });
function userFromToken(tok) {
  try { const { id } = jwt.verify(tok, db.settings.secret); return db.users.find(x => x.id === id && !x.disabled) || null; }
  catch { return null; }
}
function parseCookies(h = '') {
  const o = {};
  for (const part of h.split(';')) { const i = part.indexOf('='); if (i > 0) o[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
  return o;
}
function auth(req, res, next) {
  const u = userFromToken(parseCookies(req.headers.cookie).vf);
  if (!u) return res.status(401).json({ error: 'login needed' });
  req.user = u; next();
}
const adminOnly = (req, res, next) => req.user.role === 'admin' ? next() : res.status(403).json({ error: 'admin only' });

function ensureAdmin() {
  if (db.users.length) return;
  const username = (process.env.ADMIN_USER || 'admin').toLowerCase();
  const generated = !process.env.ADMIN_PASS;
  const pw = process.env.ADMIN_PASS || crypto.randomBytes(9).toString('base64url');
  db.users.push({ id: crypto.randomUUID(), username, hash: bcrypt.hashSync(pw, 11), role: 'admin', created: Date.now() });
  save();
  if (generated) console.log(`\n  FIRST RUN  login: ${username} / ${pw}\n`);
}
const checkPw = pw => {
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 128 || /[\r\n\0]/.test(pw)) throw httpErr(400, 'password: 8-128 chars, no newline');
};

// ---------- safe paths (jail) ----------
function resolveIn(root, p = '') {
  const full = path.resolve(root, '.' + path.posix.normalize('/' + String(p).replace(/\\/g, '/')));
  let real;
  try { real = fs.realpathSync(full); }
  catch { try { real = path.join(fs.realpathSync(path.dirname(full)), path.basename(full)); } catch { throw httpErr(404, 'not found'); } }
  const r = fs.realpathSync(root);
  if (real !== r && !real.startsWith(r.endsWith('/') ? r : r + '/')) throw httpErr(403, 'outside your area');
  return full;
}
const rel = (root, full) => ('/' + path.relative(root, full).split(path.sep).join('/')).replace(/\/$/, '') || '/';

const duCache = new Map();
async function duBytes(dir, fresh) {
  const c = duCache.get(dir);
  if (!fresh && c && Date.now() - c.t < 20000) return c.v;
  const o = await sh('du', ['-sb', '--', dir], { timeout: 60000 });
  const v = parseInt(o.out) || 0; duCache.set(dir, { t: Date.now(), v }); return v;
}

// ---------- terminal command per user ----------
function shellFor(u) {
  const base = { PATH: process.env.PATH, TERM: 'xterm-256color', LANG: 'C.UTF-8' };
  if (u.role === 'admin') { const home = process.env.HOME || '/root'; return { file: '/bin/bash', args: ['-l'], cwd: home, env: { ...process.env, ...base, HOME: home } }; }
  if (hasSystemd) return {
    file: 'systemd-run', cwd: '/', env: base,
    args: ['--quiet', '--pty', '--collect', `--slice=user-${u.uid}.slice`, `--uid=${u.linux}`, '-p', `WorkingDirectory=${u.home}`, '-p', 'KillMode=process', '-E', 'TERM=xterm-256color', '/bin/bash', '-l']
  };
  return { file: 'su', args: ['-l', u.linux], cwd: u.home, env: base };
}

async function notify(text) {
  const a = db.settings.alerts; if (!a.url) return false;
  try { const r = await fetch(a.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: text, text }) }); return r.ok; }
  catch { return false; }
}

module.exports = { DATA, TENANT_ROOT, db, save, httpErr, audit, sh, has, sign, userFromToken, parseCookies, auth, adminOnly, ensureAdmin, checkPw, resolveIn, rel, duBytes, shellFor, notify, hasSystemd, fsp };
