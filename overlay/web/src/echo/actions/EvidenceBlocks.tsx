import type {
  ChangeEvidenceBlock,
  CheckEvidenceRow,
  ChecksEvidenceBlock,
  CommandEvidenceBlock,
  CompareEvidenceBlock,
  EvidenceBlock,
  EvidenceProvenance,
  ExcerptEvidenceBlock,
  NoteEvidenceBlock,
  PlanEvidenceBlock,
} from "@echo/contracts";
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  ExternalLinkIcon,
  FileCode2Icon,
  FileDiffIcon,
  FileTextIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  InfoIcon,
  LayersIcon,
  ListChecksIcon,
  SparklesIcon,
  TableIcon,
  TerminalIcon,
  XCircleIcon,
} from "lucide-react";
import { useState } from "react";
import { relativeTime } from "../components/EchoBrand";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  ChatMarkdown,
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
  CommandBlock,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
} from "../t3";

const SAFE_HTTP_URL = /^https?:\/\//i;

function isSafeHttpUrl(url: string | undefined): url is string {
  return typeof url === "string" && SAFE_HTTP_URL.test(url.trim());
}

function sourceHeaderMeta(block: EvidenceBlock): {
  readonly label: string;
  readonly sourceTag: string;
} {
  const source: EvidenceProvenance["source"] = block.provenance.source;
  if (source === "orchestrator") {
    return { label: "Echo's reading", sourceTag: "Model summary" };
  }
  switch (source) {
    case "t3_diff":
      return { label: "Git diff", sourceTag: "Verified source" };
    case "t3_command":
      return { label: "Command run", sourceTag: "Verified source" };
    case "t3_ci":
      return { label: "CI & checks", sourceTag: "Verified source" };
    case "t3_thread":
      return { label: "Thread excerpt", sourceTag: "Verified source" };
  }
}

function SourceHeaderIcon({ block }: { readonly block: EvidenceBlock }) {
  if (block.provenance.source === "orchestrator") {
    return <SparklesIcon className="size-3.5 shrink-0 text-primary" />;
  }
  switch (block.kind) {
    case "change":
      return <FileDiffIcon className="size-3.5 shrink-0 text-muted-foreground" />;
    case "command":
      return <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" />;
    case "checks":
      return <ListChecksIcon className="size-3.5 shrink-0 text-muted-foreground" />;
    case "excerpt":
      return <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />;
    case "compare":
      return <TableIcon className="size-3.5 shrink-0 text-muted-foreground" />;
    case "plan":
      return <LayersIcon className="size-3.5 shrink-0 text-muted-foreground" />;
    case "note":
      return <InfoIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  }
}

type DiffLineKind = "meta" | "hunk" | "add" | "del" | "context";

interface ParsedDiffLine {
  readonly kind: DiffLineKind;
  readonly text: string;
}

function parseUnifiedDiff(patch: string): ReadonlyArray<ParsedDiffLine> {
  return patch.split(/\r?\n/).map((line) => {
    if (line.startsWith("@@")) {
      return { kind: "hunk", text: line };
    }
    if (
      line.startsWith("diff --git ") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("new file mode ") ||
      line.startsWith("deleted file mode ") ||
      line.startsWith("rename ")
    ) {
      return { kind: "meta", text: line };
    }
    if (line.startsWith("+")) {
      return { kind: "add", text: line };
    }
    if (line.startsWith("-")) {
      return { kind: "del", text: line };
    }
    return { kind: "context", text: line };
  });
}

function ChangeEvidenceBody({ block }: { readonly block: ChangeEvidenceBlock }) {
  const [filesOpen, setFilesOpen] = useState(block.files.length <= 10);
  const diffLines = block.patch ? parseUnifiedDiff(block.patch) : [];

  return (
    <div>
      {/* Repository, branch arrow, PR link, and diff stats */}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-border/70 bg-code/70 px-3.5 py-2 text-xs">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <code className="truncate font-mono font-medium text-foreground">{block.repository}</code>
        </span>

        <span className="inline-flex min-w-0 items-center gap-1 font-mono text-muted-foreground">
          <code className="truncate">{block.fromBranch}</code>
          <ArrowRightIcon className="size-3 shrink-0 opacity-70" />
          <code className="truncate">{block.toBranch}</code>
        </span>

        {isSafeHttpUrl(block.pullRequestUrl) ? (
          <a
            href={block.pullRequestUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-md border border-border/80 bg-background/70 px-1.5 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-accent"
          >
            <span>{block.pullRequestNumber ? `PR #${block.pullRequestNumber}` : "Pull request"}</span>
            <ExternalLinkIcon className="size-3 text-muted-foreground" />
          </a>
        ) : block.pullRequestNumber ? (
          <span className="font-mono text-[11px] text-muted-foreground">
            PR #{block.pullRequestNumber}
          </span>
        ) : null}

        <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 font-mono text-xs tabular-nums">
          <span className="font-medium text-emerald-500">+{block.additions}</span>
          <span className="font-medium text-red-400">{"\u2212"}{block.deletions}</span>
        </span>
      </div>

      {/* Collapsible changed files list */}
      {block.files.length > 0 ? (
        <Collapsible open={filesOpen} onOpenChange={setFilesOpen}>
          <CollapsibleTrigger className="flex w-full items-center gap-2 border-b border-border/60 bg-muted/15 px-3.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/30 hover:text-foreground">
            {filesOpen ? (
              <ChevronDownIcon className="size-3.5 shrink-0" />
            ) : (
              <ChevronRightIcon className="size-3.5 shrink-0" />
            )}
            <span className="font-medium tabular-nums">
              {block.files.length} changed {block.files.length === 1 ? "file" : "files"}
            </span>
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <ul className="max-h-56 divide-y divide-border/50 overflow-y-auto bg-background/40">
              {block.files.map((file) => (
                <li
                  key={file.path}
                  className="flex items-center gap-2 px-3.5 py-1.5 text-xs"
                >
                  <FileCode2Icon className="size-3.5 shrink-0 text-muted-foreground/80" />
                  <code className="min-w-0 flex-1 truncate font-mono text-foreground/90">
                    {file.path}
                  </code>
                  <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums">
                    <span className="text-emerald-500">+{file.additions}</span>
                    <span className="text-red-400">{"\u2212"}{file.deletions}</span>
                  </span>
                </li>
              ))}
            </ul>
          </CollapsiblePanel>
        </Collapsible>
      ) : null}

      {/* Syntax-colored unified diff viewer */}
      {diffLines.length > 0 ? (
        <div
          className={cn(
            "max-h-96 overflow-auto bg-code py-1.5 font-mono text-xs leading-[1.65]",
            block.files.length > 0 && "border-t border-border/70",
          )}
        >
          {diffLines.map((line, idx) => (
            <div
              key={idx}
              className={cn(
                "min-w-max px-3.5 whitespace-pre",
                line.kind === "hunk" && "my-0.5 bg-muted/60 py-0.5 text-muted-foreground",
                line.kind === "meta" && "bg-muted/30 font-medium text-muted-foreground",
                line.kind === "add" && "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
                line.kind === "del" && "bg-red-500/10 text-red-600 dark:text-red-400",
                line.kind === "context" && "text-foreground/80",
              )}
            >
              {line.text.length > 0 ? line.text : " "}
            </div>
          ))}
        </div>
      ) : null}

      {block.truncated ? (
        <div className="flex items-center gap-2 border-t border-border/70 bg-muted/20 px-3.5 py-2 text-xs text-muted-foreground">
          <InfoIcon className="size-3.5 shrink-0" />
          <span>Diff truncated at 256 KB. Open the thread in T3 Code to inspect the full diff.</span>
        </div>
      ) : null}
    </div>
  );
}

function CommandEvidenceBody({ block }: { readonly block: CommandEvidenceBlock }) {
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/15 px-3.5 py-2 text-xs">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <TerminalIcon className="size-3.5 shrink-0" />
          <span className="truncate font-medium text-foreground/90">{block.where}</span>
        </span>
        {block.exitCode !== undefined ? (
          <Badge
            variant={block.exitCode === 0 ? "success" : "error"}
            size="sm"
            className="font-mono tabular-nums"
          >
            exit {block.exitCode}
          </Badge>
        ) : null}
      </div>

      <div className="space-y-2.5 p-3.5">
        <CommandBlock command={block.command} />

        {block.output ? (
          <pre className="max-h-60 overflow-auto rounded-lg border border-border/70 bg-code px-3 py-2.5 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-foreground/85">
            {block.output}
          </pre>
        ) : null}

        {block.commits && block.commits.length > 0 ? (
          <ul className="divide-y divide-border/60 rounded-lg border border-border/70 bg-background/60">
            {block.commits.map((commit, idx) => (
              <li
                key={`${commit.sha}-${idx}`}
                className="flex items-center gap-2.5 px-3 py-2 text-xs"
              >
                <GitCommitHorizontalIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <code className="shrink-0 font-mono font-medium text-amber-600 dark:text-amber-400">
                  {commit.sha.slice(0, 7)}
                </code>
                <span className="min-w-0 flex-1 truncate text-foreground/90">
                  {commit.message}
                </span>
              </li>
            ))}
          </ul>
        ) : null}

        {block.note ? (
          <p className="text-xs leading-relaxed text-muted-foreground">{block.note}</p>
        ) : null}
      </div>
    </div>
  );
}

function checkStatusMeta(status: CheckEvidenceRow["status"]): {
  readonly label: string;
  readonly badgeVariant: "success" | "warning" | "error" | "secondary";
} {
  switch (status) {
    case "ok":
      return { label: "Passed", badgeVariant: "success" };
    case "warn":
      return { label: "Warning", badgeVariant: "warning" };
    case "fail":
      return { label: "Failed", badgeVariant: "error" };
    case "pending":
      return { label: "Pending", badgeVariant: "secondary" };
  }
}

function CheckStatusIcon({ status }: { readonly status: CheckEvidenceRow["status"] }) {
  switch (status) {
    case "ok":
      return <CheckCircle2Icon className="size-3.5 shrink-0 text-success" />;
    case "warn":
      return <AlertTriangleIcon className="size-3.5 shrink-0 text-warning" />;
    case "fail":
      return <XCircleIcon className="size-3.5 shrink-0 text-error" />;
    case "pending":
      return <ClockIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  }
}

function ChecksEvidenceBody({ block }: { readonly block: ChecksEvidenceBlock }) {
  const okCount = block.rows.filter((r) => r.status === "ok").length;
  const warnCount = block.rows.filter((r) => r.status === "warn").length;
  const failCount = block.rows.filter((r) => r.status === "fail").length;
  const pendingCount = block.rows.filter((r) => r.status === "pending").length;

  return (
    <div className="space-y-2.5 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-medium text-foreground">{block.title}</h4>
        <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
          {okCount > 0 ? (
            <span className="font-medium text-success-foreground">{okCount} passed</span>
          ) : null}
          {warnCount > 0 ? (
            <span className="font-medium text-warning-foreground">{warnCount} warn</span>
          ) : null}
          {failCount > 0 ? (
            <span className="font-medium text-error-foreground">{failCount} failed</span>
          ) : null}
          {pendingCount > 0 ? (
            <span className="text-muted-foreground">{pendingCount} pending</span>
          ) : null}
        </div>
      </div>

      <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-background/60">
        {block.rows.map((row, idx) => {
          const meta = checkStatusMeta(row.status);
          return (
            <div
              key={`${row.name}-${idx}`}
              className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs sm:flex-nowrap"
            >
              <CheckStatusIcon status={row.status} />
              <Badge variant={meta.badgeVariant} size="sm">
                {meta.label}
              </Badge>
              <span className="shrink-0 font-medium text-foreground">{row.name}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{row.detail}</span>
              {row.source ? (
                <span className="shrink-0 rounded border border-border/80 bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                  {row.source}
                </span>
              ) : null}
              {isSafeHttpUrl(row.url) ? (
                <a
                  href={row.url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Open ${row.name}`}
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <ExternalLinkIcon className="size-3.5" />
                </a>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ExcerptEvidenceBody({ block }: { readonly block: ExcerptEvidenceBlock }) {
  return (
    <div className="space-y-2 p-3.5">
      <h4 className="text-xs font-medium text-muted-foreground">{block.title}</h4>
      <div className="max-h-80 overflow-y-auto rounded-r-lg border-l-2 border-primary/45 bg-muted/25 px-3.5 py-2.5 text-sm">
        <ChatMarkdown text={block.markdown} cwd={undefined} />
      </div>
    </div>
  );
}

function CompareEvidenceBody({ block }: { readonly block: CompareEvidenceBlock }) {
  return (
    <div className="space-y-2.5 p-3.5">
      <h4 className="text-sm font-medium text-foreground">{block.title}</h4>
      <div className="overflow-hidden rounded-lg border border-border bg-background/60">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {block.columns.map((col, idx) => (
                <TableHead key={`${col}-${idx}`} className="h-8 px-3 text-xs text-muted-foreground">
                  {col}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {block.rows.map((row, rIdx) => (
              <TableRow key={rIdx}>
                {row.map((cell, cIdx) => (
                  <TableCell
                    key={cIdx}
                    className={cn(
                      "px-3 py-2 whitespace-normal",
                      cIdx === 0 ? "font-medium text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {cell}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {block.note ? (
        <div className="flex items-start gap-2 rounded-lg border border-warning/25 bg-warning-surface/60 px-3 py-2 text-xs text-warning-foreground">
          <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0 text-warning" />
          <span className="leading-relaxed">{block.note}</span>
        </div>
      ) : null}
    </div>
  );
}

function PlanEvidenceBody({ block }: { readonly block: PlanEvidenceBlock }) {
  return (
    <div className="space-y-2.5 p-3.5">
      <h4 className="text-sm font-medium text-foreground">{block.title}</h4>
      <div className="overflow-hidden rounded-lg border border-border bg-background/60">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-8 px-3 text-xs text-muted-foreground">Thread</TableHead>
              <TableHead className="h-8 px-3 text-xs text-muted-foreground">Touches</TableHead>
              <TableHead className="h-8 px-3 text-xs text-muted-foreground">Model</TableHead>
              <TableHead className="h-8 px-3 text-xs text-muted-foreground">Machine</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {block.threads.map((thread, idx) => (
              <TableRow key={`${thread.title}-${idx}`}>
                <TableCell className="px-3 py-2 font-medium whitespace-normal text-foreground">
                  {thread.title}
                </TableCell>
                <TableCell className="px-3 py-2 font-mono text-xs whitespace-normal text-muted-foreground">
                  {thread.touches}
                </TableCell>
                <TableCell className="px-3 py-2 text-muted-foreground">
                  {thread.model ?? "Default"}
                </TableCell>
                <TableCell className="px-3 py-2 text-muted-foreground">
                  {thread.environmentName ?? "Auto"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function NoteEvidenceBody({ block }: { readonly block: NoteEvidenceBlock }) {
  const variant =
    block.tone === "error" ? "error" : block.tone === "warn" ? "warning" : "info";
  return (
    <div className="p-3.5">
      <Alert variant={variant} controlAlignment="first-line">
        {block.tone === "error" ? (
          <XCircleIcon className="size-4" />
        ) : block.tone === "warn" ? (
          <AlertTriangleIcon className="size-4" />
        ) : (
          <InfoIcon className="size-4" />
        )}
        <AlertTitle>{block.title}</AlertTitle>
        <AlertDescription>{block.body}</AlertDescription>
      </Alert>
    </div>
  );
}

/**
 * Renders raw verified T3 evidence blocks alongside visually distinct "Echo's reading"
 * orchestrator summaries (Invariant I11).
 */
export function EvidenceBlocks({
  blocks,
}: {
  readonly blocks: ReadonlyArray<EvidenceBlock>;
}) {
  if (blocks.length === 0) return null;

  return (
    <div className="space-y-3">
      {blocks.map((block, index) => {
        const isOrchestrator = block.provenance.source === "orchestrator";
        const meta = sourceHeaderMeta(block);
        const readAge = relativeTime(block.provenance.readAt);

        return (
          <section
            key={`${block.kind}-${index}`}
            className={cn(
              "overflow-hidden rounded-xl border text-card-foreground",
              isOrchestrator
                ? "border-primary/25 bg-primary/[0.025]"
                : "border-border bg-card",
            )}
          >
            {/* Provenance header bar (Invariant I11) */}
            <header
              className={cn(
                "flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2",
                isOrchestrator
                  ? "border-primary/15 bg-primary/[0.05]"
                  : "border-border/70 bg-muted/30",
              )}
            >
              <div className="flex min-w-0 items-center gap-1.5 text-xs">
                <SourceHeaderIcon block={block} />
                <span
                  className={cn(
                    "font-medium",
                    isOrchestrator ? "text-foreground" : "text-foreground/90",
                  )}
                >
                  {meta.label}
                </span>
                {readAge ? (
                  <>
                    <span aria-hidden="true" className="text-muted-foreground/50">
                      ·
                    </span>
                    <span className="text-[11px] text-muted-foreground tabular-nums">
                      {readAge}
                    </span>
                  </>
                ) : null}
              </div>

              <Badge variant={isOrchestrator ? "secondary" : "outline"} size="sm">
                {meta.sourceTag}
              </Badge>
            </header>

            {block.kind === "change" ? (
              <ChangeEvidenceBody block={block} />
            ) : block.kind === "command" ? (
              <CommandEvidenceBody block={block} />
            ) : block.kind === "checks" ? (
              <ChecksEvidenceBody block={block} />
            ) : block.kind === "excerpt" ? (
              <ExcerptEvidenceBody block={block} />
            ) : block.kind === "compare" ? (
              <CompareEvidenceBody block={block} />
            ) : block.kind === "plan" ? (
              <PlanEvidenceBody block={block} />
            ) : (
              <NoteEvidenceBody block={block} />
            )}
          </section>
        );
      })}
    </div>
  );
}
