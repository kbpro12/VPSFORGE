# ⚡ VPSForge

Full-stack VPS management panel. Manage your server from the browser and hand out **slices** (CPU/RAM/disk-limited accounts) to other people. Comes with **Tailscale** built in, so the panel lives on a private IP.

## Features
**Manage**
- **Live dashboard**: CPU, RAM, disk, load, network graphs, server health score, top processes
- **Slices**: give anyone a part of the VPS (own Linux user + folder, CPU % / RAM MB / disk MB limits, web login, terminal, optional SSH key)
- **File manager** with editor, drag-and-drop upload, folder `.tgz`, per-slice jail; **web terminal** (xterm.js)
- **Run Manager**: start any command as a background process (bots, servers, scripts) with Start / Stop / Restart, live logs, auto-start on boot and auto-restart on crash. Slices can run their own.
- Processes, systemd services (+logs), Docker containers (+logs), cron editor, backups, expiring public share links

**Optimize & Protect**
- **Optimizer**: finds junk (APT cache, journal, old logs, temp files, Docker leftovers, RAM cache), one-click clean, kernel/network tuning (BBR, swappiness, file limits), SSD TRIM, **disk analyzer**
- **Process Guard**: scans for crypto-miners, programs running from /tmp or /dev/shm, CPU/RAM hogs, zombies; kill one / selected / all high-risk; **auto-guard** kills threats every 30 s; custom regex kill rules; disables unwanted services (snapd, cups, avahi, bluetooth...). Never kills PID 1, SSH, Tailscale, systemd, Docker engine or the panel.
- **Security check**: SSH settings, firewall, fail2ban, updates, empty passwords, exposed ports + one-click fixes
- **Reset & Reinstall**: *Deep Clean* returns the server to a clean state and **keeps Tailscale, the panel and SSH**; *Reinstall OS* (real VPS only) wipes the disk and installs Debian/Ubuntu fresh. Both need your admin password and a typed confirmation phrase.

**Network**
- **Tailscale panel**: shows your VPS Tailscale IP + peers, connect/disconnect, HTTPS via `tailscale serve`; **Tailscale-only mode** blocks everything else
- Firewall (ufw), open ports viewer

**App Store (49 apps)**: Docker, Node, Python, Java, Go, PHP, Bun, Rust, Nginx, Nginx Proxy Manager, MariaDB, Redis, Postgres, MongoDB, Portainer, Vaultwarden, Gitea, Nextcloud, Jellyfin, n8n, Ollama, Minecraft, Grafana, Uptime Kuma, Fail2ban, Lynis, rkhunter, ClamAV, rclone, speed test, swap, BBR... Docker apps listen on your Tailscale IP (private).

**Extras**: Discord/Slack alerts, audit log, command palette (`Ctrl+K`), blue "Ocean" (light) and "Midnight" (dark) themes.

## Install (on the VPS, as root)
1. Make a free account at https://login.tailscale.com and (optional) create an **auth key** at *Settings → Keys*.
2. Run:
```bash
curl -fsSL https://raw.githubusercontent.com/YOUR_USER/vpsforge/main/install.sh | sudo REPO_URL=https://github.com/YOUR_USER/vpsforge.git bash
```
With an auth key (no browser login needed) and your own admin password:
```bash
curl -fsSL https://raw.githubusercontent.com/YOUR_USER/vpsforge/main/install.sh | sudo REPO_URL=https://github.com/YOUR_USER/vpsforge.git TS_AUTHKEY=tskey-auth-xxxx ADMIN_PASS='ChangeMe12345' bash
```
3. Install Tailscale on your PC/phone, log in with the same account, open `http://<VPS-tailscale-ip>:8088`.

Private repo? Clone it first (`git clone ... && cd vpsforge && sudo bash install.sh`).

## Update / uninstall / reset
- Update: run the install command again.
- Reset password: `systemctl stop vpsforge && node /opt/vpsforge/server/reset.js admin NEWPASS && systemctl start vpsforge`
- Uninstall: `systemctl disable --now vpsforge; rm -rf /opt/vpsforge /etc/systemd/system/vpsforge.service /etc/vpsforge.env`

## Config (`/etc/vpsforge.env`)
`PORT` (8088) · `HOST` · `TAILSCALE_ONLY=1|0` · `DATA_DIR` (/var/lib/vpsforge) · `TENANT_ROOT` (/srv/vpsforge/tenants)

## Security notes
- The panel runs as **root**; the admin account is root on your VPS. Keep Tailscale-only mode on and use a strong password.
- Slices are real Linux users limited by systemd cgroups (CPU, RAM, tasks) + a disk quota checked on upload/save. They are **not** VM-grade isolation: only give slices to people you somewhat trust. For hard disk quotas enable filesystem quotas.
- Without systemd (Docker/Railway containers) CPU/RAM limits are not enforced and OS reinstall is disabled.
- **Reinstall OS** downloads the third-party script github.com/bin456789/reinstall and erases the disk when you reboot. It could not be tested here: if your host has its own reinstall button, that is the safest choice. Deep Clean is the safer option and keeps Tailscale.
- Panel is plain HTTP; on Tailscale traffic is already encrypted (WireGuard). Use *Network → Enable HTTPS* for a real cert.
