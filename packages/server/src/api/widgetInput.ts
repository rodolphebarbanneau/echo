import * as Schema from "effect/Schema";
import { EchoRpcError, WidgetSize } from "@echo/contracts";

const decodeWidgetSize = Schema.decodeUnknownSync(WidgetSize);

export function parseWidgetSize(raw: unknown): WidgetSize {
  try {
    return decodeWidgetSize(raw);
  } catch {
    throw new EchoRpcError({
      code: "invalid_input",
      reason: `Invalid widget size: ${String(raw)} (expected "s", "l", or "xl").`,
    });
  }
}

const isWidgetConfig = Schema.is(Schema.Record(Schema.String, Schema.Json));

export function parseWidgetConfig(raw: unknown) {
  if (
    !isWidgetConfig(raw) ||
    (Object.getPrototypeOf(raw) !== Object.prototype && Object.getPrototypeOf(raw) !== null)
  ) {
    throw new EchoRpcError({
      code: "invalid_input",
      reason: "Widget config must be a JSON object.",
    });
  }
  return raw;
}
