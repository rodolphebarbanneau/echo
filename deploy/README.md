# Running Echo Master on a VPS or Always-On Server

Echo cleanly separates **where Echo Master runs** from **where you run the Echo Desktop client**.
You can host Echo Master 24/7 on a VPS (or home server) and use Echo Desktop on your laptop in
**Worker** mode (local repos still run on your laptop, no duplicate Master) or **Client-only** mode
(no local server at all).

## 1. Start Echo Master on your VPS

### Option A: Docker

```bash
git submodule update --init --depth=1 upstream/t3code
docker build -f deploy/docker/Dockerfile -t echo-master .
docker run -d --name echo-master --restart unless-stopped \
  -p 3773:3773 \
  -v echo-data:/data/echo \
  -e ECHO_MASTER_NAME="VPS Master" \
  -e ECHO_PUBLIC_URL="https://echo.your-domain.example" \
  echo-master
```

### Option B: systemd (Linux VPS)

1. Install Echo under `/opt/echo`, run `npm run overlay:apply && node scripts/run-in-build.ts --filter @t3tools/web --filter t3 build`.
2. Copy `deploy/systemd/echo-master.service` to `/etc/systemd/system/echo-master.service`.
3. Set `ECHO_PUBLIC_URL` (e.g. your Tailscale Serve or reverse-proxy HTTPS URL) and `ECHO_MASTER_NAME`.
4. Enable and start:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now echo-master
```

To print a fresh pairing link on the VPS, inspect the startup output or run T3's pairing command against your server.

## 2. Connect Echo Desktop on your laptop to the VPS Master

1. Open **Echo Desktop** on your laptop and go to **Settings → Environments**.
2. Click **Connect remote server** (or **Add environment**) and connect to your VPS via pairing link, Tailscale URL, or SSH.
3. In the **Echo Master** section at the top of **Settings → Environments**, pick your VPS as the active **Master server** (or click **Use as Echo Master** on its row).
4. Under **This computer**, switch this machine's **Local server role** to:
   - **Worker** — keeps your local T3 server running (`ECHO_ENABLED=0`) so local repositories and agents still run here without booting a second Echo Master.
   - **Client only** — stops the local server completely; Echo Desktop acts purely as a thin client to your VPS Master.
