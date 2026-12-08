import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Schema from "effect/Schema";
import {
  WIDGET_LIMITS,
  WidgetManifest,
  WidgetUiNode,
  countWidgetTreeNodes,
  type WidgetCheckResult,
  type WidgetSize,
} from "@echo/contracts";

const decodeManifest = Schema.decodeUnknownSync(WidgetManifest);
const decodeUiNode = Schema.decodeUnknownSync(WidgetUiNode);

export function validateWidgetManifestJson(rawJson: string): {
  readonly manifest: WidgetManifest | null;
  readonly errors: ReadonlyArray<string>;
} {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    const manifest = decodeManifest(parsed);
    const errors: Array<string> = [];
    if (!manifest.sizes.includes(manifest.defaultSize)) {
      errors.push(`defaultSize "${manifest.defaultSize}" must be included in sizes`);
    }
    return { manifest: errors.length === 0 ? manifest : null, errors };
  } catch (error) {
    return {
      manifest: null,
      errors: [`Invalid widget.json: ${error instanceof Error ? error.message : String(error)}`],
    };
  }
}

export function validateWidgetTree(tree: unknown): ReadonlyArray<string> {
  try {
    const decoded = decodeUiNode(tree);
    const serialized = JSON.stringify(decoded);
    const errors: Array<string> = [];
    if (Buffer.byteLength(serialized, "utf8") > WIDGET_LIMITS.treeBytes) {
      errors.push(`Widget tree exceeds ${WIDGET_LIMITS.treeBytes} bytes`);
    }
    const nodes = countWidgetTreeNodes(decoded);
    if (nodes > WIDGET_LIMITS.treeNodes) {
      errors.push(`Widget tree has ${nodes} nodes (limit ${WIDGET_LIMITS.treeNodes})`);
    }
    return errors;
  } catch (error) {
    return [`Invalid widget UI tree: ${error instanceof Error ? error.message : String(error)}`];
  }
}

export function checkWidgetFilesStatic(
  files: Readonly<Record<string, string>>,
): WidgetCheckResult {
  const errors: Array<string> = [];
  const warnings: Array<string> = [];

  const fileNames = Object.keys(files);
  if (fileNames.length > WIDGET_LIMITS.maxImportFiles) {
    errors.push(`Too many files (${fileNames.length} > ${WIDGET_LIMITS.maxImportFiles})`);
  }

  let totalBytes = 0;
  for (const [name, content] of Object.entries(files)) {
    if (name.startsWith("/") || name.includes("..") || name.includes("\\")) {
      errors.push(`Disallowed file path: ${name}`);
    }
    totalBytes += Buffer.byteLength(content, "utf8");
  }
  if (totalBytes > WIDGET_LIMITS.maxImportBytes) {
    errors.push(`Widget bundle exceeds ${WIDGET_LIMITS.maxImportBytes} bytes`);
  }

  const manifestRaw = files["widget.json"];
  if (manifestRaw === undefined) {
    errors.push("Missing required file: widget.json");
  }
  const indexRaw =
    files["index.ts"] ??
    files["index.tsx"] ??
    files["index.js"] ??
    files["widget.ts"] ??
    files["widget.tsx"] ??
    files["widget.js"];
  if (indexRaw === undefined) {
    errors.push("Missing required entrypoint: index.ts or widget.tsx");
  }

  let sizesChecked: Array<WidgetSize> = [];
  if (manifestRaw !== undefined) {
    const { manifest, errors: manifestErrors } = validateWidgetManifestJson(manifestRaw);
    errors.push(...manifestErrors);
    if (manifest !== null) {
      sizesChecked = [...manifest.sizes];
      if ((manifest.capabilities.exec?.length ?? 0) > 0) {
        warnings.push("Requests exec capability (high risk; requires terminal:operate approval).");
      }
      if ((manifest.capabilities.http?.length ?? 0) > 0) {
        warnings.push("Requests outbound HTTP capability (requires approval bound to code digest).");
      }
      if ((manifest.capabilities.mcp?.length ?? 0) > 0) {
        warnings.push("Requests MCP tool capability (shown as may change things; requires approval).");
      }
    }
  }

  if (indexRaw !== undefined) {
    if (/\b(?:require|eval|Function)\s*\(/u.test(indexRaw)) {
      errors.push("Disallowed dynamic code primitive (require/eval/Function) in widget source.");
    }
    if (/\bfrom\s+["'](?:node:[^"']+|fs|path|child_process|net|http|https|os|process)["']/u.test(indexRaw)) {
      errors.push("Widgets have no ambient Node/OS imports; use ctx capabilities only.");
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    sizesChecked,
  };
}

export function checkWidgetDirectory(dirPath: string): WidgetCheckResult {
  if (!Fs.existsSync(dirPath)) {
    return {
      ok: false,
      errors: [`Directory does not exist: ${dirPath}`],
      warnings: [],
      sizesChecked: [],
    };
  }
  const files: Record<string, string> = {};
  const walk = (current: string) => {
    for (const entry of Fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) {
        throw new Error(`Symlinks are not allowed in widget directories: ${entry.name}`);
      }
      const full = Path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        const rel = Path.relative(dirPath, full).replace(/\\/gu, "/");
        files[rel] = Fs.readFileSync(full, "utf8");
      }
    }
  };
  try {
    walk(dirPath);
  } catch (error) {
    return {
      ok: false,
      errors: [error instanceof Error ? error.message : String(error)],
      warnings: [],
      sizesChecked: [],
    };
  }
  return checkWidgetFilesStatic(files);
}
