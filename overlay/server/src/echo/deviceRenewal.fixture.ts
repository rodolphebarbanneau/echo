import { expect } from "@effect/vitest";
import type { AuthClientMetadata } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { makeDpopKey } from "../auth/dpop.testkit.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";

/** Exercise the Echo-specific grant against the native auth suite’s live session store. */
export const verifyEchoDeviceRenewal = Effect.fn("verifyEchoDeviceRenewal")(function* (
  requestMetadata: AuthClientMetadata,
) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const sessions = yield* SessionStore.SessionStore;
  const key = makeDpopKey();
  const subject = "echo-device:dev_21c1244b-8b12-4579-84d5-a6d5aa9ab258";
  const pair = (identity: string) =>
    auth
      .createPairingLink({ subject: identity, scopes: ["orchestration:read"] })
      .pipe(
        Effect.flatMap((link) =>
          auth.exchangeBootstrapCredentialForAccessToken(
            link.credential,
            undefined,
            requestMetadata,
            { proofKeyThumbprint: key.thumbprint },
          ),
        ),
      );
  const valid = yield* pair(subject);
  const other = yield* pair("echo-device:other");
  const renew = (token: string) => auth.renewAccessToken(token, key.thumbprint, Effect.void);
  yield* TestClock.adjust("2 hours");
  const renewed = yield* renew(valid.access_token);
  expect(renewed.scope).toBe("orchestration:read");
  const session = yield* sessions.verify(renewed.access_token);
  expect(session.subject).toBe(subject);
  expect((yield* Effect.flip(renew(other.access_token)))._tag).toBe(
    "ServerAuthInvalidCredentialError",
  );
  expect(yield* auth.revokeSession(session.sessionId)).toBe(true);
  expect((yield* Effect.flip(renew(renewed.access_token)))._tag).toBe(
    "ServerAuthInvalidCredentialError",
  );
});
