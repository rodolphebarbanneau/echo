import * as Fs from "node:fs";
import * as Module from "node:module";
import * as Path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { REPO_ROOT } from "../../shared/paths.ts";

export type OrbitEngineModule = typeof import("../../../overlay/web/src/echo/orbit/orbitEngine.ts");
export type OrbitColorsModule = typeof import("../../../overlay/web/src/echo/orbit/orbitColors.ts");
type OrbitPlacementModule = typeof import("../../../overlay/web/src/echo/orbit/orbitPlacement.ts");

const OVERLAY_ECHO_ROOT = Path.join(REPO_ROOT, "overlay", "web", "src", "echo");

let hooksRegistered = false;

/**
 * Registers a minimal Node 26 resolve hook so extensionless relative imports inside
 * `overlay/web/src/echo` (e.g. `./orbitTypes`, `./orbitGeometry`, `../sidebar/outline`)
 * resolve directly to their `.ts` source files without a build step.
 */
export function ensureOrbitModuleHooks(): void {
  if (hooksRegistered) return;
  hooksRegistered = true;
  Module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        !Path.extname(specifier) &&
        context.parentURL?.startsWith("file:")
      ) {
        const parentPath = fileURLToPath(context.parentURL);
        if (parentPath.startsWith(OVERLAY_ECHO_ROOT)) {
          const candidate = Path.resolve(Path.dirname(parentPath), `${specifier}.ts`);
          if (Fs.existsSync(candidate)) {
            return {
              url: pathToFileURL(candidate).href,
              shortCircuit: true,
            };
          }
        }
      }
      return nextResolve(specifier, context);
    },
  });
}

export async function loadOrbitModules(): Promise<{
  readonly engine: OrbitEngineModule;
  readonly colors: OrbitColorsModule;
  readonly placement: OrbitPlacementModule;
}> {
  ensureOrbitModuleHooks();
  const engineUrl = pathToFileURL(Path.join(OVERLAY_ECHO_ROOT, "orbit", "orbitEngine.ts")).href;
  const colorsUrl = pathToFileURL(Path.join(OVERLAY_ECHO_ROOT, "orbit", "orbitColors.ts")).href;
  const placementUrl = pathToFileURL(
    Path.join(OVERLAY_ECHO_ROOT, "orbit", "orbitPlacement.ts"),
  ).href;
  const [engine, colors, placement] = (await Promise.all([
    import(engineUrl),
    import(colorsUrl),
    import(placementUrl),
  ])) as [OrbitEngineModule, OrbitColorsModule, OrbitPlacementModule];
  return { engine, colors, placement };
}
