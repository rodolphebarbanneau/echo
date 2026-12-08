import * as Path from "node:path";
import * as Process from "node:process";
import { checkWidgetDirectory } from "./checker.ts";

function main(): void {
  const [command, target] = Process.argv.slice(2);
  if (command !== "check" || !target) {
    console.error("Usage: echo-widget check <widget-directory>");
    Process.exit(1);
  }
  const resolved = Path.resolve(target);
  const result = checkWidgetDirectory(resolved);
  for (const warning of result.warnings) {
    console.warn(`[warn] ${warning}`);
  }
  if (!result.ok) {
    for (const err of result.errors) {
      console.error(`[error] ${err}`);
    }
    Process.exit(1);
  }
  console.log(`[ok] Widget ${Path.basename(resolved)} valid (sizes: ${result.sizesChecked.join(", ")}).`);
}

if (Process.argv[1] && Path.resolve(Process.argv[1]) === Path.resolve(import.meta.filename)) {
  main();
}
