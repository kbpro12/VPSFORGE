'use strict';
// Deep Clean (keeps Tailscale + panel + SSH) and OS Reinstall (full wipe). Admin only, password + phrase required.
const express = require('express'), fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process'), bcrypt = require('bcryptjs');
const C = require('./lib/core'), runner = require('./run'); const { db, save, sh, httpErr, audit, hasSystemd, DATA } = C;
const r = express.Router(), wrap = f => (q, s, n) => Promise.resolve(f(q, s, n)).catch(n);
const PORT = process.env.PORT || '8088', INSTALL = path.resolve(__dirname, '..'), KEEP = path.basename(INSTALL);
const isContainer = () => fs.existsSync('/.dockerenv') || !hasSystemd;
const cleanPhrase = () => 'CLEAN ' + os.hostname(), reinPhrase = () => 'REINSTALL ' + os.hostname();

const STEPS = [
  { id: 'launch', t: 'Stop & delete Run Manager processes', def: true },
  { id: 'slices', t: 'Delete all slices (their users and files)', def: true },
  { id: 'docker', t: 'Remove ALL Docker containers, images and volumes', def: true },
  { id: 'pkgs', t: 'Uninstall App Store packages (nginx, docker, databases, fail2ban...)', def: true },
  { id: 'web', t: 'Delete /var/www, /srv and /opt contents (panel is kept)', def: true },
  { id: 'home', t: 'Clean /root (keeps SSH keys and shell profile)', def: true },
  { id: 'cron', t: 'Remove root crontab', def: true },
  { id: 'tune', t: 'Remove tuning files and swap file', def: true },
  { id: 'fw', t: 'Reset firewall (SSH + Tailscale stay open)', def: true },
  { id: 'logs', t: 'Wipe logs, caches, temp files, shell history', def: true },
  { id: 'backups', t: 'Delete panel backups and share links', def: true },
  { id: 'users', t: 'Delete other login users (uid 1000+) and their homes', def: false, danger: true }
];
const SH = {
  docker: 'if command -v docker >/dev/null 2>&1; then docker ps -aq | xargs -r docker rm -f; docker system prune -af --volumes; docker network prune -f; else echo "docker not installed"; fi',
  pkgs: String.raw`LIST="nginx nginx-common nginx-core apache2 php-fpm php-cli mariadb-server mysql-server postgresql redis-server fail2ban certbot unattended-upgrades docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin docker.io code-server openjdk-21-jre-headless golang-go lynis rkhunter clamav wireguard-tools speedtest-cli ffmpeg"
INST=""; for p in $LIST; do dpkg -s $p >/dev/null 2>&1 && INST="$INST $p"; done
if [ -n "$INST" ]; then echo "purging:$INST"; apt-get purge -y $INST; else echo "nothing to purge"; fi
apt-get autoremove -y; rm -rf /var/lib/docker /var/lib/containerd /etc/docker /var/lib/mysql /var/lib/postgresql /var/lib/redis; echo done`,
  web: `rm -rf /var/www/* 2>/dev/null; find /srv -mindepth 1 -maxdepth 1 ! -name vpsforge -exec rm -rf {} + 2>/dev/null; find /opt -mindepth 1 -maxdepth 1 ! -name '${KEEP}' -exec rm -rf {} + 2>/dev/null; echo done`,
  home: 'find /root -mindepth 1 -maxdepth 1 ! -name .ssh ! -name .bashrc ! -name .profile ! -name .bash_logout -exec rm -rf {} + 2>/dev/null; echo done',
  cron: 'crontab -r 2>/dev/null; echo done',
  tune: String.raw`swapoff /swapfile 2>/dev/null; rm -f /swapfile; sed -i '\|/swapfile|d' /etc/fstab 2>/dev/null; rm -f /etc/sysctl.d/99-vpsforge.conf /etc/sysctl.d/99-bbr.conf /etc/security/limits.d/99-vpsforge.conf; sysctl --system >/dev/null 2>&1; echo done`,
  fw: `if command -v ufw >/dev/null; then WAS=$(ufw status | head -n1); ufw --force reset >/dev/null; ufw allow 22/tcp >/dev/null; ufw allow in on tailscale0 >/dev/null; ${process.env.TAILSCALE_ONLY === '1' ? '' : `ufw allow ${PORT}/tcp >/dev/null;`} case "$WAS" in *inactive*) ufw --force disable >/dev/null;; *) ufw --force enable >/dev/null;; esac; echo "firewall reset (SSH + Tailscale kept)"; else echo "no ufw"; fi`,
  logs: String.raw`journalctl --rotate >/dev/null 2>&1; journalctl --vacuum-size=1M >/dev/null 2>&1
find /var/log -type f \( -name "*.gz" -o -name "*.[0-9]" -o -name "*.old" \) -delete 2>/dev/null
find /var/log -type f -exec truncate -s 0 {} + 2>/dev/null
apt-get clean; rm -rf /tmp/* /var/tmp/* /root/.cache /root/.npm 2>/dev/null; rm -f /root/.bash_history; echo done`
};
function shell(res, script) {
  return new Promise(done => {
    const p = spawn('bash', ['-c', 'set +e\n' + script], { env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' } });
    p.stdout.pipe(res, { end: false }); p.stderr.pipe(res, { end: false }); p.on('close', done); p.on('error', e => { res.write(e.message + '\n'); done(); });
  });
}
const JS = {
  async launch(res) { await runner.wipeAll(); res.write('all managed processes removed\n'); },
  async slices(res) {
    const T = db.users.filter(u => u.role === 'tenant');
    for (const u of T) {
      await runner.purgeOwner(u.id); await sh('pkill', ['-KILL', '-u', u.linux]); await sh('userdel', ['-r', u.linux]);
      await sh('rm', ['-rf', `/etc/systemd/system.control/user-${u.uid}.slice.d`]); res.write(`removed slice ${u.username}\n`);
    }
    db.users = db.users.filter(u => u.role !== 'tenant'); db.shares = []; save(); await sh('systemctl', ['daemon-reload']);
    if (!T.length) res.write('no slices\n');
  },
  async backups(res) {
    const d = path.join(DATA, 'backups'); for (const f of fs.readdirSync(d)) fs.rmSync(path.join(d, f), { force: true });
    db.shares = []; save(); res.write('backups and share links deleted\n');
  },
  async users(res) {
    const who = new Set((await sh('who')).out.split('\n').map(l => l.split(/\s+/)[0]).filter(Boolean));
    const L = (await sh('getent', ['passwd'])).out.split('\n').map(l => l.split(':')).filter(a => +a[2] >= 1000 && +a[2] < 60000 && a[0] && !a[0].startsWith('vf_'));
    for (const a of L) {
      if (who.has(a[0])) { res.write(`SKIPPED ${a[0]} (currently logged in)\n`); continue; }
      await sh('pkill', ['-KILL', '-u', a[0]]); await sh('userdel', ['-r', a[0]]); res.write(`deleted user ${a[0]}\n`);
    }
    if (!L.length) res.write('no other users\n');
  }
};

const check = async (q, phrase) => {
  const b = q.body || {};
  if (!(await bcrypt.compare(String(b.password || ''), q.user.hash))) throw httpErr(403, 'admin password is wrong');
  if (b.phrase !== phrase) throw httpErr(400, 'confirmation phrase is wrong');
  return b;
};
const head = s => { s.setHeader('Content-Type', 'text/plain; charset=utf-8'); s.setHeader('Cache-Control', 'no-cache'); s.setHeader('X-Accel-Buffering', 'no'); };

r.get('/info', wrap(async (q, s) => {
  const git = await sh('git', ['-C', INSTALL, 'remote', 'get-url', 'origin']); let repo = git.out.trim().replace(/\.git$/, '');
  const m = repo.match(/github\.com[\/:]([^\/]+\/[^\/]+)$/);
  s.json({ steps: STEPS, cleanPhrase: cleanPhrase(), reinstallPhrase: reinPhrase(), container: isContainer(), host: os.hostname(), tailscaleIp: (await sh('tailscale', ['ip', '-4'])).out.trim().split('\n')[0] || '',
    oses: [['debian12', 'Debian 12'], ['debian11', 'Debian 11'], ['ubuntu2404', 'Ubuntu 24.04'], ['ubuntu2204', 'Ubuntu 22.04']],
    installCmd: m ? `curl -fsSL https://raw.githubusercontent.com/${m[1]}/main/install.sh | sudo REPO_URL=https://github.com/${m[1]}.git TS_AUTHKEY=tskey-auth-XXXX ADMIN_PASS='YourPassword' bash` : 'curl -fsSL https://raw.githubusercontent.com/YOUR_USER/vpsforge/main/install.sh | sudo REPO_URL=https://github.com/YOUR_USER/vpsforge.git TS_AUTHKEY=tskey-auth-XXXX bash' });
}));

r.post('/clean', wrap(async (q, s) => {
  const b = await check(q, cleanPhrase()), want = Array.isArray(b.steps) ? b.steps : [], ids = STEPS.map(x => x.id).filter(id => want.includes(id));
  if (!ids.length) throw httpErr(400, 'select at least one step');
  audit(q.user.username, 'deep_clean', ids.join(',')); head(s);
  for (const id of ids) { s.write(`\n▶ ${STEPS.find(x => x.id === id).t}\n`); try { JS[id] ? await JS[id](s) : await shell(s, SH[id]); } catch (e) { s.write('error: ' + e.message + '\n'); } }
  s.end('\n✔ Clean finished. Tailscale, this panel and SSH were NOT touched.\n');
}));

const OSES = { debian12: ['debian', '12'], debian11: ['debian', '11'], ubuntu2404: ['ubuntu', '24.04'], ubuntu2204: ['ubuntu', '22.04'] };
r.post('/reinstall', wrap(async (q, s) => {
  if (isContainer()) throw httpErr(400, 'OS reinstall needs a real VPS (not a container).');
  const b = await check(q, reinPhrase()); C.checkPw(b.rootPassword);
  const o = OSES[b.os]; if (!o) throw httpErr(400, 'bad OS');
  audit(q.user.username, 'reinstall_prepare', b.os); head(s);
  s.write(`Preparing reinstall to ${o.join(' ')} using the community "reinstall" script (github.com/bin456789/reinstall)...\n`);
  const p = spawn('bash', ['-c', 'set -e; curl -fL --retry 3 -o /root/reinstall.sh https://raw.githubusercontent.com/bin456789/reinstall/main/reinstall.sh && shift 0 && bash /root/reinstall.sh "$@"', '_', ...o, '--password', b.rootPassword], { stdio: ['pipe', 'pipe', 'pipe'] });
  p.stdin.on('error', () => {}); p.stdin.end('y\n');
  p.stdout.pipe(s, { end: false }); p.stderr.pipe(s, { end: false });
  p.on('error', e => s.end('\n' + e.message)); p.on('close', c => s.end(c === 0 ? '\n✔ PREPARED. Nothing is wiped yet. The wipe starts when you REBOOT.\n' : `\n✘ failed (exit ${c}). Nothing was changed.\n`));
}));

module.exports = r;
