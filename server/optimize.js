'use strict';
const express = require('express'), fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const C = require('./lib/core'); const { sh, httpErr, audit, resolveIn } = C;
const r = express.Router(), wrap = f => (q, s, n) => Promise.resolve(f(q, s, n)).catch(n);
const num = async c => parseInt((await sh('sh', ['-c', c], { timeout: 60000 })).out) || 0;
const TUNE_FILE = '/etc/sysctl.d/99-vpsforge.conf';

const TASKS = {
  caches: 'sync; if echo 3 > /proc/sys/vm/drop_caches 2>/dev/null; then echo "RAM page cache dropped"; else echo "not allowed here (container?)"; fi',
  apt: 'apt-get clean; apt-get -y autoremove --purge; echo "apt cache cleaned"',
  journal: 'if command -v journalctl >/dev/null; then journalctl --vacuum-size=100M --vacuum-time=14d; else echo "no journald"; fi',
  tmp: 'find /tmp /var/tmp -xdev -type f -atime +7 -delete 2>/dev/null; find /tmp /var/tmp -xdev -mindepth 1 -type d -empty -delete 2>/dev/null; echo "old temp files removed"',
  logs: 'find /var/log -type f \\( -name "*.gz" -o -name "*.[0-9]" -o -name "*.old" \\) -delete 2>/dev/null; echo "old rotated logs removed"',
  docker: 'if command -v docker >/dev/null; then docker system prune -f; else echo "docker not installed"; fi',
  trim: 'fstrim -av 2>&1 || echo "trim not supported here"',
  tune: String.raw`cat > ${TUNE_FILE} <<'EOT'
# VPSForge tuning
vm.swappiness=10
vm.vfs_cache_pressure=50
net.core.somaxconn=4096
net.core.default_qdisc=fq
net.ipv4.tcp_congestion_control=bbr
net.ipv4.tcp_fastopen=3
net.ipv4.tcp_tw_reuse=1
net.ipv4.tcp_max_syn_backlog=4096
net.ipv4.tcp_syncookies=1
net.ipv4.ip_local_port_range=1024 65535
fs.file-max=2097152
EOT
mkdir -p /etc/security/limits.d
printf '* soft nofile 65535\n* hard nofile 65535\nroot soft nofile 65535\nroot hard nofile 65535\n' > /etc/security/limits.d/99-vpsforge.conf
modprobe tcp_bbr 2>/dev/null || true
sysctl --system 2>&1 | tail -n 8
echo "tuning applied (file limit applies on next login)"`,
  untune: `rm -f ${TUNE_FILE} /etc/security/limits.d/99-vpsforge.conf; sysctl --system 2>&1 | tail -n 3; echo "tuning removed"`
};
const GROUPS = { clean: ['caches', 'apt', 'journal', 'tmp', 'logs'], all: ['caches', 'apt', 'journal', 'tmp', 'logs', 'docker', 'trim', 'tune'] };

r.post('/run', (q, s) => {
  const id = (q.body || {}).id, ids = GROUPS[id] || (TASKS[id] ? [id] : null);
  if (!ids) return s.status(404).json({ error: 'no such task' });
  audit(q.user.username, 'optimize', id);
  const script = ['echo "Disk before:"; df -h / | tail -n 1', ...ids.map(i => `echo; echo "▶ ${i}"; ${TASKS[i]}`), 'echo; echo "Disk after:"; df -h / | tail -n 1'].join('\n');
  s.setHeader('Content-Type', 'text/plain; charset=utf-8'); s.setHeader('Cache-Control', 'no-cache'); s.setHeader('X-Accel-Buffering', 'no');
  const p = spawn('bash', ['-c', script], { env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' } });
  p.stdout.pipe(s, { end: false }); p.stderr.pipe(s, { end: false });
  p.on('error', e => s.end('\n' + e.message)); p.on('close', c => s.end(`\n[finished, exit code ${c}]\n`));
});

r.get('/report', wrap(async (q, s) => {
  const [apt, journal, tmp, logs, memCache, swapTotal] = await Promise.all([
    num('du -sb /var/cache/apt 2>/dev/null | cut -f1'),
    num('du -sb /var/log/journal 2>/dev/null | cut -f1'),
    num("find /tmp /var/tmp -xdev -type f -atime +7 -printf '%s\\n' 2>/dev/null | awk '{s+=$1}END{print s+0}'"),
    num("find /var/log -type f \\( -name '*.gz' -o -name '*.[0-9]' -o -name '*.old' \\) -printf '%s\\n' 2>/dev/null | awk '{s+=$1}END{print s+0}'"),
    num("awk '/^(Cached|Buffers|SReclaimable):/{s+=$2}END{print s*1024}' /proc/meminfo"),
    num("awk '/^SwapTotal:/{print $2*1024}' /proc/meminfo")
  ]);
  const rd = f => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return '?'; } };
  const dk = await sh('docker', ['system', 'df', '--format', '{{.Type}} {{.Reclaimable}}']);
  const tune = { swappiness: rd('/proc/sys/vm/swappiness'), cc: rd('/proc/sys/net/ipv4/tcp_congestion_control'), tuned: fs.existsSync(TUNE_FILE), swapTotal };
  const items = [
    { id: 'apt', label: 'APT package cache', bytes: apt, desc: 'Downloaded .deb files' },
    { id: 'journal', label: 'Systemd journal logs', bytes: journal, desc: 'Keeps last 100 MB / 14 days' },
    { id: 'tmp', label: 'Old temp files (7+ days)', bytes: tmp, desc: '/tmp and /var/tmp' },
    { id: 'logs', label: 'Old rotated logs', bytes: logs, desc: '*.gz, *.1, *.old in /var/log' }
  ];
  const notes = []; let score = 100;
  if (!tune.tuned) { score -= 25; notes.push('Kernel/network tuning not applied'); }
  if (tune.cc !== 'bbr') { score -= 8; notes.push('TCP congestion control is not BBR'); }
  const rec = apt + journal + tmp + logs;
  if (rec > 1073741824) { score -= 25; notes.push('Over 1 GB of junk files'); } else if (rec > 314572800) { score -= 12; notes.push('Over 300 MB of junk files'); }
  if (!swapTotal) { score -= 8; notes.push('No swap configured (see App Store > Add 2GB swap)'); }
  s.json({ items, memCache, docker: dk.code ? '' : dk.out.trim().split('\n').join(' · '), tune, score: Math.max(0, score), notes });
}));

r.get('/disk', wrap(async (q, s) => {
  const p = resolveIn('/', q.query.path || '/');
  const o = await sh('du', ['-x', '-b', '--max-depth=1', '--', p], { timeout: 90000 });
  const rows = o.out.split('\n').map(l => l.match(/^(\d+)\s+(.*)$/)).filter(Boolean).map(m => ({ bytes: +m[1], path: m[2] }));
  const self = rows.find(x => path.resolve(x.path) === path.resolve(p));
  s.json({ path: p, total: self ? self.bytes : 0, items: rows.filter(x => x !== self).sort((a, b) => b.bytes - a.bytes).slice(0, 30) });
}));

r.get('/security', wrap(async (q, s) => {
  const checks = [], add = (id, title, status, detail, fix) => checks.push({ id, title, status, detail, fix });
  const sshd = await sh('sshd', ['-T']);
  if (!sshd.code) {
    const m = k => (sshd.out.match(new RegExp('^' + k + ' (.+)$', 'm')) || [])[1];
    const rl = m('permitrootlogin'), pa = m('passwordauthentication');
    add('sshroot', 'SSH root login', rl === 'yes' ? 'warn' : 'ok', `PermitRootLogin = ${rl}`, '');
    add('sshpass', 'SSH password login', pa === 'yes' ? 'warn' : 'ok', `PasswordAuthentication = ${pa}` + (pa === 'yes' ? ' (use SSH keys or Tailscale SSH)' : ''), '');
  } else add('ssh', 'SSH server', 'info', 'sshd not available here (normal in containers)', '');
  const ufw = await sh('ufw', ['status']);
  add('ufw', 'Firewall (ufw)', /Status: active/.test(ufw.out) ? 'ok' : 'warn', /Status: active/.test(ufw.out) ? 'Active' : 'Inactive or not installed', '#net');
  const f2b = await sh('systemctl', ['is-active', 'fail2ban']);
  add('f2b', 'Fail2ban (brute-force protection)', f2b.out.trim() === 'active' ? 'ok' : 'warn', f2b.out.trim() === 'active' ? 'Running' : 'Not running', 'fail2ban');
  const upg = await num('apt list --upgradable 2>/dev/null | grep -c upgradable');
  add('upd', 'Pending updates', upg === 0 ? 'ok' : upg > 20 ? 'bad' : 'warn', `${upg} package(s) can be upgraded`, upg ? 'update' : '');
  const ua = await sh('dpkg', ['-s', 'unattended-upgrades']);
  add('unat', 'Automatic security updates', ua.code ? 'warn' : 'ok', ua.code ? 'Not installed' : 'Installed', ua.code ? 'unattended' : '');
  const emp = (await sh('sh', ['-c', "awk -F: '($2==\"\"){print $1}' /etc/shadow 2>/dev/null"])).out.trim();
  add('empty', 'Accounts with empty password', emp ? 'bad' : 'ok', emp ? emp.split('\n').join(', ') : 'None', '');
  add('panel', 'Panel exposure', process.env.TAILSCALE_ONLY === '1' ? 'ok' : 'warn', process.env.TAILSCALE_ONLY === '1' ? 'Tailscale-only (private)' : 'Reachable from the internet. Use Tailscale-only mode.', '');
  const pubPorts = (await sh('ss', ['-tlnH'])).out.split('\n').filter(l => /\s(0\.0\.0\.0|\*|\[::\]):\d+/.test(l)).length;
  add('ports', 'Publicly listening ports', pubPorts <= 4 ? 'ok' : 'warn', `${pubPorts} TCP port(s) listen on all interfaces`, '#net');
  const w = { ok: 1, info: 1, warn: .5, bad: 0 };
  const score = Math.round(checks.reduce((a, c) => a + w[c.status], 0) / checks.length * 100);
  s.json({ score, checks, logins: (await sh('last', ['-n', '8', '-a'])).out.trim() });
}));

module.exports = r;
