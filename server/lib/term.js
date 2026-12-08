'use strict';
const { spawn } = require('child_process');
const C = require('./core');
let pty = null; try { pty = require('node-pty'); } catch {}
const q = s => "'" + String(s).replace(/'/g, "'\\''") + "'";

module.exports = function termWs(ws, user) {
  const c = C.shellFor(user);
  const send = d => ws.readyState === 1 && ws.send(String(d));
  let write, resize = () => {}, kill;
  if (pty) {
    const p = pty.spawn(c.file, c.args, { name: 'xterm-256color', cols: 100, rows: 30, cwd: c.cwd, env: c.env });
    p.onData(send); p.onExit(() => ws.close());
    write = d => p.write(d); resize = (cols, rows) => p.resize(cols, rows); kill = () => p.kill();
  } else { // fallback: no resize, uses util-linux `script` for a fake tty
    const p = spawn('script', ['-qfc', [c.file, ...c.args].map(q).join(' '), '/dev/null'], { cwd: c.cwd, env: c.env });
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    p.stdout.on('data', send); p.stderr.on('data', send); p.on('exit', () => ws.close()); p.on('error', e => { send('\r\n' + e.message + '\r\n'); ws.close(); });
    write = d => p.stdin.write(d); kill = () => p.kill();
  }
  ws.on('message', m => {
    try {
      const j = JSON.parse(m.toString());
      if (j.t === 'i') write(String(j.d));
      else if (j.t === 'r') resize(Math.max(2, j.c | 0), Math.max(2, j.r | 0));
    } catch {}
  });
  ws.on('close', () => { try { kill(); } catch {} });
  C.audit(user.username, 'terminal', 'opened');
};
