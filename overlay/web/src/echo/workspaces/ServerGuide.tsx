import { useState } from "react";
import { Button, Input, randomUUID } from "../t3";

/** Render commands as plain text. Never run shell commands on the selected environment. */
export function ServerGuide({ name, pair }: { name: string; pair: () => void }) {
  const [address, setAddress] = useState("");
  const [port, setPort] = useState("3773");
  const [sshHost, setSshHost] = useState("");
  const [suffix] = useState(() => randomUUID().replaceAll("-", ""));
  const instance = "echo-" + suffix;
  const validPort = /^[1-9]\d{3,4}$/u.test(port) && Number(port) >= 1024 && Number(port) <= 65535;
  const target = sshHost.trim();
  const trustedFormat = /^(?:[a-zA-Z0-9_][\w.-]*@)?[a-zA-Z0-9][\w.-]*$/u.test(target);
  const origin = serverOrigin(address.trim());
  const label = name
    .trim()
    .replace(/[\p{C}]/gu, "")
    .replaceAll("'", "'\\''");
  const code =
    "block max-w-full select-all overflow-auto rounded-lg border bg-card p-3 font-mono text-xs text-foreground";
  return (
    <div className="space-y-4 text-sm">
      <p>
        Each workspace needs a separate container, data volume and address. Use a separate OS
        account or isolated service for each owner.
      </p>
      <div className="flex flex-wrap gap-3">
        <label className="min-w-0 flex-1 basis-52">
          Public HTTPS address
          <Input
            type="url"
            className="mt-1"
            value={address}
            placeholder="https://echo.example.com"
            onChange={(event) => setAddress(event.target.value)}
          />
        </label>
        <label className="w-28">
          Local port
          <Input
            className="mt-1"
            inputMode="numeric"
            value={port}
            onChange={(event) => setPort(event.target.value)}
          />
        </label>
      </div>
      <label className="block">
        SSH destination (optional)
        <Input
          className="mt-1"
          value={sshHost}
          placeholder="user@server"
          onChange={(event) => setSshHost(event.target.value)}
        />
      </label>
      {validPort && origin && label ? (
        <>
          <p className="text-muted-foreground">
            Start a new host. Forward HTTPS and WebSocket traffic from {origin} to 127.0.0.1:{port}{" "}
            through your reverse proxy.
          </p>
          {target ? (
            trustedFormat ? (
              <>
                <p className="text-muted-foreground">
                  Run this in Bash from your local Echo checkout. Use a trusted SSH alias with
                  Docker access. Echo builds the image on the server and checks its public identity.
                </p>
                <code
                  className={code}
                >{`node scripts/provision-workspace.ts --host ${target} --instance ${instance} --name '${label}' --origin ${origin} --port ${port} --apply`}</code>
              </>
            ) : (
              <p role="alert">Use an SSH host alias or user@host.</p>
            )
          ) : (
            <>
              <p className="text-muted-foreground">
                Run these commands in Bash from the Echo checkout on your server.
              </p>
              <code className={code}>
                docker build -f deploy/docker/Dockerfile -t echo-master .
              </code>
              <code
                className={code}
              >{`docker run -d --name ${instance} --restart unless-stopped -p 127.0.0.1:${Number(port)}:3773 -v ${instance}-data:/data/echo -e ECHO_MASTER_NAME='${label}' -e ECHO_PUBLIC_URL='${origin}' echo-master`}</code>
            </>
          )}
          <p className="text-muted-foreground">
            Generate a one-time link in a private terminal. Use {origin} in place of its local
            address and keep the pairing fragment intact.
          </p>
          {(!target || trustedFormat) && (
            <code
              className={code}
            >{`docker ${target ? "--host ssh://" + target + " " : ""}exec ${instance} node /opt/echo/dist/bin.mjs pair --base-dir /data/echo/t3`}</code>
          )}
          <Button className="w-full" onClick={pair}>
            Connect and verify
          </Button>
        </>
      ) : (
        <p role="status" className="text-muted-foreground">
          Enter a name, an HTTPS origin without a path and an unused port from 1024 to 65535 to
          generate the launch command.
        </p>
      )}
    </div>
  );
}

function serverOrigin(value: string) {
  try {
    const url = new URL(value);
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash &&
      /^[a-z\d.:[\]-]+$/iu.test(url.host)
    )
      return url.origin;
  } catch {
    /* Wait for the complete address. */
  }
  return null;
}
