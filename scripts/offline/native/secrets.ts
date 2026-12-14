// Node's file permission model disallows fsync and hard links. Use the store's
// private, atomic rename path for the disposable test profile's server keys.
import { randomBytes } from "node:crypto";
import * as Effect from "../../../.build/t3code/apps/server/node_modules/effect/dist/Effect.js";
import * as Option from "../../../.build/t3code/apps/server/node_modules/effect/dist/Option.js";
import * as Layer from "../../../.build/t3code/apps/server/node_modules/effect/dist/Layer.js";
import {
  make,
  ServerSecretStore,
} from "../../../.build/t3code/apps/server/src/auth/ServerSecretStore.ts";
export * from "../../../.build/t3code/apps/server/src/auth/ServerSecretStore.ts";

export const layer = Layer.effect(
  ServerSecretStore,
  Effect.gen(function* () {
    const store = yield* make;
    return ServerSecretStore.of({
      ...store,
      create: store.set,
      getOrCreateRandom: (name, size) =>
        Effect.gen(function* () {
          const current = yield* store.get(name);
          if (Option.isSome(current)) return current.value;
          const value = randomBytes(size);
          yield* store.set(name, value);
          return value;
        }),
    });
  }),
);
