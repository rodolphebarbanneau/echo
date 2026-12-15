import { nowIso } from "../time.ts";
import {
  MAX_ACTION_EVIDENCE_BYTES,
  EchoRpcError,
  type EvidenceBlock,
  type EvidenceReference,
  type RunId,
} from "@echo/contracts";
import type { GatewayPullRequestState, T3Gateway } from "../fleet/T3Gateway.ts";

/** Only a verified provider miss returns null. Never expose a raw transport
 * error or treat an unreadable revision as evidence for a merge. */
export async function readPullRequestEvidence(
  gateway: T3Gateway,
  ...[environmentId, projectId, number]: Parameters<T3Gateway["readPullRequest"]>
): Promise<GatewayPullRequestState | null> {
  const unavailable = () =>
    new EchoRpcError({
      code: "unavailable",
      reason: "The pull request could not be verified. Check the connection and try again.",
    });
  let pr: GatewayPullRequestState | null;
  try {
    pr = await gateway.readPullRequest(environmentId, projectId, number);
  } catch {
    throw unavailable();
  }
  if (pr === null) return null;
  if (
    pr?.number !== number ||
    [pr.repository, pr.headSha, pr.baseBranch].some(
      (field) => typeof field !== "string" || !field.trim(),
    ) ||
    !Array.isArray(pr.checks) ||
    pr.checks.some(
      (check) =>
        !check ||
        typeof check.name !== "string" ||
        typeof check.detail !== "string" ||
        !["ok", "warn", "fail", "pending"].includes(check.status),
    )
  )
    throw unavailable();
  return {
    ...pr,
    allChecksGreen:
      pr.allChecksGreen === true &&
      pr.checks.length > 0 &&
      pr.checks.every((check) => check.status === "ok"),
  };
}

function jsonCharUtf8Bytes(code: number): number {
  if (code < 0x20) {
    return code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d
      ? 2
      : 6;
  }
  if (code < 0x80) return code === 0x22 || code === 0x5c ? 2 : 1;
  if (code < 0x800) return 2;
  return 3;
}

function fitFieldToUtf8ByteBudget<T extends EvidenceBlock>(
  block: T,
  field: "patch" | "markdown" | "body" | "note" | "output" | "command",
  suffix: string,
  maxBytes: number,
  mutate: (text: string) => T,
): T | null {
  const source = (block as unknown as Record<string, string>)[field] ?? "";
  const emptyCandidate = mutate(suffix);
  const emptyBytes = Buffer.byteLength(JSON.stringify(emptyCandidate), "utf8");
  if (emptyBytes > maxBytes) {
    return null;
  }
  const prefixBudget = maxBytes - emptyBytes;
  let used = 0;
  let end = 0;
  while (end < source.length) {
    const code = source.charCodeAt(end);
    let charBytes: number;
    let step = 1;
    if (code >= 0xd800 && code <= 0xdbff) {
      if (end + 1 < source.length) {
        const next = source.charCodeAt(end + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          charBytes = 4;
          step = 2;
        } else {
          charBytes = 6;
        }
      } else {
        charBytes = 6;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      charBytes = 6;
    } else {
      charBytes = jsonCharUtf8Bytes(code);
    }
    if (used + charBytes > prefixBudget) break;
    used += charBytes;
    end += step;
  }
  const direct = mutate(`${source.slice(0, end)}${suffix}`);
  if (Buffer.byteLength(JSON.stringify(direct), "utf8") <= maxBytes) {
    return direct;
  }
  // Defensive fallback if serialization differs in an unexpected edge case.
  let low = 0;
  let high = end;
  let best = emptyCandidate;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const safeMid =
      mid > 0 &&
      mid < source.length &&
      source.charCodeAt(mid - 1) >= 0xd800 &&
      source.charCodeAt(mid - 1) <= 0xdbff
        ? mid - 1
        : mid;
    const candidate = mutate(`${source.slice(0, safeMid)}${suffix}`);
    if (Buffer.byteLength(JSON.stringify(candidate), "utf8") <= maxBytes) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

/**
 * Enforces `MAX_ACTION_EVIDENCE_BYTES` over the exact UTF-8 serialized JSON byte length
 * of an EvidenceBlock array (including brackets and commas).
 */
export function enforceEvidenceByteCap(
  inputBlocks: ReadonlyArray<EvidenceBlock>,
  maxBytes = MAX_ACTION_EVIDENCE_BYTES,
): ReadonlyArray<EvidenceBlock> {
  const blocks: Array<EvidenceBlock> = [];
  // Account for JSON array framing `[]` = 2 bytes; each item after first adds 1 comma byte.
  let usedBytes = 2;

  for (const block of inputBlocks) {
    const commaBytes = blocks.length > 0 ? 1 : 0;
    const blockBytes = Buffer.byteLength(JSON.stringify(block), "utf8");
    if (usedBytes + commaBytes + blockBytes <= maxBytes) {
      blocks.push(block);
      usedBytes += commaBytes + blockBytes;
      continue;
    }

    const remainingBytes = maxBytes - usedBytes - commaBytes;
    if (remainingBytes > 64) {
      if (block.kind === "change") {
        const fitted = fitFieldToUtf8ByteBudget(
          block,
          "patch",
          "\n... [truncated to 256 KB evidence cap]",
          remainingBytes,
          (patch) => ({ ...block, patch, truncated: true }),
        );
        if (fitted) {
          blocks.push(fitted);
          usedBytes += commaBytes + Buffer.byteLength(JSON.stringify(fitted), "utf8");
        }
      } else if (block.kind === "excerpt") {
        const fitted = fitFieldToUtf8ByteBudget(
          block,
          "markdown",
          "\n... [truncated]",
          remainingBytes,
          (markdown) => ({ ...block, markdown }),
        );
        if (fitted) {
          blocks.push(fitted);
          usedBytes += commaBytes + Buffer.byteLength(JSON.stringify(fitted), "utf8");
        }
      } else if (block.kind === "note") {
        const fitted = fitFieldToUtf8ByteBudget(
          block,
          "body",
          "\n... [truncated]",
          remainingBytes,
          (body) => ({ ...block, body }),
        );
        if (fitted) {
          blocks.push(fitted);
          usedBytes += commaBytes + Buffer.byteLength(JSON.stringify(fitted), "utf8");
        }
      } else if (block.kind === "command") {
        let candidate: EvidenceBlock | null = null;
        if (typeof block.output === "string" && block.output.length > 0) {
          candidate = fitFieldToUtf8ByteBudget(
            block,
            "output",
            "\n... [truncated]",
            remainingBytes,
            (output) => ({ ...block, output }),
          );
        }
        if (!candidate && typeof block.note === "string" && block.note.length > 0) {
          candidate = fitFieldToUtf8ByteBudget(
            block,
            "note",
            "\n... [truncated]",
            remainingBytes,
            (note) => ({ ...block, note }),
          );
        }
        if (!candidate) {
          candidate = fitFieldToUtf8ByteBudget(
            block,
            "command",
            " ... [truncated]",
            remainingBytes,
            (command) => ({ ...block, command }),
          );
        }
        if (candidate) {
          blocks.push(candidate);
          usedBytes += commaBytes + Buffer.byteLength(JSON.stringify(candidate), "utf8");
        }
      }
    }
    break;
  }

  return blocks;
}

/**
 * Resolves EvidenceReferences into concrete EvidenceBlocks.
 * - Fetches diffs, PR checks, and thread excerpts directly from T3Gateway (never trusts LLM prose for raw evidence).
 * - Tags model-written blocks (`command`, `compare`, `plan`, `note`) with `provenance.source = "orchestrator"`.
 * - Enforces the 256 KB total UTF-8 serialized byte cap per Action.
 */
export class EvidenceResolver {
  private readonly gateway: T3Gateway;

  constructor(gateway: T3Gateway) {
    this.gateway = gateway;
  }

  async resolve(
    refs: ReadonlyArray<EvidenceReference>,
    assertCurrent?: (index: number, runId?: RunId) => void,
  ): Promise<ReadonlyArray<EvidenceBlock>> {
    const resolved: Array<EvidenceBlock> = [];
    for (const [index, ref] of refs.entries()) {
      assertCurrent?.(index);
      const block = await this.resolveOne(ref);
      if (block?.provenance?.runId) assertCurrent?.(index, block.provenance.runId);
      if (block) resolved.push(block);
    }
    return enforceEvidenceByteCap(resolved, MAX_ACTION_EVIDENCE_BYTES);
  }

  private async resolveOne(ref: EvidenceReference): Promise<EvidenceBlock | null> {
    const now = nowIso();
    switch (ref.kind) {
      case "thread_diff": {
        const diff = await this.gateway.readThreadDiff(ref.environmentId, ref.threadId, ref.runId);
        return {
          kind: "change",
          repository: diff.repository,
          fromBranch: diff.fromBranch,
          toBranch: diff.toBranch,
          additions: diff.additions,
          deletions: diff.deletions,
          files: [...diff.files],
          patch: diff.patch,
          truncated: diff.truncated,
          provenance: {
            source: "t3_diff",
            environmentId: ref.environmentId,
            threadId: ref.threadId,
            ...(ref.runId === undefined ? {} : { runId: ref.runId }),
            readAt: now,
          },
        };
      }

      case "pull_request_checks": {
        const pr = await readPullRequestEvidence(
          this.gateway,
          ref.environmentId,
          ref.projectId,
          ref.pullRequestNumber,
        );
        if (!pr)
          throw new EchoRpcError({
            code: "not_found",
            reason: `Pull request #${ref.pullRequestNumber} was not found.`,
          });
        return {
          kind: "checks",
          title: `PR #${pr.number} · ${pr.title}`,
          rows: pr.checks.map((c) => ({
            status: c.status,
            name: c.name,
            detail: c.detail,
            ...(c.url === undefined ? {} : { url: c.url }),
            source: pr.repository,
          })),
          provenance: {
            source: "t3_ci",
            environmentId: ref.environmentId,
            readAt: now,
          },
        };
      }

      case "thread_excerpt": {
        const digest = await this.gateway.readThreadDigest(
          ref.environmentId,
          ref.threadId,
          Math.max(1, Math.min(16_000, ref.maxChars ?? 6_000)),
          ref.runId,
        );
        if (
          digest.environmentId !== ref.environmentId ||
          digest.threadId !== ref.threadId ||
          (ref.runId && digest.runId !== ref.runId)
        ) {
          throw new Error("The worker returned evidence for another conversation.");
        }
        return {
          kind: "excerpt",
          title: digest.title,
          markdown: digest.latestReply,
          provenance: {
            source: "t3_thread",
            environmentId: ref.environmentId,
            threadId: ref.threadId,
            ...(digest.runId ? { runId: digest.runId } : {}),
            readAt: now,
          },
        };
      }

      case "command":
        // Model-supplied command evidence references carry provenance.source = "orchestrator"
        return {
          kind: "command",
          where: ref.where,
          command: ref.command,
          ...(ref.note === undefined ? {} : { note: ref.note }),
          provenance: {
            source: "orchestrator",
            readAt: now,
          },
        };

      // Model-written blocks ALWAYS carry provenance.source = "orchestrator"
      case "compare":
        return {
          kind: "compare",
          title: ref.title,
          columns: [...ref.columns],
          rows: ref.rows.map((r) => [...r]),
          ...(ref.note === undefined ? {} : { note: ref.note }),
          provenance: { source: "orchestrator", readAt: now },
        };

      case "plan":
        return {
          kind: "plan",
          title: ref.title,
          threads: [...ref.threads],
          provenance: { source: "orchestrator", readAt: now },
        };

      case "note":
        return {
          kind: "note",
          tone: ref.tone,
          title: ref.title,
          body: ref.body,
          provenance: { source: "orchestrator", readAt: now },
        };
    }
  }
}
