# Running Echo Master on a VPS or Always-On Server

Echo cleanly separates **where Echo Master runs** from **where you run the Echo Desktop client**.
You can host Echo Master 24/7 on a VPS (or home server) and use Echo Desktop on your laptop in
**Worker** mode (local repos still run on your laptop, no duplicate Master) or **Client-only** mode
(no local server at all).

## 1. Start Echo Master on your VPS

### Option A: Docker

Run these commands from the Echo repository root. The build downloads the pinned T3 Code
commit itself and installs dependencies using the overlay lockfile. The example publishes
the port on loopback for a reverse proxy or Tailscale Serve on the host.

```bash
docker build -f deploy/docker/Dockerfile -t echo-master .
docker run -d --name echo-master --restart unless-stopped \
  -p 127.0.0.1:3773:3773 \
  -v echo-data:/data/echo \
  -e ECHO_MASTER_NAME="VPS Master" \
  -e ECHO_PUBLIC_URL="https://echo.your-domain.example" \
  echo-master
```

The container runs as the Node image's `node` user (UID 1000). Make sure existing volumes or
bind mounts are writable by that user. The example assumes an HTTPS proxy forwards HTTP
and WebSocket traffic to `127.0.0.1:3773`. Set `ECHO_PUBLIC_URL` to the reachable proxy URL.

### Option B: systemd (Linux VPS)

Install Echo under `/opt/echo`. For a source build, install Git, Vite+ and the Node version
in `upstream/t3code/package.json` (currently 26.14.0). Build the server and its embedded web client
from the repository root.

```bash
git submodule update --init --depth=1 upstream/t3code
npm run overlay:apply
node scripts/run-in-build.ts --filter t3 build
```

The unit runs as the dedicated `echo` account. Create that system user with home
`/var/lib/echo` if needed. Ensure the account can read the build and run Node, Git and any
local agent CLIs on the service PATH. Systemd creates the private state directory.
When upgrading an existing deployment, ensure the account can access its previous data.
Copy `deploy/systemd/echo-master.service` to `/etc/systemd/system/echo-master.service`, set
`ECHO_PUBLIC_URL` and `ECHO_MASTER_NAME` there, then enable and start the service.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now echo-master
```

### Other service launchers

On macOS or Windows, run the same source build commands first.

- On macOS, replace the user and checkout paths in `deploy/launchd/dev.echo.master.plist` and
  create `~/.echo/logs` before loading the LaunchAgent. Check that its PATH includes Node and Git.
  The template now uses `~/.echo/t3` for T3 state. When upgrading, set `--base-dir` to your
  existing directory (previously `~/.t3` by default) to keep using its projects and pairings.
- On Windows, run `deploy\windows\install-echo-service.ps1` from PowerShell to register a task for
  the current user's logon. Use `-EchoHome` or `-Port` to override the defaults. The task runs the
  built CLI directly and keeps Echo data and T3 data under the selected home. Older tasks
  applied a custom `-EchoHome` only to T3 data. Check your existing Echo data location before
  upgrading a task with that override.

These launchers set `ECHO_SERVICE=1` so `serve` skips issuing a temporary credential at startup.
Rebuild the server and update the launcher together to enable this behavior. To print a fresh
pairing link, run the command for your deployment.

```bash
# Docker
docker exec echo-master node /opt/echo/dist/bin.mjs pair --base-dir /data/echo/t3

# systemd
sudo -u echo node /opt/echo/.build/t3code/apps/server/dist/bin.mjs pair --base-dir /var/lib/echo/t3
```

The CLI uses the server's listen address for the pairing URL. Behind a reverse proxy,
replace its loopback or container origin with the public HTTPS origin before connecting.
Keep the `/pair#token=…` portion intact. Keep pairing output private. Interactive launches
without `ECHO_SERVICE=1` and older deployments can include a credential in startup logs.

## 2. Connect Echo Desktop on your laptop to the VPS Master

1. Open **Echo Desktop** on your laptop and go to **Settings → Environments**.
2. Click **Connect remote server** (or **Add environment**) and connect to your VPS via pairing link, Tailscale URL, or SSH.
3. In the **Echo Master** section at the top of **Settings → Environments**, pick your VPS as the active **Master server** (or click **Use as Echo Master** on its row).
4. Under **This computer**, switch this machine's **Local server role** to:
   - **Worker** — keeps your local T3 server running (`ECHO_ENABLED=0`) so local repositories and agents still run here without booting a second Echo Master.
   - **Client only** — stops the local server completely; Echo Desktop acts purely as a thin client to your VPS Master.
