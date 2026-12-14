// Node's --permission disables fsync. Keep atomic visibility for ephemeral native
// settings/runtime records. SQLite remains the normal native implementation.
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import * as Effect from "../../../.build/t3code/apps/server/node_modules/effect/dist/Effect.js";
import * as FileSystem from "../../../.build/t3code/apps/server/node_modules/effect/dist/FileSystem.js";
export { isWindowsRenameLock } from "../../../.build/t3code/packages/shared/src/atomicWrite.ts";

export const writeFileStringAtomically = (input: {
  readonly filePath: string;
  readonly contents: string | Iterable<string>;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(dirname(input.filePath), { recursive: true });
    const temp = input.filePath + "." + randomUUID();
    const text =
      typeof input.contents === "string" ? input.contents : Array.from(input.contents).join("");
    yield* fs.writeFileString(temp, text, { flag: "wx", mode: 0o600 });
    yield* fs.rename(temp, input.filePath);
  });
