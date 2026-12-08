# ⚡ VPSForge

Full-stack VPS management panel. Manage your server from the browser and hand out **slices** (CPU/RAM/disk-limited accounts) to other people. Comes with **Tailscale** built in, so the panel lives on a private IP.

## Features
- **Live dashboard** – CPU, RAM, disk, load, network graphs (WebSocket)
- **Slices** – give anyone a part of the VPS: own Linux user, own folder, CPU % / RAM MB / disk MB limits (systemd slices), web login, web terminal, optional SSH key
- **File manager** – browse, edit (code editor), upload (drag & drop), download, rename, delete, folder `.tgz`, per-slice jail
- **Web terminal** – full xterm.js shell (root for admin, limited for slices)
- **Tailscale panel** – shows your VPS Tailscale IP + peers, connect/disconnect, HTTPS via `tailscale serve`
- **Tailscale-only mode** – panel refuses everything except tailnet + localhost
- **Public share links** – expiring download links for any file/folder
- **App Store** – 1-click Docker, Nginx, Node, Python, Fail2ban, Certbot, code-server, Portainer, Uptime Kuma, Minecraft, Postgres + tweaks (BBR, swap, apt upgrade)
- Processes, systemd services (+logs), Docker containers (+logs), firewall (ufw), open ports, cron editor
- **Backups** (.tar.gz), **audit log**, **Discord/Slack alerts** on high CPU/RAM/disk
- **Command palette** (`Ctrl+K`), 3 themes (neon / matrix / light), matrix-rain login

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
- Without systemd (Docker/Railway containers) CPU/RAM limits are not enforced.
- Panel is plain HTTP; on Tailscale traffic is already encrypted (WireGuard). Use *Network → Enable HTTPS* for a real cert.
