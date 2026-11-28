#!/usr/bin/env bash
# Installs Summit as an always-on service on EndeavourOS / Arch Linux.
#
#   cd ~/Summit && bash deploy/setup-endeavouros.sh
#
# What it does (each step is skipped when already done):
#   1. installs Node.js, npm, git and Tailscale with pacman
#   2. installs dependencies and builds the app
#   3. installs systemd user services: Summit (starts at boot, restarts if it
#      stops) and a daily database backup
#   4. connects the laptop to your Tailscale network and publishes Summit on it
#      over HTTPS (only your own devices can reach it; nothing is opened to the internet)
#   5. sets the login password for access from your phone and PC
# Run it as your normal user (not root); it asks for sudo when it needs it.
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$(pwd)"
PORT="$(grep -E '^SUMMIT_PORT=' .env 2>/dev/null | cut -d= -f2 || true)"
PORT="${PORT:-8765}"
say() { printf '\n\033[1;35m==> %s\033[0m\n' "$*"; }

if [[ $EUID -eq 0 ]]; then echo "Run this as your normal user, not root."; exit 1; fi

say "1/5 System packages"
sudo pacman -S --needed --noconfirm nodejs npm git tailscale
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if (( NODE_MAJOR < 24 )); then echo "Summit needs Node.js 24 or newer (found $(node -v))."; exit 1; fi
echo "Node $(node -v)"

say "2/5 Dependencies and build"
npm ci
npm run build
if [[ ! -f .env ]]; then
  cp .env.example .env
  chmod 600 .env
  echo "Created .env from the template. Add your GARMIN_PERSONAL_API_KEY to it (or copy .env from your old computer)."
fi
mkdir -p .summit && chmod 700 .summit
if [[ ! -f .summit/summit.db ]]; then
  echo "No database yet in .summit/. Copy .summit/ from your old computer to keep your history (see deploy/README.md), or Summit will download everything from Garmin on first start."
fi

say "3/5 Services"
UNIT_DIR="$HOME/.config/systemd/user"
mkdir -p "$UNIT_DIR"
NODE_BIN="$(command -v node)"
for unit in summit.service summit-backup.service summit-backup.timer; do
  sed -e "s|@ROOT@|$ROOT|g" -e "s|@NODE@|$NODE_BIN|g" "deploy/$unit" > "$UNIT_DIR/$unit"
done
systemctl --user daemon-reload
# Keep user services running without being logged in, and start them at boot.
sudo loginctl enable-linger "$USER"
systemctl --user enable --now summit-backup.timer

say "4/5 Tailscale"
sudo systemctl enable --now tailscaled
if ! tailscale status >/dev/null 2>&1; then
  echo "Log in to Tailscale with the same account as on your phone and PC (a link opens or is printed):"
  sudo tailscale up
fi
HOST="$(tailscale status --json | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).Self.DNSName.replace(/\.$/,"")))')"
echo "This laptop's Tailscale name: $HOST"
# HTTPS on the tailnet, forwarded to Summit on 127.0.0.1. If Tailscale asks you
# to enable HTTPS certificates for your tailnet, follow the link it prints, then re-run this script.
sudo tailscale serve --bg "$PORT"

say "5/5 Login password for your other devices"
if grep -qE '^SUMMIT_PASSWORD_HASH=.+' .env && grep -qE "^SUMMIT_ALLOWED_HOSTS=.*$HOST" .env; then
  echo "A password is already set and $HOST is allowed (change it with: npm run set-password)."
else
  npm run set-password -- --host "$HOST"
fi

systemctl --user enable summit.service
systemctl --user restart summit.service
sleep 3
if systemctl --user is-active --quiet summit.service; then
  say "Summit is running"
  echo "On this laptop:      http://localhost:$PORT"
  echo "On your phone / PC:  https://$HOST   (install Tailscale there and log in with the same account)"
  echo "Logs:                journalctl --user -u summit -f"
else
  echo "Summit did not start. See: journalctl --user -u summit -n 50"
  exit 1
fi
cat <<'EOF'

To keep it running with the lid closed, set in /etc/systemd/logind.conf:
    HandleLidSwitch=ignore
    HandleLidSwitchExternalPower=ignore
then: sudo systemctl restart systemd-logind
EOF
