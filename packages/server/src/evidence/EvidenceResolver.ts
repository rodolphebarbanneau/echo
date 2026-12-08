import {
  MAX_ACTION_EVIDENCE_BYTES,
  type EvidenceBlock,
  type EvidenceReference,
} from "@echo/contracts";
import type { T3Gateway } from "../fleet/T3Gateway.ts";
import { nowIso } from "../persistence/EchoStore.ts";

/**
 * Resolves EvidenceReferences into concrete EvidenceBlocks (Spec 5.3, I11).
 * - Fetches diffs, PR checks, and thread excerpts directly from T3Gateway (never trusts LLM prose for raw evidence).
 * - Tags model-written blocks (`compare`, `plan`, `note`) with `provenance.source = "orchestrator"`.
 * - Enforces the 256 KB total serialized byte cap per Action.
 */
export class EvidenceResolver {
  private readonly gateway: T3Gateway;

  constructor(gateway: T3Gateway) {
    this.gateway = gateway;
  }

  async resolve(refs: ReadonlyArray<EvidenceReference>): Promise<ReadonlyArray<EvidenceBlock>> {
    const blocks: Array<EvidenceBlock> = [];
    let totalBytes = 0;

    for (const ref of refs) {
      const block = await this.resolveOne(ref);
      if (!block) continue;

      const serialized = Buffer.byteLength(JSON.stringify(block), "utf8");
      if (totalBytes + serialized <= MAX_ACTION_EVIDENCE_BYTES) {
        blocks.push(block);
        totalBytes += serialized;
        continue;
      }

      // If a change or excerpt block overflows the cap, trim its payload to fit cleanly.
      const remaining = MAX_ACTION_EVIDENCE_BYTES - totalBytes - 512;
      if (remaining > 512) {
        if (block.kind === "change") {
          blocks.push({
            ...block,
            patch: `${block.patch.slice(0, remaining)}\n... [truncated to 256 KB evidence cap]`,
            truncated: true,
          });
          totalBytes = MAX_ACTION_EVIDENCE_BYTES;
        } else if (block.kind === "excerpt") {
          blocks.push({
            ...block,
            markdown: `${block.markdown.slice(0, remaining)}\n... [truncated]`,
          });
          totalBytes = MAX_ACTION_EVIDENCE_BYTES;
        }
      }
      break;
    }

    return blocks;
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
        return {
          kind: "command",
          where: ref.where,
          command: ref.command,
          ...(ref.note === undefined ? {} : { note: ref.note }),
          provenance: {
            source: "t3_command",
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
