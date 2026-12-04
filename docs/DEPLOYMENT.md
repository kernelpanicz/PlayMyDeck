# Deployment

Target: `https://deck.playmy.net/`, HTTPS/WSS, on the Windows machine that runs
VMware Workstation. The server listens on loopback and a tunnel or reverse proxy
terminates TLS.

> This document is the production target, not something that was deployed from
> this development machine. Validate DNS, certificates, WSS and auth on your own
> host before announcing the URL.

## 1. Build and configure the server

```bash
bun install
bun run build
cp .env.example .env
```

Minimum production `.env`:

```ini
PMD_MODE=live
HOST=127.0.0.1
PORT=8787
PUBLIC_ORIGIN=https://deck.playmy.net
VMX_PATH=C:\Users\you\Documents\Virtual Machines\Bazzite\Bazzite.vmx
AGENT_BIND=0.0.0.0
AGENT_PORT=8790
DATA_DIR=./data
```

- `PUBLIC_ORIGIN` controls secure cookies, canonical links and CSP; with HTTPS it
  must be the `https://` origin.
- Keep the admin password and agent token out of the repository. They are
  generated under `data/` on first boot, or set `ADMIN_PASSWORD`/`AGENT_TOKEN`
  yourself before first start.
- Run it once in the foreground to confirm `/api/health` and the agent, then set
  up the service/tunnel.

## 2. Recommended: Cloudflare Tunnel

The tunnel gives HTTPS/WSS without opening inbound ports and works from a Windows
machine behind NAT.

```powershell
winget install --id Cloudflare.cloudflared
cloudflared tunnel login
cloudflared tunnel create playmydeck
```

Copy `deployment/cloudflared.yml.example` to
`C:\Users\you\.cloudflared\config.yml`, fill in the tunnel UUID and credentials
path, then route DNS:

```powershell
cloudflared tunnel route dns playmydeck deck.playmy.net
cloudflared tunnel run playmydeck       # test in the foreground
cloudflared service install             # install as a Windows service
```

The ingress maps `deck.playmy.net` to `http://127.0.0.1:8787`. WebSockets are
proxied by default. Do not add an `http2`/`quic` restriction unless you have
tested WSS through it.

Health check from the host:

```powershell
curl.exe https://deck.playmy.net/api/health
```

Then open the site in a browser and confirm:
- the page is HTTPS and the WebSocket connects (`wss://…/ws`);
- video plays and the admin can log in;
- a second browser joins the queue and sees the first player's turn.

## 3. Alternative: reverse proxy with certificates

If you control inbound ports 80/443, use Caddy (automatic TLS) or nginx. Examples:

- `deployment/Caddyfile`
- `deployment/nginx-playmydeck.conf` (nginx + certbot; adjust paths/domains)

The app already sets its own CSP and security headers; do not strip them. Forward
`/api` and `/ws` to `127.0.0.1:8787` and set `X-Forwarded-Proto` so the app's
same-origin check sees HTTPS.

Windows firewall: allow 80/443 only for the proxy. Keep 8787 and 8790 closed to
the internet. The agent port may be allowed only from the VMware NAT subnet:

```powershell
New-NetFirewallRule -DisplayName "PlayMyDeck agent (VMware NAT)" `
  -Direction Inbound -Protocol TCP -LocalPort 8790 `
  -RemoteAddress 192.168.237.0/24 -Action Allow
```

## 4. Run the server as a service

### Option A — Task Scheduler (simplest with VMware Workstation)

VMware Workstation is a desktop application. Running the server at logon in the
same user session avoids service-account issues with VM files:

1. Task Scheduler → Create Task.
2. General: "Run only when user is logged on".
3. Trigger: At log on.
4. Action: start `bun.exe` with argument `backend\src\index.ts`; Start in:
   `C:\path\to\PlayMyDeck`.
5. Settings: restart on failure.

The server loads `.env` from its working directory. Build the frontend once
(`bun run build`) before starting.

### Option B — WinSW / NSSM Windows service

Use `deployment/playmydeck-winsw.xml` as a starting point or `nssm install
PlayMyDeck`. Run the service as the **same Windows user** that owns the VMware
VMs and can run `vmrun`; a LocalSystem service may not have access to that user's
VMware preferences. Test VM start/stop under that account before relying on it.

### Option C — Linux host

The server is Node/Bun-compatible. `deployment/playmydeck.service` is a systemd
unit for a Linux host; install Bun, build, copy the project to
`/opt/playmydeck`, create a `playmydeck` user that can run `vmrun` (Workstation
for Linux) and start the unit. This path is untested with VMware on Linux.

## 5. Operational checklist

- [ ] `PMD_MODE=live`, `PUBLIC_ORIGIN=https://deck.playmy.net`
- [ ] `bun run build` completed; server serves the SPA from `frontend/dist`
- [ ] `/api/health` returns `ok: true`, `agent: true`
- [ ] HTTPS and WSS work on the real domain; login cookie is `Secure`
- [ ] agent port reachable only from the VM network
- [ ] admin password stored in a password manager; token backed up
- [ ] `data/` backed up (queue/settings/chat + secrets)
- [ ] log rotation for the server and tunnel
- [ ] VM snapshot taken after a clean agent install
- [ ] queue/session timers and release-all verified on a real turn
- [ ] no simulated preview visible in live mode

## 6. Updating

```bash
git pull
bun install
bun run build
# restart the server process/service
```

`data/` is not in git; keep it across updates. The state document has a version
field and is validated on load; if it is ever unreadable, the server backs it up
as `state.json.corrupt-<timestamp>` and starts from a safe empty state instead of
crashing.

## 7. Secret rotation

- **Agent token:** stop the server, delete `data/agent-token.txt` (or set a new
  `AGENT_TOKEN`), start it, copy the new token into `/etc/playmydeck/agent.json`
  in the guest, restart the agent. The old connection is dropped.
- **Admin password:** delete `data/admin-password.txt` (or change
  `ADMIN_PASSWORD`) and restart. Existing admin sessions are invalidated because
  the signing secret can also be rotated by deleting `data/session.secret`
  (this also invalidates viewer cookies).

Never commit `.env`, `data/` or the guest `agent.json`.
