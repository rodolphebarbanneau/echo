// Do not rehydrate the user's shell/registry, probe usage or fetch a model catalog.
import * as Effect from "../../../.build/t3code/apps/server/node_modules/effect/dist/Effect.js";
export { expandHomePath, resolveBaseDir } from "../../../.build/t3code/apps/server/src/os-jank.ts";
export * from "../../../.build/t3code/apps/server/src/provider/ModelManifest.ts";
export { layerTest as layer } from "../../../.build/t3code/apps/server/src/provider/ModelManifest.ts";
export const fixPath = () => Effect.void;
export const readLoginShellVariables = () => Effect.succeed({});
export const refreshWindowsPath = () => Effect.succeed(false);
export const refreshPathFromLoginShell = () => Effect.void;
// Settings requests voice status even outside the Voice page. Expose the same
// capability to the environment and speech service before either probes hardware.
export const isSpeechPlatformSupported = () => false;
