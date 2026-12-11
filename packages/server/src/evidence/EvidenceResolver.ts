import {
  MAX_ACTION_EVIDENCE_BYTES,
  type EvidenceBlock,
  type EvidenceReference,
} from "@echo/contracts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import { nowIso } from "../persistence/EchoStore.ts";

function fitFieldToUtf8ByteBudget<T extends EvidenceBlock>(
  block: T,
  field: "patch" | "markdown" | "body" | "note" | "output" | "command",
  suffix: string,
  maxBytes: number,
  mutate: (text: string) => T,
): T | null {
  const source = (block as unknown as Record<string, string>)[field] ?? "";
  const emptyCandidate = mutate(suffix);
  if (Buffer.byteLength(JSON.stringify(emptyCandidate), "utf8") > maxBytes) {
    return null;
  }
  let low = 0;
  let high = source.length;
  let best = emptyCandidate;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    // Avoid splitting a UTF-16 surrogate pair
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
 * Resolves EvidenceReferences into concrete EvidenceBlocks (Spec 5.3, I11).
 * - Fetches diffs, PR checks, and thread excerpts directly from T3Gateway (never trusts LLM prose for raw evidence).
 * - Tags model-written blocks (`command`, `compare`, `plan`, `note`) with `provenance.source = "orchestrator"`.
 * - Enforces the 256 KB total UTF-8 serialized byte cap per Action.
 */
export class EvidenceResolver {
  private readonly gateway: T3Gateway;

  constructor(gateway: T3Gateway) {
    this.gateway = gateway;
  }

  async resolve(refs: ReadonlyArray<EvidenceReference>): Promise<ReadonlyArray<EvidenceBlock>> {
    const resolved: Array<EvidenceBlock> = [];
    for (const ref of refs) {
      const block = await this.resolveOne(ref);
      if (block) resolved.push(block);
    }
    return enforceEvidenceByteCap(resolved, MAX_ACTION_EVIDENCE_BYTES);
  }

  private async resolveOne(ref: EvidenceReference): Promise<EvidenceBlock | null> {
    const now = nowIso();
    switch (ref.kind) {
      case "thread_diff": {
        const diff = await this.gateway.readThreadDiff(
          ref.environmentId,
          ref.threadId,
          ref.runId,
        );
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
        const pr = await this.gateway.readPullRequest(
          ref.environmentId,
          ref.projectId,
          ref.pullRequestNumber,
        );
        if (!pr) return null;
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
          ref.maxChars ?? 6_000,
        );
        return {
          kind: "excerpt",
          title: digest.title,
          markdown: digest.latestReply,
          provenance: {
            source: "t3_thread",
            environmentId: ref.environmentId,
            threadId: ref.threadId,
            readAt: now,
          },
        };
      }

      case "command":
        // Model-supplied command evidence references carry provenance.source = "orchestrator" (Invariant I11)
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

      // Model-written blocks ALWAYS carry provenance.source = "orchestrator" (Invariant I11)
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
