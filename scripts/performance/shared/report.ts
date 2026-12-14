import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Use the same pretty-printed JSON and final newline on disk and stdout. */
export function writeReport(path: string | null, report: unknown): string {
  const json = JSON.stringify(report, null, 2) + "\n";
  if (path) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, json, "utf8");
  }
  return json;
}
