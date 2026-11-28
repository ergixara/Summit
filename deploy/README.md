# Hosting Summit on an EndeavourOS laptop

Summit runs as an always-on service on the laptop and is reachable from your phone
and PC through [Tailscale](https://tailscale.com): a private network between your own
devices. Nothing is opened to the internet, the connection is HTTPS, and a password
protects access from other devices. On the laptop itself, `http://localhost:8765`
works without a login.

```
phone / PC ──Tailscale (HTTPS)──▶ tailscale serve ──▶ 127.0.0.1:8765 Summit ──▶ .summit/summit.db
```

## 1. Before you start (on the Windows PC)

1. Make sure the code you want is on GitHub (merge the pull request into `main`).
2. Stop Summit on Windows (Ctrl+C in the terminal running `npm run dev`). Only one
   computer should sync with Garmin; two would keep two diverging databases.
3. Make a fresh backup: `npm run backup` (creates `.summit/backups/summit-<time>.db`).

## 2. Get the code onto the laptop

```bash
sudo pacman -S --needed git github-cli
gh auth login                      # the repository is private
gh repo clone ergixara/Summit ~/Summit
```

(Not merged yet? Add `-- -b claude/summit-audit-garmin-74ed85`.)

## 3. Copy your data and keys

From the Windows PC, copy two things into `~/Summit` on the laptop:

- `.env` (your Garmin key and settings)
- the `.summit` folder (database, FIT files, Garmin token)

Easiest: a USB stick, or, once SSH is enabled on the laptop
(`sudo systemctl enable --now sshd`), from PowerShell in the Summit folder:

```powershell
scp .env user@LAPTOP-NAME:~/Summit/
scp -r .summit user@LAPTOP-NAME:~/Summit/
```

Without the `.summit` folder Summit still works: it downloads your whole Garmin history
again on first start (this takes a while because of Garmin's rate limits).

## 4. Run the setup script

```bash
cd ~/Summit
bash deploy/setup-endeavouros.sh
```

It installs Node.js and Tailscale, builds the app, installs the services, connects the
laptop to Tailscale (log in with the same account you will use on your phone), publishes
Summit on your tailnet with HTTPS, and asks for a login password. If Tailscale asks you
to enable HTTPS certificates for your tailnet, open the link it prints, allow it, and
run the script again.

At the end it prints the address, e.g. `https://summit-laptop.tail1234.ts.net`.

## 5. Phone and PC

Install the Tailscale app, log in with the same account, then open the address above
and log in with your Summit password. On a phone, "Add to Home Screen" makes it feel
like an app.

## Keeping it running

- Lid closed: in `/etc/systemd/logind.conf` set `HandleLidSwitch=ignore` and
  `HandleLidSwitchExternalPower=ignore`, then `sudo systemctl restart systemd-logind`.
- No sleep: in the desktop's power settings, disable automatic suspend on AC power.
- Summit restarts automatically if it stops, and starts at boot (even before you log in).

## Everyday commands

| What | Command |
| --- | --- |
| Status | `systemctl --user status summit` |
| Live logs | `journalctl --user -u summit -f` |
| Restart | `systemctl --user restart summit` |
| Update to the latest code | `cd ~/Summit && git pull && npm ci && npm run build && systemctl --user restart summit` |
| Change password | `npm run set-password` then restart |
| Backup now | `npm run backup` (daily at 03:30 automatically; newest 14 kept in `.summit/backups`) |
| Sync Garmin by hand | `npm run sync` |
| Turn off remote access | `sudo tailscale serve reset` |

## Security notes

- Summit listens only on `127.0.0.1`; only `tailscale serve` forwards to it, and only
  devices on your tailnet can reach that.
- Requests through Tailscale need the password; sessions last 30 days and all end when
  the password changes. Ten wrong attempts lock logins for 15 minutes.
- `.env` and `.summit/` stay on the laptop (they are git-ignored); the setup makes
  them readable only by your user.
- Back up `.summit/backups` somewhere else from time to time (another disk or cloud
  storage you trust): a laptop disk can fail.
