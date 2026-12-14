import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { clearStaleGpuCaches, resolveUserDataPath } from "./DesktopUserData.ts";

it.effect.each([
  { sourceName: "t3code", isDevelopment: false },
  { sourceName: "T3 Code (Alpha)", isDevelopment: false },
  { sourceName: "t3code-v2", isDevelopment: false },
  { sourceName: "T3 Code (Dev)", isDevelopment: true },
  { sourceName: "t3code-dev", isDevelopment: true },
])(
  "keeps Echo's Windows profile and credentials isolated from $sourceName",
  ({ sourceName, isDevelopment }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const appDataDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "echo-profile-" });
      const source = path.join(appDataDirectory, sourceName);
      const sourceState = path.join(source, "Local State");
      const sourceLock = path.join(source, "IndexedDB", "LOCK");
      const credentials = '{"os_crypt":{"encrypted_key":"test-encrypted-key"}}';
      yield* fs.makeDirectory(path.join(source, "IndexedDB"), { recursive: true });
      yield* fs.writeFileString(sourceState, credentials);
      yield* fs.writeFileString(sourceLock, "T3 Code owns this database");

      const input = { appDataDirectory, isDevelopment, platform: "win32" } as const;
      const profile = yield* resolveUserDataPath(input);
      assert.equal(profile, path.join(appDataDirectory, isDevelopment ? "echo-dev" : "echo-v1"));
      const echoState = path.join(profile, "Local State");
      assert.isFalse(yield* fs.exists(echoState));
      assert.isFalse(yield* fs.exists(path.join(profile, "IndexedDB")));

      yield* fs.makeDirectory(profile, { recursive: true });
      yield* fs.writeFileString(echoState, "existing Echo state");
      assert.equal(yield* resolveUserDataPath(input), profile);
      assert.equal(yield* fs.readFileString(echoState), "existing Echo state");
      assert.isFalse(yield* fs.exists(path.join(profile, "IndexedDB")));
      assert.equal(yield* fs.readFileString(sourceState), credentials);
      assert.equal(yield* fs.readFileString(sourceLock), "T3 Code owns this database");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const gpuCacheDirectories = [
  "GPUCache",
  "GrShaderCache",
  "ShaderCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GPUPersistentCache",
];

it.effect.each([{ profile: "written by Electron 44.10.0", marker: "44.10.0" }])(
  "clears GPU caches $profile once when Electron 44.10.1 starts",
  ({ marker }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const userDataPath = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v2-gpu-cache-" });
      for (const name of gpuCacheDirectories) {
        yield* fs.makeDirectory(path.join(userDataPath, name), { recursive: true });
        yield* fs.writeFileString(path.join(userDataPath, name, "data_0"), "44.10.0 shaders");
      }
      yield* fs.makeDirectory(path.join(userDataPath, "Local Storage"), { recursive: true });
      yield* fs.writeFileString(path.join(userDataPath, "Local Storage", "LOCK"), "profile");
      yield* fs.writeFileString(path.join(userDataPath, "Local State"), "profile");
      if (marker !== undefined) {
        yield* fs.writeFileString(path.join(userDataPath, "gpu-cache-electron-version"), marker);
      }

      yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });

      const survivingCaches: Array<string> = [];
      for (const name of gpuCacheDirectories) {
        if (yield* fs.exists(path.join(userDataPath, name))) survivingCaches.push(name);
      }
      assert.deepStrictEqual(survivingCaches, []);
      assert.equal(
        yield* fs.readFileString(path.join(userDataPath, "Local Storage", "LOCK")),
        "profile",
      );
      assert.equal(yield* fs.readFileString(path.join(userDataPath, "Local State")), "profile");

      yield* fs.makeDirectory(path.join(userDataPath, "GPUCache"));
      yield* fs.writeFileString(path.join(userDataPath, "GPUCache", "data_0"), "44.10.1 shaders");
      yield* clearStaleGpuCaches({ userDataPath, electronVersion: "44.10.1" });
      assert.equal(
        yield* fs.readFileString(path.join(userDataPath, "GPUCache", "data_0")),
        "44.10.1 shaders",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
