#!/usr/bin/env bash
# VPSForge installer (Debian/Ubuntu, run as root). Re-run = update.
#   curl -fsSL https://raw.githubusercontent.com/YOUR_USER/vpsforge/main/install.sh | sudo REPO_URL=https://github.com/YOUR_USER/vpsforge.git bash
# Optional env: TS_AUTHKEY, TS_HOSTNAME, ADMIN_USER, ADMIN_PASS, PANEL_PORT, TAILSCALE_ONLY=1|0, BRANCH
set -euo pipefail

REPO_URL="${REPO_URL:-}"
BRANCH="${BRANCH:-main}"
INSTALL_DIR="${INSTALL_DIR:-/opt/vpsforge}"
PANEL_PORT="${PANEL_PORT:-8088}"
DATA_DIR="${DATA_DIR:-/var/lib/vpsforge}"
ADMIN_USER="${ADMIN_USER:-admin}"
ADMIN_PASS="${ADMIN_PASS:-}"
TS_AUTHKEY="${TS_AUTHKEY:-}"
TS_HOSTNAME="${TS_HOSTNAME:-$(hostname)}"
TAILSCALE_ONLY="${TAILSCALE_ONLY:-auto}"

c(){ printf '\033[%sm%s\033[0m\n' "$1" "$2"; }
info(){ c 36 "==> $*"; }; ok(){ c 32 "✔ $*"; }; warn(){ c 33 "! $*"; }; die(){ c 31 "✘ $*"; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Run as root:  sudo bash install.sh"
command -v apt-get >/dev/null || die "Needs Debian/Ubuntu (apt-get)."
HAS_SYSTEMD=0; [ -d /run/systemd/system ] && HAS_SYSTEMD=1
[ $HAS_SYSTEMD -eq 1 ] || warn "No systemd (container?). Using fallback mode: slice CPU/RAM limits are weaker."

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || true)"
if [ -z "$REPO_URL" ] && ! [ -f "$SRC_DIR/server/index.js" ] && ! [ -d "$INSTALL_DIR/.git" ]; then
  die "Set REPO_URL=https://github.com/YOUR_USER/vpsforge.git"
fi

info "Installing system packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl git ca-certificates build-essential python3 openssl iproute2 procps util-linux tar sudo

# ---- Node 22 ----
need_node=1
if command -v node >/dev/null 2>&1; then
  [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ] && need_node=0
fi
if [ $need_node -eq 1 ]; then
  info "Installing Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
ok "Node $(node -v)"

# ---- Tailscale ----
if ! command -v tailscale >/dev/null 2>&1; then
  info "Installing Tailscale"
  curl -fsSL https://tailscale.com/install.sh | sh
fi
if [ $HAS_SYSTEMD -eq 1 ]; then
  systemctl enable --now tailscaled
else
  mkdir -p /var/lib/tailscale /var/run/tailscale
  if ! pgrep -x tailscaled >/dev/null; then
    nohup tailscaled --tun=userspace-networking --state=/var/lib/tailscale/tailscaled.state --socket=/var/run/tailscale/tailscaled.sock >/var/log/tailscaled.log 2>&1 &
    sleep 3
  fi
fi

TS_IP="$(tailscale ip -4 2>/dev/null | head -n1 || true)"
if [ -z "$TS_IP" ]; then
  if [ -n "$TS_AUTHKEY" ]; then
    info "Joining Tailscale with auth key"
    tailscale up --authkey="$TS_AUTHKEY" --hostname="$TS_HOSTNAME" --ssh || warn "tailscale up failed"
  else
    info "Log in to Tailscale: open the link below in your browser"
    : >/tmp/ts-up.log
    nohup tailscale up --hostname="$TS_HOSTNAME" --ssh >/tmp/ts-up.log 2>&1 &
    for _ in $(seq 1 20); do grep -q 'https://login.tailscale.com' /tmp/ts-up.log && break; sleep 1; done
    c 35 "$(grep -o 'https://login.tailscale.com[^ ]*' /tmp/ts-up.log | head -n1 || true)"
    info "Waiting up to 5 min for you to log in..."
    for _ in $(seq 1 100); do TS_IP="$(tailscale ip -4 2>/dev/null | head -n1 || true)"; [ -n "$TS_IP" ] && break; sleep 3; done
  fi
  TS_IP="$(tailscale ip -4 2>/dev/null | head -n1 || true)"
fi
if [ -n "$TS_IP" ]; then ok "Tailscale IP: $TS_IP"; else warn "Tailscale not connected yet. Panel will be public until you connect it in Network page."; fi
if [ "$TAILSCALE_ONLY" = "auto" ]; then [ -n "$TS_IP" ] && TAILSCALE_ONLY=1 || TAILSCALE_ONLY=0; fi

# ---- app code ----
info "Getting VPSForge code"
if [ -f "$SRC_DIR/server/index.js" ] && [ "$SRC_DIR" != "$INSTALL_DIR" ]; then
  mkdir -p "$INSTALL_DIR"; cp -a "$SRC_DIR/." "$INSTALL_DIR/"
elif [ -d "$INSTALL_DIR/.git" ]; then
  git -C "$INSTALL_DIR" fetch --depth 1 origin "$BRANCH" && git -C "$INSTALL_DIR" reset --hard "origin/$BRANCH"
elif [ "$SRC_DIR" != "$INSTALL_DIR" ]; then
  git clone --depth 1 -b "$BRANCH" "$REPO_URL" "$INSTALL_DIR"
fi
cd "$INSTALL_DIR"
info "Installing npm packages (node-pty compile can take a minute)"
npm install --omit=dev --no-audit --no-fund
node -e "require('node-pty')" 2>/dev/null && ok "node-pty ready (full terminal)" || warn "node-pty missing, using fallback terminal (no resize)"

# ---- config ----
FIRST_RUN=1; [ -f "$DATA_DIR/db.json" ] && [ "$(grep -c '"role":"admin"' "$DATA_DIR/db.json" || true)" -gt 0 ] && FIRST_RUN=0
if [ $FIRST_RUN -eq 1 ] && [ -z "$ADMIN_PASS" ]; then ADMIN_PASS="$(openssl rand -base64 12 | tr -d '=+/')"; fi
umask 077
{
  echo "PORT=$PANEL_PORT"; echo "HOST=0.0.0.0"; echo "TAILSCALE_ONLY=$TAILSCALE_ONLY"; echo "DATA_DIR=$DATA_DIR"
  if [ $FIRST_RUN -eq 1 ]; then echo "ADMIN_USER=$ADMIN_USER"; echo "ADMIN_PASS=$ADMIN_PASS"; fi
} > /etc/vpsforge.env
umask 022
NODE_BIN="$(command -v node)"

# ---- start ----
info "Starting service"
if [ $HAS_SYSTEMD -eq 1 ]; then
  cat > /etc/systemd/system/vpsforge.service <<UNIT
[Unit]
Description=VPSForge panel
After=network-online.target tailscaled.service
Wants=network-online.target

[Service]
EnvironmentFile=/etc/vpsforge.env
WorkingDirectory=$INSTALL_DIR
ExecStart=$NODE_BIN server/index.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload; systemctl enable vpsforge; systemctl restart vpsforge
else
  cat > /usr/local/bin/vpsforge-run <<RUN
#!/usr/bin/env bash
set -a; . /etc/vpsforge.env; set +a
cd $INSTALL_DIR
exec $NODE_BIN server/index.js >>/var/log/vpsforge.log 2>&1
RUN
  chmod +x /usr/local/bin/vpsforge-run
  pkill -f "node server/index.js" 2>/dev/null || true
  nohup /usr/local/bin/vpsforge-run >/dev/null 2>&1 &
fi

for _ in $(seq 1 20); do [ -f "$DATA_DIR/db.json" ] && break; sleep 1; done
sleep 2; sed -i '/^ADMIN_PASS=/d;/^ADMIN_USER=/d' /etc/vpsforge.env   # password only needed at first start

echo; c 32 "════════════ VPSForge is ready ════════════"
if [ -n "$TS_IP" ]; then echo "  Panel (Tailscale):  http://$TS_IP:$PANEL_PORT"; fi
[ "$TAILSCALE_ONLY" = "1" ] || echo "  Panel (public):     http://<server-ip>:$PANEL_PORT   (open port $PANEL_PORT in your firewall)"
if [ $FIRST_RUN -eq 1 ]; then echo "  Login:              $ADMIN_USER  /  $ADMIN_PASS   <-- SAVE THIS"; else echo "  Updated. Existing logins kept."; fi
echo "  Update later:       re-run the same install command"
if [ $HAS_SYSTEMD -eq 1 ]; then echo "  Logs:               journalctl -u vpsforge -f"; else echo "  Logs:               tail -f /var/log/vpsforge.log"; fi
echo "  Reset password:     systemctl stop vpsforge; node $INSTALL_DIR/server/reset.js admin NEWPASS; systemctl start vpsforge"
