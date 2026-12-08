'use strict';
const si = require('systeminformation'), os = require('os');
let last = null; const subs = new Set();
async function tick() {
  try {
    const [l, m, f, n] = await Promise.all([si.currentLoad(), si.mem(), si.fsSize(), si.networkStats('*')]);
    const d = f.find(x => x.mount === '/') || f[0] || {};
    const net = (n || []).filter(x => x.iface !== 'lo').reduce((a, x) => ({ rx: a.rx + (x.rx_sec || 0), tx: a.tx + (x.tx_sec || 0) }), { rx: 0, tx: 0 });
    const used = m.total - m.available;
    last = {
      t: Date.now(), cpu: +l.currentLoad.toFixed(1), cores: os.cpus().length,
      mem: { used, total: m.total, pct: +(used / m.total * 100).toFixed(1), swapUsed: m.swapused, swapTotal: m.swaptotal },
      disk: { used: d.used || 0, size: d.size || 0, pct: +(d.use || 0).toFixed(1) },
      net, load: os.loadavg().map(x => +x.toFixed(2)), up: os.uptime()
    };
    subs.forEach(fn => { try { fn(last); } catch {} });
  } catch {}
}
tick(); setInterval(tick, 2500).unref();
module.exports = { last: () => last, subs };
