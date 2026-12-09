'use strict';
const http = require('http'), path = require('path'), os = require('os'), express = require('express');
const { WebSocketServer } = require('ws');
const C = require('./lib/core'), stats = require('./lib/stats'), termWs = require('./lib/term');

const PORT = +process.env.PORT || 8088, HOST = process.env.HOST || '0.0.0.0', TSONLY = process.env.TAILSCALE_ONLY === '1';
C.ensureAdmin();

// Tailscale-only mode: accept only localhost + tailnet addresses (100.64.0.0/10, fd7a:115c:a1e0::/48)
const okIp = ip => {
  ip = (ip || '').replace('::ffff:', '').toLowerCase();
  return !TSONLY || ip === '127.0.0.1' || ip === '::1' || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip) || ip.startsWith('fd7a:115c:a1e0:');
};

const app = express();
app.disable('x-powered-by'); app.set('trust proxy', 'loopback');
app.use((q, s, n) => {
  if (!okIp(q.socket.remoteAddress)) return s.status(403).send('Tailscale only');
  s.set({
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; img-src 'self' data:; connect-src 'self' ws: wss:"
  });
  n();
});
app.use('/api', (q, s, n) => { // CSRF guard on top of SameSite=Strict
  if (q.method !== 'GET' && q.headers['x-vf'] !== '1') return s.status(403).json({ error: 'bad header' });
  n();
});
const api = require('./api');
app.use('/api', express.json({ limit: '5mb' }), api);
app.get('/s/:id', api.shareHandler);
app.use(express.static(path.join(__dirname, '../public')));
app.use((e, q, s, n) => { if (s.headersSent) return s.end(); s.status(e.status || 500).json({ error: e.message || 'server error' }); });

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (q, sock, head) => {
  try {
    if (!okIp(q.socket.remoteAddress)) throw 0;
    const url = new URL(q.url, 'http://x');
    if (q.headers.origin && new URL(q.headers.origin).host !== q.headers.host) throw 0; // anti cross-site websocket
    const user = C.userFromToken(C.parseCookies(q.headers.cookie).vf); if (!user) throw 0;
    if (url.pathname === '/ws/stats' && user.role === 'admin') {
      wss.handleUpgrade(q, sock, head, ws => {
        const send = s => ws.readyState === 1 && ws.send(JSON.stringify(s));
        if (stats.last()) send(stats.last()); stats.subs.add(send); ws.on('close', () => stats.subs.delete(send));
      });
    } else if (url.pathname === '/ws/term') wss.handleUpgrade(q, sock, head, ws => termWs(ws, user));
    else throw 0;
  } catch { sock.destroy(); }
});

// alerts to Discord/Slack-style webhook
const cool = {};
stats.subs.add(s => {
  const a = C.db.settings.alerts; if (!a.on || !a.url) return;
  for (const [k, v] of [['cpu', s.cpu], ['mem', s.mem.pct], ['disk', s.disk.pct]]) {
    if (v >= a[k] && Date.now() - (cool[k] || 0) > 15 * 60000) { cool[k] = Date.now(); C.notify(`⚠️ ${os.hostname()}: ${k.toUpperCase()} at ${v}% (limit ${a[k]}%)`); }
  }
});

require('./lib/guard').start(); require('./run').boot();
server.listen(PORT, HOST, () => console.log(`VPSForge on http://${HOST}:${PORT}  tailscale-only=${TSONLY}`));
process.on('uncaughtException', e => console.error('uncaught', e));
