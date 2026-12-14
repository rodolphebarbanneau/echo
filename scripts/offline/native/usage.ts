// The native usage panel normally refreshes prices from GitHub on connect.
// Its only rate source here is an in-memory table for the recording adapter.
import * as Layer from "../../../.build/t3code/apps/server/node_modules/effect/dist/Layer.js";
import * as Effect from "../../../.build/t3code/apps/server/node_modules/effect/dist/Effect.js";
import * as HttpClient from "../../../.build/t3code/apps/server/node_modules/effect/dist/http/HttpClient.js";
import * as HttpClientResponse from "../../../.build/t3code/apps/server/node_modules/effect/dist/http/HttpClientResponse.js";
import { make, UsageService } from "../../../.build/t3code/apps/server/src/usage/UsageService.ts";
export { UsageService };

const rates = HttpClient.make((request) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      Response.json({ "echo-offline": { input_cost_per_token: 0, output_cost_per_token: 0 } }),
    ),
  ),
);
export const layer = Layer.effect(
  UsageService,
  make.pipe(Effect.provideService(HttpClient.HttpClient, rates)),
);
