import { nowIso } from "../time.ts";
import type { SpaceId } from "@echo/contracts";
import { wrapUntrustedWorkerOutput } from "../engine/WakePacket.ts";
import { sha256Hex } from "../recordIdentity.ts";
import { MAX_MCP_RESULT_BYTES, sliceUtf16Safe } from "./mcpResponseBudget.ts";
import {
  requireSpaceScope,
  requireNonEmptyString,
  type ToolServices,
  type ToolHandlers,
} from "./tools.ts";

export function createRouteTools({
  dispatcher,
  store,
}: Pick<ToolServices, "dispatcher" | "store">) {
  return {
    echo_acknowledge_route({ binding, args, commit }) {
      if (binding.scope !== "root") throw new Error("Only Root may acknowledge a route.");
      const acknowledged = commit(() =>
        dispatcher.inbox.acknowledge(
          requireNonEmptyString(args, "routeId"),
          requireNonEmptyString(args, "reason"),
          args.kind,
          args.reference,
        ),
      );
      dispatcher.inbox.routes.recover();
      return acknowledged;
    },

    echo_read_route({ binding, args }) {
      const route = dispatcher.inbox.readRoute(
        binding.spaceId,
        requireNonEmptyString(args, "routeId"),
      );
      const start = args.offset ?? 0;
      if (
        typeof start !== "number" ||
        !Number.isSafeInteger(start) ||
        start < 0 ||
        start > route.message.length
      )
        throw new Error("Invalid route offset.");
      if (
        start &&
        start < route.message.length &&
        /^[\uDC00-\uDFFF]/u.test(route.message.slice(start))
      )
        throw new Error("Continue at a valid route offset.");
      let size = route.message.length - start;
      for (;;) {
        const { slice, endOffset } = sliceUtf16Safe(route.message, start, size);
        const page = {
          ...route,
          message: wrapUntrustedWorkerOutput("routed request", slice),
          expectedResponse:
            route.expectedResponse &&
            wrapUntrustedWorkerOutput("expected response", route.expectedResponse),
          ...("acknowledgment" in route && typeof route.acknowledgment === "string"
            ? {
                acknowledgment: wrapUntrustedWorkerOutput(
                  "route disposition",
                  route.acknowledgment,
                ),
              }
            : {}),
          outcome: route.outcome && wrapUntrustedWorkerOutput("routed response", route.outcome),
          truncated: endOffset < route.message.length,
          nextOffset: endOffset < route.message.length ? endOffset : null,
        };
        if (Buffer.byteLength(JSON.stringify(page)) <= MAX_MCP_RESULT_BYTES - 512) return page;
        if (size < 2) throw new Error("Route exceeds the maximum response size.");
        size = Math.floor(size / 2);
      }
    },

    echo_report_route({ binding, args }) {
      return {
        routeId: dispatcher.inbox.respond(
          requireSpaceScope(binding),
          requireNonEmptyString(args, "routeId"),
          requireNonEmptyString(args, "outcome"),
          args.status,
        ).routeId,
        reported: true,
      };
    },

    echo_route({ args, activeWake, activeRunId }) {
      const targetSpaceId = requireNonEmptyString(args, "targetSpaceId") as SpaceId;
      const message = requireNonEmptyString(args, "message");
      const space = store.getSpace(targetSpaceId);
      if (space?.status !== "active") {
        throw new Error(`Active target Space not found: ${targetSpaceId}`);
      }
      const routeId = dispatcher.inbox.route(
        targetSpaceId,
        message,
        args.parentId !== undefined
          ? requireNonEmptyString(args, "parentId")
          : typeof args.idempotencyKey === "string"
            ? "request_" + sha256Hex(args.idempotencyKey.trim())
            : (activeWake?.id ?? (activeRunId && "request_" + sha256Hex(activeRunId))),
        args,
      );
      const request = dispatcher.inbox.readRoute(null, routeId);
      return {
        routed: true,
        routeId,
        targetSpaceId,
        parentId: "parentId" in request ? request.parentId : undefined,
        state: request.state,
        deadlineAt: request.deadlineAt,
        at: nowIso(),
      };
    },
  } satisfies Partial<ToolHandlers>;
}
