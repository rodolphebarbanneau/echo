#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Standalone Node command uses local files and writes CLI results to standard streams.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import { checkWidgetDirectoryAsync } from "./checker.ts";

async function main(): Promise<void> {
  const [command, target] = NodeProcess.argv.slice(2);
  if (command !== "check" || !target) {
    console.error("Usage: echo-widget check <widget-directory>");
    NodeProcess.exit(1);
  }
  const resolved = NodePath.resolve(target);
  const result = await checkWidgetDirectoryAsync(resolved);
  for (const warning of result.warnings) {
    console.warn(`[warn] ${warning}`);
  }
  if (!result.ok) {
    for (const err of result.errors) {
      console.error(`[error] ${err}`);
    }
    NodeProcess.exit(1);
  }
  console.log(
    `[ok] Widget ${NodePath.basename(resolved)} valid (sizes: ${result.sizesChecked.join(", ")}).`,
  );
}

function resolveCanonicalPath(p: string): string {
  try {
    return NodeFS.realpathSync(p);
  } catch {
    return NodePath.resolve(p);
  }
}

if (
  NodeProcess.argv[1] &&
  resolveCanonicalPath(NodeProcess.argv[1]) === resolveCanonicalPath(import.meta.filename)
) {
  void main();
}
