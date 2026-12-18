import {
  PUBLIC_GITHUB_PERMISSIONS,
  PUBLIC_GITHUB_UNTRUSTED_NOTICE,
  readPublicGitHub,
} from "../inspection/publicGitHub.ts";
import { nowIso } from "../time.ts";
import { jsonUtf8ByteLength, MAX_MCP_RESULT_BYTES } from "./mcpResponseBudget.ts";
import { requireSpaceScope, type ToolCall, type ToolHandlers, type ToolServices } from "./tools.ts";

const PUBLIC_GITHUB_SOURCE = "https://api.github.com (unauthenticated public read-only)";

export function createPublicGitHubTools(
  deps: Pick<ToolServices, "store" | "threads" | "publicGitHub">,
) {
  const { store, threads, publicGitHub } = deps;

  return {
    echo_read_public_github: async ({ args, binding, activeRunId }: ToolCall) => {
      const spaceId = requireSpaceScope(binding);
      const observedAt = nowIso();
      const currentTurn = async () =>
        !binding.session ||
        ((await binding.session.activeRun()) === activeRunId &&
          threads.resolveMcpToken(binding.token) === binding);
      const result = await readPublicGitHub(args, {
        ...publicGitHub,
        stillActive: async () =>
          (await currentTurn()) && store.getSpace(spaceId)?.status === "active",
      });

      if (!(await currentTurn())) {
        return {
          spaceId,
          source: PUBLIC_GITHUB_SOURCE,
          observedAt,
          repository: result.repository,
          resource: result.resource,
          untrusted: true as const,
          untrustedNotice: PUBLIC_GITHUB_UNTRUSTED_NOTICE,
          permissions: PUBLIC_GITHUB_PERMISSIONS,
          status: "inaccessible" as const,
          redacted: false,
          truncated: false,
          reason: "This turn ended during the public GitHub read.",
          error: {
            category: "session_invalid" as const,
            retryable: false,
            message: "This turn ended during the public GitHub read.",
            nextStep: "Start a new turn before retrying.",
          },
        };
      }

      if (store.getSpace(spaceId)?.status !== "active") {
        return {
          spaceId,
          source: PUBLIC_GITHUB_SOURCE,
          observedAt,
          repository: result.repository,
          resource: result.resource,
          untrusted: true as const,
          untrustedNotice: PUBLIC_GITHUB_UNTRUSTED_NOTICE,
          permissions: PUBLIC_GITHUB_PERMISSIONS,
          status: "inaccessible" as const,
          redacted: false,
          truncated: false,
          reason: "The Space is no longer active.",
          error: {
            category: "session_invalid" as const,
            retryable: false,
            message: "The Space is no longer active.",
            nextStep: "Reopen or select an active Space before reading public repositories.",
          },
        };
      }

      const payload = {
        spaceId,
        source: PUBLIC_GITHUB_SOURCE,
        observedAt,
        ...result,
      };
      if (jsonUtf8ByteLength(payload) > MAX_MCP_RESULT_BYTES) {
        return {
          spaceId,
          source: PUBLIC_GITHUB_SOURCE,
          observedAt,
          repository: result.repository,
          resource: result.resource,
          untrusted: true as const,
          untrustedNotice: PUBLIC_GITHUB_UNTRUSTED_NOTICE,
          permissions: PUBLIC_GITHUB_PERMISSIONS,
          status: "unverifiable" as const,
          redacted: result.redacted,
          truncated: true,
          reason: "The public GitHub response exceeded the inline MCP size limit.",
          error: {
            category: "response_too_large" as const,
            retryable: false,
            message: "The public GitHub response exceeded the inline MCP size limit.",
            nextStep: "Request fewer items with a smaller limit or read a narrower resource.",
          },
        };
      }

      return payload;
    },
  } satisfies Partial<ToolHandlers>;
}
