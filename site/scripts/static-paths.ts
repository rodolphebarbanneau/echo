// Static hosts serve files verbatim. Next's router requests flat segment
// names, but on Windows the exporter can emit folders for those same names.
import { copyFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

function visit(dir: string, segmentRoot?: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory() && entry.name !== "_next") {
      visit(file, segmentRoot ?? (entry.name.startsWith("__next.") ? dir : undefined));
    } else if (segmentRoot && entry.isFile() && entry.name.endsWith(".txt")) {
      const target = join(segmentRoot, relative(segmentRoot, file).split(sep).join("."));
      if (existsSync(target)) {
        if (!readFileSync(target).equals(readFileSync(file)))
          throw new Error("Conflicting static route " + target);
      } else copyFileSync(file, target);
    }
  }
}

visit("out");
