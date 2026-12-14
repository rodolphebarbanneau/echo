# Running Echo Master on a VPS or Always-On Server

A workspace host runs one Echo database and a dedicated T3 Code environment. Keep it online on a VPS or home server so work continues when you close Echo Desktop on your laptop. You can enable local execution on the laptop separately.

## 1. Start Echo Master on your VPS

### Option A: Docker

**From a trusted SSH client** you can run the following command from a clean Echo release checkout. The client needs Node.js, Docker CLI and an existing SSH destination with verified host keys and Docker access. Configure your HTTPS reverse proxy to forward HTTP and WebSocket traffic to the selected loopback port on that server.

```bash
node scripts/provision-workspace.ts --host user@server --name Personal --origin https://echo.example.com --port 3773 --apply
```

Omit `--apply` for a dry run. The installer builds the image over Docker’s SSH transport, creates an isolated container and volume, and compares the T3 identity on the public URL with the one inside the container. It prints a separate pairing command to run privately. If the proxy is unavailable, keep the printed instance name and repeat the command using `--verify --instance echo-…` in place of `--apply`. The check never replaces the existing installation. Each additional workspace needs a different origin and loopback port.

**On the server** you can also deploy directly.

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

## 2. Connect a device

1. On a new device, choose **Connect to a workspace**. On a configured device, open the avatar menu and choose the same action.
2. Select an existing machine or choose **Connect another machine** and use the native connection dialog. Paste the private link, scan its QR code where available, or enter the host and pairing code.
3. Check the workspace, address and permissions. Choose **Connect**. Local execution is off by default. When you need it and have permission, enable **Allow this workspace to run work on this computer** and confirm.
4. To invite a phone or another general-purpose device, issue a workspace invitation under **Sharing & access**. Use the short-lived link once. Keep the bootstrap administrator link private.

The host needs its own route to an execution machine. A laptop’s SSH tunnel may work only from that laptop. If the host cannot reach it, the device connection stays available. Configure a direct VPN or HTTPS address reachable from the host, then retry from **Settings → Environments**.

## 3. Host separate workspaces on one server

Use separate containers or system accounts and separate persistent volumes. For a second Docker container, change the name, loopback port, volume and public URL together.

```bash
docker run -d --name echo-team --restart unless-stopped \
  -p 127.0.0.1:3774:3773 \
  -v echo-team-data:/data/echo \
  -e ECHO_MASTER_NAME="Team" \
  -e ECHO_PUBLIC_URL="https://team.your-domain.example" \
  echo-master
docker exec echo-team node /opt/echo/dist/bin.mjs pair --base-dir /data/echo/t3
```

Route the second HTTPS endpoint and WebSocket traffic to the new port. Keep each installation’s Echo home, T3 state, provider credentials, project permissions, services and backup archive separate. For different owners, isolate OS identities, secrets, file mounts and Docker control access. Never share a writable volume between instances. A running host holds an exclusive writer lock.

For service deployments, take a complete encrypted backup of each installation while it is stopped. Include both Echo and T3 data and preserve ownership and access permissions. Restore only to that installation. See [workspace recovery](../docs/workspaces.mdx) for desktop snapshots.
