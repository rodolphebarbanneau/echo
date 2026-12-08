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
import type { CodeViewItem, FileDiffMetadata } from "@pierre/diffs/types";
import { parsePatchFiles } from "@pierre/diffs/utils/parsePatchFiles";
import { useNavigate } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CopyIcon,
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
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { relativeTime } from "../components/EchoBrand";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  ChatMarkdown,
  Kbd,
  StyledDiffCodeView,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
  toastManager,
} from "../t3";
import { truncateMarkdownSafely } from "./ActionView.logic";

const SAFE_HTTP_URL = /^https?:\/\//i;
const DEFAULT_VISIBLE_FILES = 6;
const DEFAULT_VISIBLE_DIFF_LINES = 24;
const DEFAULT_VISIBLE_OUTPUT_LINES = 14;
const DEFAULT_VISIBLE_EXCERPT_CHARS = 700;
const COMPACT_DIFF_VIEWER_MAX_PX = 360;
const EXPANDED_DIFF_VIEWER_MAX_PX = 680;

function isSafeHttpUrl(url: string | undefined): url is string {
  return typeof url === "string" && SAFE_HTTP_URL.test(url.trim());
}

function subscribeDocumentAppearance(onChange: () => void): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
    return () => {};
  }
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
  return () => observer.disconnect();
}

function getDocumentAppearance(): "dark" | "light" {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function getServerAppearance(): "dark" | "light" {
  return "dark";
}

function sourceHeaderMeta(block: EvidenceBlock): {
  readonly label: string;
  readonly sourceTag: string;
} {
  const source: EvidenceProvenance["source"] = block.provenance.source;
  if (source === "orchestrator") {
    return { label: "Echo's reading", sourceTag: "Echo's reading" };
  }
  switch (source) {
    case "t3_diff":
      return { label: "Git diff", sourceTag: "Verified" };
    case "t3_command":
      return { label: "Command run", sourceTag: "Verified" };
    case "t3_ci":
      return { label: "CI & checks", sourceTag: "Verified" };
    case "t3_thread":
      return { label: "Thread excerpt", sourceTag: "Verified" };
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
  readonly id: string;
  readonly kind: DiffLineKind;
  readonly text: string;
}

function parseUnifiedDiff(patch: string): ReadonlyArray<ParsedDiffLine> {
  return patch.split(/\r?\n/).map((line, i) => {
    const id = `diff-line-${i + 1}`;
    if (line.startsWith("@@")) {
      return { id, kind: "hunk", text: line };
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
      return { id, kind: "meta", text: line };
    }
    if (line.startsWith("+")) {
      return { id, kind: "add", text: line };
    }
    if (line.startsWith("-")) {
      return { id, kind: "del", text: line };
    }
    return { id, kind: "context", text: line };
  });
}

function parsePierrePatchFiles(patch: string): ReadonlyArray<FileDiffMetadata> {
  if (!patch.trim()) return [];
  try {
    const parsed = parsePatchFiles(patch);
    return parsed.flatMap((entry) => entry.files);
  } catch {
    return [];
  }
}

function estimatePierreDiffHeight(files: ReadonlyArray<FileDiffMetadata>): number {
  let totalPx = 8;
  for (const file of files) {
    totalPx += 32; // file header height
    totalPx += Math.max(file.hunks.length, 1) * 24;
    totalPx += file.unifiedLineCount * 20;
    totalPx += 12;
  }
  return totalPx;
}

function ChangeEvidenceCard({
  block,
  onOpenThread,
}: {
  readonly block: ChangeEvidenceBlock;
  readonly onOpenThread?: (() => void) | undefined;
}) {
  const navigate = useNavigate();
  const appearance = useSyncExternalStore(
    subscribeDocumentAppearance,
    getDocumentAppearance,
    getServerAppearance,
  );
  const [showAllFiles, setShowAllFiles] = useState(false);
  const [showFullDiff, setShowFullDiff] = useState(false);

  const isOrchestrator = block.provenance.source === "orchestrator";
  const meta = sourceHeaderMeta(block);
  const readAge = relativeTime(block.provenance.readAt);

  const pierreFiles = block.patch ? parsePierrePatchFiles(block.patch) : [];
  const hasPierreDiff = pierreFiles.length > 0;
  const pierreItems: ReadonlyArray<CodeViewItem<undefined>> = pierreFiles.map((fileDiff, index) => ({
    type: "diff",
    id: `${fileDiff.prevName ?? "none"}:${fileDiff.name}:${index}`,
    fileDiff,
    version: 1,
  }));
  const estimatedPierreHeight = hasPierreDiff ? estimatePierreDiffHeight(pierreFiles) : 0;
  const pierreExceedsCompact = estimatedPierreHeight > COMPACT_DIFF_VIEWER_MAX_PX;
  const pierreHeightPx = showFullDiff
    ? Math.min(Math.max(estimatedPierreHeight, 140), EXPANDED_DIFF_VIEWER_MAX_PX)
    : Math.min(Math.max(estimatedPierreHeight, 100), COMPACT_DIFF_VIEWER_MAX_PX);

  const fallbackDiffLines = !hasPierreDiff && block.patch ? parseUnifiedDiff(block.patch) : [];
  const visibleFallbackDiffLines = showFullDiff
    ? fallbackDiffLines
    : fallbackDiffLines.slice(0, DEFAULT_VISIBLE_DIFF_LINES);
  const hiddenFallbackDiffCount = fallbackDiffLines.length - visibleFallbackDiffLines.length;

  const visibleFiles = showAllFiles ? block.files : block.files.slice(0, DEFAULT_VISIBLE_FILES);
  const hiddenFilesCount = block.files.length - visibleFiles.length;

  const canOpenThread = Boolean(
    onOpenThread || (block.provenance.environmentId && block.provenance.threadId),
  );

  const handleOpenThread = () => {
    if (onOpenThread) {
      onOpenThread();
      return;
    }
    if (block.provenance.environmentId && block.provenance.threadId) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: {
          environmentId: block.provenance.environmentId,
          threadId: block.provenance.threadId,
        },
      });
    }
  };

  return (
    <section
      className={cn(
        "overflow-hidden rounded-xl border text-card-foreground",
        isOrchestrator ? "border-primary/25 bg-card" : "border-border bg-card",
      )}
    >
      {/* Unified single header bar: repo/branch/PR + stats + subtle provenance + Open thread */}
      <header className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-border bg-muted px-3.5 py-2 text-xs">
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
            className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-1.5 py-0.5 text-2xs font-medium text-foreground transition-colors hover:bg-accent"
          >
            <span>
              {block.pullRequestNumber ? `PR #${block.pullRequestNumber}` : "Pull request"}
            </span>
            <ExternalLinkIcon className="size-3 text-muted-foreground" />
          </a>
        ) : block.pullRequestNumber ? (
          <span className="font-mono text-2xs text-muted-foreground">
            PR #{block.pullRequestNumber}
          </span>
        ) : null}

        <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 font-mono text-xs tabular-nums">
            <span className="font-medium text-success-foreground">+{block.additions}</span>
            <span className="font-medium text-destructive-foreground">
              {"\u2212"}
              {block.deletions}
            </span>
          </span>

          <Badge
            variant={isOrchestrator ? "secondary" : "outline"}
            size="sm"
            className="tabular-nums"
          >
            {isOrchestrator ? <SparklesIcon className="size-3 text-primary" /> : null}
            <span>
              {meta.sourceTag}
              {readAge ? ` · ${readAge}` : ""}
            </span>
          </Badge>

          {canOpenThread ? (
            <Button
              variant="ghost-muted"
              size="xs"
              className="h-6 px-1.5"
              onClick={handleOpenThread}
            >
              <span>Open thread</span>
              <ExternalLinkIcon className="size-3" />
            </Button>
          ) : null}
        </div>
      </header>

      {/* Changed files list without nested vertical scroll trap */}
      {block.files.length > 0 ? (
        <div className="border-b border-border bg-card">
          <ul className="divide-y divide-border/60">
            {visibleFiles.map((file) => (
              <li key={file.path} className="flex items-center gap-2 px-3.5 py-1.5 text-xs">
                <FileCode2Icon className="size-3.5 shrink-0 text-muted-foreground/80" />
                <code className="min-w-0 flex-1 truncate font-mono text-foreground/90">
                  {file.path}
                </code>
                <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-2xs tabular-nums">
                  <span className="text-success-foreground">+{file.additions}</span>
                  <span className="text-destructive-foreground">
                    {"\u2212"}
                    {file.deletions}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          {block.files.length > DEFAULT_VISIBLE_FILES ? (
            <div className="border-t border-border bg-muted px-3.5 py-1.5">
              <button
                type="button"
                onClick={() => setShowAllFiles((v) => !v)}
                className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                {showAllFiles ? (
                  <>
                    <ChevronDownIcon className="size-3.5" />
                    <span>Show fewer files</span>
                  </>
                ) : (
                  <>
                    <ChevronRightIcon className="size-3.5" />
                    <span>
                      Show {hiddenFilesCount} more {hiddenFilesCount === 1 ? "file" : "files"} (
                      {block.files.length} total)
                    </span>
                  </>
                )}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Native T3 @pierre/diffs viewer when unified patch parses cleanly; raw fallback otherwise */}
      {hasPierreDiff ? (
        <div className="bg-code">
          <StyledDiffCodeView
            key={`${appearance}:${pierreFiles.length}`}
            className="w-full overflow-auto [--code-background:var(--code)]"
            style={{ height: `${pierreHeightPx}px` }}
            items={pierreItems}
            options={{
              diffStyle: "unified",
              overflow: "scroll",
              theme: appearance === "dark" ? "pierre-dark" : "pierre-light",
              themeType: appearance,
            }}
          />
          {pierreExceedsCompact ? (
            <div className="border-t border-border bg-muted px-3.5 py-1.5">
              <button
                type="button"
                onClick={() => setShowFullDiff((v) => !v)}
                className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                {showFullDiff ? (
                  <>
                    <ChevronDownIcon className="size-3.5" />
                    <span>Collapse diff height</span>
                  </>
                ) : (
                  <>
                    <ChevronRightIcon className="size-3.5" />
                    <span>Expand diff</span>
                  </>
                )}
              </button>
            </div>
          ) : null}
        </div>
      ) : fallbackDiffLines.length > 0 ? (
        <div className="bg-code">
          <div className="overflow-x-auto py-1.5 font-mono text-xs leading-[1.65]">
            {visibleFallbackDiffLines.map((line) => (
              <div
                key={line.id}
                className={cn(
                  "min-w-max px-3.5 whitespace-pre",
                  line.kind === "hunk" && "my-0.5 bg-muted py-0.5 text-muted-foreground",
                  line.kind === "meta" && "bg-muted font-medium text-muted-foreground",
                  line.kind === "add" && "bg-success/10 text-success-foreground",
                  line.kind === "del" && "bg-destructive/10 text-destructive-foreground",
                  line.kind === "context" && "text-foreground/80",
                )}
              >
                {line.text.length > 0 ? line.text : " "}
              </div>
            ))}
          </div>
          {fallbackDiffLines.length > DEFAULT_VISIBLE_DIFF_LINES ? (
            <div className="border-t border-border bg-muted px-3.5 py-1.5">
              <button
                type="button"
                onClick={() => setShowFullDiff((v) => !v)}
                className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                {showFullDiff ? (
                  <>
                    <ChevronDownIcon className="size-3.5" />
                    <span>Show fewer diff lines</span>
                  </>
                ) : (
                  <>
                    <ChevronRightIcon className="size-3.5" />
                    <span>
                      Show {hiddenFallbackDiffCount} more{" "}
                      {hiddenFallbackDiffCount === 1 ? "line" : "lines"}
                    </span>
                  </>
                )}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {block.truncated ? (
        <div className="flex items-center gap-2 border-t border-border bg-muted px-3.5 py-2 text-xs text-muted-foreground">
          <InfoIcon className="size-3.5 shrink-0" />
          <span>Diff truncated at 256 KB. Open the thread to inspect the full diff.</span>
        </div>
      ) : null}
    </section>
  );
}

function CommandEvidenceCard({ block }: { readonly block: CommandEvidenceBlock }) {
  const [showFullOutput, setShowFullOutput] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const isOrchestrator = block.provenance.source === "orchestrator";
  const meta = sourceHeaderMeta(block);
  const readAge = relativeTime(block.provenance.readAt);

  const outputLines = block.output ? block.output.split(/\r?\n/) : [];
  const hasLongOutput = outputLines.length > DEFAULT_VISIBLE_OUTPUT_LINES;
  const displayedOutput =
    block.output && hasLongOutput && !showFullOutput
      ? outputLines.slice(0, DEFAULT_VISIBLE_OUTPUT_LINES).join("\n")
      : block.output;

  const commitItems = (block.commits ?? []).map((commit, pos) => ({
    key: `${commit.sha}-${commit.message}-${pos}`,
    commit,
  }));

  const handleCopyCommand = async () => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      toastManager.add({
        title: "Clipboard unavailable",
        description: "Copy the command manually from the block.",
        type: "warning",
      });
      return;
    }
    try {
      await navigator.clipboard.writeText(block.command);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1500);
    } catch {
      toastManager.add({
        title: "Failed to copy command",
        type: "error",
      });
    }
  };

  return (
    <section
      className={cn(
        "overflow-hidden rounded-xl border text-card-foreground",
        isOrchestrator ? "border-primary/25 bg-card" : "border-border bg-card",
      )}
    >
      {/* Single unified chrome bar (no double stacked headers) */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted px-3.5 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-1.5">
          {isOrchestrator ? (
            <SparklesIcon className="size-3.5 shrink-0 text-primary" />
          ) : (
            <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate font-medium text-foreground">
            {block.where || "Command run"}
          </span>
          {readAge ? (
            <>
              <span aria-hidden="true" className="text-muted-foreground/50">
                ·
              </span>
              <span className="text-2xs text-muted-foreground tabular-nums">{readAge}</span>
            </>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {block.exitCode !== undefined ? (
            <Badge
              variant={block.exitCode === 0 ? "success" : "error"}
              size="sm"
              className="font-mono tabular-nums"
            >
              exit {block.exitCode}
            </Badge>
          ) : null}
          <Badge variant={isOrchestrator ? "secondary" : "outline"} size="sm">
            {meta.sourceTag}
          </Badge>
        </div>
      </header>

      <div className="space-y-2.5 p-3.5">
        {/* Full wrapped monospace command text (never truncated for approval safety) */}
        <div className="flex items-start justify-between gap-2.5 rounded-lg border border-border bg-code px-3 py-2.5">
          <code className="min-w-0 flex-1 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-foreground">
            <span className="mr-1.5 text-muted-foreground select-none">$</span>
            {block.command}
          </code>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Copy command"
            className="shrink-0"
            onClick={() => void handleCopyCommand()}
          >
            {copied ? (
              <CheckIcon className="size-3.5 text-success" />
            ) : (
              <CopyIcon className="size-3.5" />
            )}
          </Button>
        </div>

        {displayedOutput ? (
          <div className="overflow-hidden rounded-lg border border-border bg-code">
            <pre className="overflow-x-auto px-3 py-2.5 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-foreground/85">
              {displayedOutput}
            </pre>
            {hasLongOutput ? (
              <div className="border-t border-border bg-muted px-3 py-1.5">
                <button
                  type="button"
                  onClick={() => setShowFullOutput((v) => !v)}
                  className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                >
                  {showFullOutput ? (
                    <>
                      <ChevronDownIcon className="size-3.5" />
                      <span>Show less output</span>
                    </>
                  ) : (
                    <>
                      <ChevronRightIcon className="size-3.5" />
                      <span>
                        Show {outputLines.length - DEFAULT_VISIBLE_OUTPUT_LINES} more lines
                      </span>
                    </>
                  )}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {commitItems.length > 0 ? (
          <ul className="divide-y divide-border/60 rounded-lg border border-border bg-muted">
            {commitItems.map(({ key, commit }) => (
              <li key={key} className="flex items-center gap-2.5 px-3 py-2 text-xs">
                <GitCommitHorizontalIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <code className="shrink-0 font-mono font-medium text-warning-foreground">
                  {commit.sha.slice(0, 7)}
                </code>
                <span className="min-w-0 flex-1 truncate text-foreground/90">{commit.message}</span>
              </li>
            ))}
          </ul>
        ) : null}

        {block.note ? (
          <p className="text-xs leading-relaxed text-muted-foreground">{block.note}</p>
        ) : null}
      </div>
    </section>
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
      return <XCircleIcon className="size-3.5 shrink-0 text-destructive" />;
    case "pending":
      return <ClockIcon className="size-3.5 shrink-0 text-muted-foreground" />;
  }
}

function CheckEvidenceItemRow({ row }: { readonly row: CheckEvidenceRow }) {
  const meta = checkStatusMeta(row.status);
  const isFailureOrWarn = row.status === "fail" || row.status === "warn";
  const isLongDetail = row.detail.length > 120 || row.detail.includes("\n");
  const isCollapsible = Boolean(row.detail) && (isFailureOrWarn || isLongDetail);
  const [expanded, setExpanded] = useState(isFailureOrWarn);

  return (
    <div className="space-y-1 px-3 py-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
        <CheckStatusIcon status={row.status} />
        <Badge variant={meta.badgeVariant} size="sm">
          {meta.label}
        </Badge>
        <span className="font-medium text-foreground">{row.name}</span>
        {!isCollapsible ? (
          <span className="min-w-0 flex-1 break-words text-muted-foreground">{row.detail}</span>
        ) : (
          <span className="flex-1" />
        )}
        {row.source ? (
          <span className="shrink-0 rounded border border-border bg-card px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
            {row.source}
          </span>
        ) : null}
        {isCollapsible ? (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            className="shrink-0 cursor-pointer text-2xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            {expanded ? "Hide detail" : "Details"}
          </button>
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

      {isCollapsible && expanded && row.detail ? (
        <p
          className={cn(
            "pl-5.5 leading-relaxed break-words whitespace-pre-wrap",
            row.status === "fail"
              ? "text-destructive-foreground"
              : row.status === "warn"
                ? "text-warning-foreground"
                : "text-muted-foreground",
          )}
        >
          {row.detail}
        </p>
      ) : isCollapsible && !expanded && row.detail ? (
        <p
          className={cn(
            "line-clamp-1 pl-5.5",
            row.status === "fail"
              ? "text-destructive-foreground/85"
              : row.status === "warn"
                ? "text-warning-foreground/85"
                : "text-muted-foreground",
          )}
        >
          {row.detail}
        </p>
      ) : null}
    </div>
  );
}

function ChecksEvidenceBody({ block }: { readonly block: ChecksEvidenceBlock }) {
  const okCount = block.rows.filter((r) => r.status === "ok").length;
  const warnCount = block.rows.filter((r) => r.status === "warn").length;
  const failCount = block.rows.filter((r) => r.status === "fail").length;
  const pendingCount = block.rows.filter((r) => r.status === "pending").length;

  const rowItems = block.rows.map((row, pos) => ({
    key: `${row.name}-${row.status}-${pos}`,
    row,
  }));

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
            <span className="font-medium text-destructive-foreground">{failCount} failed</span>
          ) : null}
          {pendingCount > 0 ? (
            <span className="text-muted-foreground">{pendingCount} pending</span>
          ) : null}
        </div>
      </div>

      <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-muted">
        {rowItems.map(({ key, row }) => (
          <CheckEvidenceItemRow key={key} row={row} />
        ))}
      </div>
    </div>
  );
}

function ExcerptEvidenceBody({ block }: { readonly block: ExcerptEvidenceBlock }) {
  const [expanded, setExpanded] = useState(false);
  const truncatedResult = truncateMarkdownSafely(block.markdown, DEFAULT_VISIBLE_EXCERPT_CHARS);
  const shownMarkdown = expanded ? block.markdown : truncatedResult.text;

  return (
    <div className="space-y-2 p-3.5">
      <h4 className="text-xs font-medium text-muted-foreground">{block.title}</h4>
      <div className="rounded-r-lg border-l-2 border-l-input bg-muted px-3.5 py-2.5 text-sm">
        <ChatMarkdown text={shownMarkdown} cwd={undefined} />
        {truncatedResult.truncated ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="mt-2 inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            {expanded ? (
              <>
                <ChevronDownIcon className="size-3.5" />
                <span>Show less</span>
              </>
            ) : (
              <>
                <ChevronRightIcon className="size-3.5" />
                <span>Show full excerpt</span>
              </>
            )}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function CompareEvidenceBody({ block }: { readonly block: CompareEvidenceBlock }) {
  const columnItems = block.columns.map((col, pos) => ({
    key: `col-${col}-${pos}`,
    label: col,
  }));
  const rowItems = block.rows.map((row, rowPos) => ({
    key: `row-${row[0] ?? ""}-${rowPos}`,
    rowPos,
    cells: row.map((cell, colPos) => ({
      key: `cell-${rowPos}-${block.columns[colPos] ?? colPos}`,
      value: cell,
      isFirst: colPos === 0,
    })),
  }));

  return (
    <div className="space-y-2.5 p-3.5">
      <h4 className="text-sm font-medium text-foreground">{block.title}</h4>
      <div className="overflow-hidden rounded-lg border border-border bg-muted">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {columnItems.map((col) => (
                <TableHead key={col.key} className="h-8 px-3 text-xs text-muted-foreground">
                  {col.label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rowItems.map((row) => (
              <TableRow key={row.key}>
                {row.cells.map((cell) => (
                  <TableCell
                    key={cell.key}
                    className={cn(
                      "px-3 py-2 whitespace-normal",
                      cell.isFirst ? "font-medium text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {cell.isFirst && row.rowPos < 9 ? (
                      <span className="inline-flex items-baseline gap-2">
                        <Kbd variant="outline" className="shrink-0">
                          {row.rowPos + 1}
                        </Kbd>
                        <span>{cell.value}</span>
                      </span>
                    ) : (
                      cell.value
                    )}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {block.note ? (
        <div className="flex items-start gap-2 rounded-lg border border-warning/25 bg-warning-surface px-3 py-2 text-xs text-warning-foreground">
          <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0 text-warning" />
          <span className="leading-relaxed">{block.note}</span>
        </div>
      ) : null}
    </div>
  );
}

function PlanEvidenceBody({ block }: { readonly block: PlanEvidenceBlock }) {
  const threadItems = block.threads.map((thread, pos) => ({
    key: `${thread.title}-${thread.touches}-${pos}`,
    thread,
  }));

  return (
    <div className="space-y-2.5 p-3.5">
      <h4 className="text-sm font-medium text-foreground">{block.title}</h4>
      <div className="overflow-hidden rounded-lg border border-border bg-muted">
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
            {threadItems.map(({ key, thread }) => (
              <TableRow key={key}>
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

function NoteEvidenceAlert({ block }: { readonly block: NoteEvidenceBlock }) {
  const isOrchestrator = block.provenance.source === "orchestrator";
  const readAge = relativeTime(block.provenance.readAt);
  const variant =
    block.tone === "error" ? "error" : block.tone === "warn" ? "warning" : "info";

  return (
    <Alert variant={variant} controlAlignment="first-line">
      {block.tone === "error" ? (
        <XCircleIcon className="size-4" />
      ) : block.tone === "warn" ? (
        <AlertTriangleIcon className="size-4" />
      ) : (
        <InfoIcon className="size-4" />
      )}
      <AlertTitle className="flex flex-wrap items-center justify-between gap-2">
        <span>{block.title}</span>
        <span className="inline-flex items-center gap-1 text-2xs font-normal text-muted-foreground tabular-nums">
          {isOrchestrator ? <SparklesIcon className="size-3 text-primary" /> : null}
          <span>{isOrchestrator ? "Echo's reading" : "Verified"}</span>
          {readAge ? <span>· {readAge}</span> : null}
        </span>
      </AlertTitle>
      <AlertDescription>{block.body}</AlertDescription>
    </Alert>
  );
}

/**
 * Renders verified thread evidence blocks alongside visually distinct "Echo's reading"
 * orchestrator summaries.
 */
export function EvidenceBlocks({
  blocks,
  onOpenThread,
}: {
  readonly blocks: ReadonlyArray<EvidenceBlock>;
  readonly onOpenThread?: (() => void) | undefined;
}) {
  if (blocks.length === 0) return null;

  const blockEntries = blocks.map((block, pos) => ({
    key: `${block.kind}-${block.provenance.source}-${block.provenance.readAt}-${pos}`,
    block,
  }));

  return (
    <div className="space-y-3">
      {blockEntries.map(({ key, block }) => {
        if (block.kind === "change") {
          return <ChangeEvidenceCard key={key} block={block} onOpenThread={onOpenThread} />;
        }

        if (block.kind === "command") {
          return <CommandEvidenceCard key={key} block={block} />;
        }

        if (block.kind === "note") {
          return <NoteEvidenceAlert key={key} block={block} />;
        }

        const isOrchestrator = block.provenance.source === "orchestrator";
        const meta = sourceHeaderMeta(block);
        const readAge = relativeTime(block.provenance.readAt);

        return (
          <section
            key={key}
            className={cn(
              "overflow-hidden rounded-xl border text-card-foreground",
              isOrchestrator ? "border-primary/25 bg-card" : "border-border bg-card",
            )}
          >
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted px-3.5 py-2">
              <div className="flex min-w-0 items-center gap-1.5 text-xs">
                <SourceHeaderIcon block={block} />
                <span className="font-medium text-foreground">{meta.label}</span>
                {readAge ? (
                  <>
                    <span aria-hidden="true" className="text-muted-foreground/50">
                      ·
                    </span>
                    <span className="text-2xs text-muted-foreground tabular-nums">{readAge}</span>
                  </>
                ) : null}
              </div>

              {!isOrchestrator ? (
                <Badge variant="outline" size="sm">
                  {meta.sourceTag}
                </Badge>
              ) : null}
            </header>

            {block.kind === "checks" ? (
              <ChecksEvidenceBody block={block} />
            ) : block.kind === "excerpt" ? (
              <ExcerptEvidenceBody block={block} />
            ) : block.kind === "compare" ? (
              <CompareEvidenceBody block={block} />
            ) : (
              <PlanEvidenceBody block={block} />
            )}
          </section>
        );
      })}
    </div>
  );
}
