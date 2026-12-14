import * as Fs from "node:fs";
import { createRequire } from "node:module";
import * as Path from "node:path";
import * as Process from "node:process";
import { BUILD_DIR } from "./paths.ts";

export function loadPlaywright(): typeof import("../../.build/t3code/apps/desktop/node_modules/playwright-core/index.d.ts") {
  return createRequire(Path.join(BUILD_DIR, "apps/desktop/package.json"))("playwright-core");
}

// Keep background services, extensions, OS keyrings and external hostnames out
// of the synthetic browser. CI also isolates the complete process tree.
export const offlineBrowserArgs = [
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-sync",
  "--disable-default-apps",
  "--disable-extensions",
  "--disable-domain-reliability",
  "--no-first-run",
  "--no-default-browser-check",
  "--proxy-server=http://127.0.0.1:9",
  "--password-store=basic",
  "--use-mock-keychain",
  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
];

export function findBrowserExecutable(): string {
  const env = Process.env;
  const mac = (name: string) => `/Applications/${name}.app/Contents/MacOS/${name}`;
  const candidates =
    Process.platform === "win32"
      ? [
          [env["ProgramFiles(x86)"], "Microsoft/Edge/Application/msedge.exe"],
          [env.ProgramFiles, "Microsoft/Edge/Application/msedge.exe"],
          [env.ProgramFiles, "Google/Chrome/Application/chrome.exe"],
          [env["ProgramFiles(x86)"], "Google/Chrome/Application/chrome.exe"],
          [env.LOCALAPPDATA, "Google/Chrome/Application/chrome.exe"],
        ]
          .filter((parts): parts is [string, string] => Boolean(parts[0]))
          .map(([root, rel]) => Path.join(root, rel))
      : Process.platform === "darwin"
        ? [mac("Google Chrome"), mac("Microsoft Edge"), mac("Chromium")]
        : ["google-chrome", "chromium", "chromium-browser", "microsoft-edge"].map(
            (name) => `/usr/bin/${name}`,
          );
  const override = env.ECHO_E2E_BROWSER;
  const { chromium } = loadPlaywright();
  const found =
    (override && Fs.existsSync(override) ? override : null) ??
    [chromium.executablePath(), ...candidates].find((p) => Fs.existsSync(p));
  if (!found) {
    throw new Error(
      "No Chromium-based browser found. Set ECHO_E2E_BROWSER to its executable path.",
    );
  }
  return found;
}
