import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Process from "node:process";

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
  const found =
    (override && Fs.existsSync(override) ? override : null) ??
    candidates.find((p) => Fs.existsSync(p));
  if (!found) {
    throw new Error(
      "No Chromium-based browser found. Set ECHO_E2E_BROWSER to its executable path.",
    );
  }
  return found;
}
