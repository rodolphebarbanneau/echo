import {
  ECHO_RPC_METHODS,
  type WidgetCapabilities,
  type WidgetRecord,
  type WidgetSlug,
} from "@echo/contracts";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ChevronDownIcon,
  DownloadIcon,
  FileArchiveIcon,
  GitBranchIcon,
  ShieldCheckIcon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { useEcho } from "../EchoProvider";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  Input,
  Spinner,
  Toggle,
  ToggleGroup,
  cn,
  toastManager,
} from "../t3";

interface ImportPreviewState {
  readonly slug: string;
  readonly manifestJson: string;
  readonly fileNames: ReadonlyArray<string>;
  readonly warnings: ReadonlyArray<string>;
}

interface ParsedCapabilityChip {
  readonly key: string;
  readonly label: string;
  readonly variant: "secondary" | "warning" | "error";
}

function parseManifestInfo(manifestJson: string): {
  readonly title: string | null;
  readonly description: string | null;
  readonly chips: ReadonlyArray<ParsedCapabilityChip>;
} {
  try {
    const parsed = JSON.parse(manifestJson) as {
      readonly title?: unknown;
      readonly description?: unknown;
      readonly capabilities?: WidgetCapabilities;
    };
    const caps = parsed.capabilities ?? {};
    const chips: Array<ParsedCapabilityChip> = [];
    if (caps.t3Read) {
      chips.push({ key: "t3Read", label: "t3Read", variant: "secondary" });
    }
    if (caps.echoRead) {
      chips.push({ key: "echoRead", label: "echoRead", variant: "secondary" });
    }
    for (const url of caps.http ?? []) {
      let host = url;
      try {
        host = new URL(url).host;
      } catch {
        // Keep raw string
      }
      chips.push({ key: `http:${url}`, label: `http: ${host}`, variant: "warning" });
    }
    for (const mcp of caps.mcp ?? []) {
      chips.push({
        key: `mcp:${mcp.server}:${mcp.tool}`,
        label: `mcp: ${mcp.server}.${mcp.tool}`,
        variant: "warning",
      });
    }
    for (const exec of caps.exec ?? []) {
      chips.push({
        key: `exec:${exec.command}`,
        label: `exec: ${exec.command}`,
        variant: "error",
      });
    }
    return {
      title: typeof parsed.title === "string" ? parsed.title : null,
      description: typeof parsed.description === "string" ? parsed.description : null,
      chips,
    };
  } catch {
    return { title: null, description: null, chips: [] };
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 2-step import dialog for `.echo-widget.zip` bundles or `https://` Git URLs (Spec 8.4).
 * Always inspects capabilities & warnings before committing to `<echo-home>/widgets/`.
 */
export function WidgetImportDialog({
  open,
  onOpenChange,
  onImported,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onImported?: ((widget: WidgetRecord) => void) | undefined;
}) {
  const { rpc, mutate } = useEcho();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [sourceMode, setSourceMode] = useState<"zip" | "git">("zip");
  const [gitUrl, setGitUrl] = useState("");
  const [zipBase64, setZipBase64] = useState<string | null>(null);
  const [zipFileName, setZipFileName] = useState<string | null>(null);
  const [zipFileSize, setZipFileSize] = useState<number | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const [preview, setPreview] = useState<ImportPreviewState | null>(null);
  const [slugOverride, setSlugOverride] = useState("");
  const [manifestOpen, setManifestOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const resetAll = () => {
    setPreview(null);
    setSlugOverride("");
    setManifestOpen(false);
    setGitUrl("");
    setZipBase64(null);
    setZipFileName(null);
    setZipFileSize(null);
    setDragActive(false);
  };

  const handleFileChange = async (file: File | null) => {
    if (!file) return;
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]!);
    }
    setZipBase64(btoa(binary));
    setZipFileName(file.name);
    setZipFileSize(file.size);
    setPreview(null);
  };

  const canInspect =
    !busy &&
    (sourceMode === "zip" ? Boolean(zipBase64) : gitUrl.trim().startsWith("https://"));

  const handleInspect = async () => {
    if (!canInspect) return;
    setBusy(true);
    try {
      const res = await rpc<ImportPreviewState>(ECHO_RPC_METHODS.widgetsPreviewImport, {
        ...(sourceMode === "zip" && zipBase64
          ? { zipBase64 }
          : { gitUrl: gitUrl.trim() }),
      });
      setPreview(res);
      setSlugOverride(res.slug);
      setManifestOpen(false);
    } catch (err) {
      toastManager.add({
        title: "Could not inspect widget bundle",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const normalizedOverride = slugOverride.trim().toLowerCase();
  const slugValid =
    normalizedOverride === "" || /^[a-z0-9][a-z0-9-]{0,62}$/.test(normalizedOverride);

  const handleCommit = async () => {
    if (!preview || busy || !slugValid) return;
    setBusy(true);
    try {
      const widget = await mutate<WidgetRecord>(ECHO_RPC_METHODS.widgetsCommitImport, {
        ...(sourceMode === "zip" && zipBase64
          ? { zipBase64 }
          : { gitUrl: gitUrl.trim() }),
        ...(normalizedOverride && normalizedOverride !== preview.slug
          ? { slugOverride: normalizedOverride as WidgetSlug }
          : {}),
      });
      toastManager.add({
        title: `Imported "${widget.manifest?.title ?? widget.slug}"`,
        description:
          widget.status === "needs_approval"
            ? "Review and approve its declared capabilities before running."
            : "Ready to add to any board.",
        type: "success",
      });
      resetAll();
      onOpenChange(false);
      onImported?.(widget);
    } catch (err) {
      toastManager.add({
        title: "Widget import failed",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const parsedManifest = preview ? parseManifestInfo(preview.manifestJson) : null;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) resetAll();
        onOpenChange(nextOpen);
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Import custom widget</DialogTitle>
          <DialogDescription>
            {preview
              ? "Review the manifest and declared capabilities before saving this widget."
              : "Import a .echo-widget.zip bundle or an https:// Git repository. Capabilities are never auto-approved."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 px-6 pb-5">
          {!preview ? (
            <>
              {/* Step 1: Source mode selector */}
              <ToggleGroup
                variant="segmented"
                value={[sourceMode]}
                onValueChange={(vals) => {
                  const next = vals[0] as "zip" | "git" | undefined;
                  if (next) setSourceMode(next);
                }}
                className="w-full"
              >
                <Toggle value="zip" className="flex-1 text-xs">
                  <FileArchiveIcon className="size-3.5" />
                  <span>.echo-widget.zip</span>
                </Toggle>
                <Toggle value="git" className="flex-1 text-xs">
                  <GitBranchIcon className="size-3.5" />
                  <span>Git URL</span>
                </Toggle>
              </ToggleGroup>

              {sourceMode === "zip" ? (
                <div className="space-y-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".zip,.echo-widget.zip"
                    className="sr-only"
                    onChange={(e) => {
                      void handleFileChange(e.target.files?.[0] ?? null);
                      e.target.value = "";
                    }}
                  />

                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => fileInputRef.current?.click()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        fileInputRef.current?.click();
                      }
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragActive(true);
                    }}
                    onDragLeave={(e) => {
                      e.preventDefault();
                      setDragActive(false);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragActive(false);
                      const file = e.dataTransfer.files?.[0] ?? null;
                      void handleFileChange(file);
                    }}
                    className={cn(
                      "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-5 py-8 text-center transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      dragActive
                        ? "border-primary bg-primary/6"
                        : "border-input bg-muted/20 hover:border-foreground/30 hover:bg-muted/35",
                    )}
                  >
                    <UploadIcon className="size-5 text-muted-foreground" />
                    <div className="space-y-0.5">
                      <p className="text-xs font-medium text-foreground">
                        Drop a <span className="font-mono">.echo-widget.zip</span> archive here
                      </p>
                      <p className="text-xs text-muted-foreground">or click to choose a file</p>
                    </div>
                  </div>

                  {zipFileName ? (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs">
                      <div className="flex min-w-0 items-center gap-2">
                        <FileArchiveIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate font-medium text-foreground">{zipFileName}</span>
                        {zipFileSize !== null ? (
                          <span className="shrink-0 text-muted-foreground tabular-nums">
                            {formatBytes(zipFileSize)}
                          </span>
                        ) : null}
                      </div>
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label="Clear selected file"
                        onClick={() => {
                          setZipBase64(null);
                          setZipFileName(null);
                          setZipFileSize(null);
                        }}
                      >
                        <XIcon className="size-3.5" />
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label
                    htmlFor="echo-widget-import-git-url"
                    className="text-xs font-medium text-muted-foreground"
                  >
                    Repository URL
                  </label>
                  <Input
                    id="echo-widget-import-git-url"
                    autoFocus
                    placeholder="https://github.com/owner/echo-widget-example.git"
                    value={gitUrl}
                    onChange={(e) => setGitUrl(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && canInspect) void handleInspect();
                    }}
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Only <code className="font-mono">https://</code> Git URLs are supported.
                  </p>
                </div>
              )}
            </>
          ) : (
            /* Step 2: Inspect & confirm preview */
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3 rounded-xl border border-border bg-muted/25 p-3.5">
                <div className="min-w-0 space-y-0.5">
                  <p className="truncate text-sm font-medium text-foreground">
                    {parsedManifest?.title ?? preview.slug}
                  </p>
                  {parsedManifest?.description ? (
                    <p className="text-xs text-muted-foreground">{parsedManifest.description}</p>
                  ) : null}
                  <p className="font-mono text-[11px] text-muted-foreground">{preview.slug}</p>
                </div>
                <Badge variant="outline" size="sm">
                  {preview.fileNames.length} {preview.fileNames.length === 1 ? "file" : "files"}
                </Badge>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="echo-widget-slug-override"
                  className="text-xs font-medium text-muted-foreground"
                >
                  Widget slug (optional override)
                </label>
                <Input
                  id="echo-widget-slug-override"
                  size="compact"
                  font="mono"
                  placeholder={preview.slug}
                  value={slugOverride}
                  aria-invalid={!slugValid || undefined}
                  onChange={(e) => setSlugOverride(e.target.value)}
                />
                {!slugValid ? (
                  <p className="text-[11px] text-destructive-foreground">
                    Use lowercase letters, numbers, and hyphens only (e.g.{" "}
                    <code className="font-mono">team-metrics</code>).
                  </p>
                ) : null}
              </div>

              {/* Parsed capability trust badges */}
              <div className="space-y-2">
                <span className="text-xs font-medium text-muted-foreground">
                  Declared capabilities
                </span>
                {parsedManifest && parsedManifest.chips.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {parsedManifest.chips.map((chip) => (
                      <Badge key={chip.key} variant={chip.variant} size="sm">
                        {chip.label}
                      </Badge>
                    ))}
                  </div>
                ) : (
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <ShieldCheckIcon className="size-3.5 text-success" />
                    <span>No privileged network, MCP, or exec capabilities declared.</span>
                  </p>
                )}
              </div>

              {/* Warnings */}
              {preview.warnings.length > 0 ? (
                <Alert variant="warning" size="compact">
                  <AlertTriangleIcon className="size-3.5" />
                  <AlertTitle>Capabilities require approval</AlertTitle>
                  <AlertDescription>
                    <ul className="list-disc space-y-0.5 pl-4">
                      {preview.warnings.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </AlertDescription>
                </Alert>
              ) : null}

              {/* Collapsible raw widget.json */}
              <Collapsible open={manifestOpen} onOpenChange={setManifestOpen}>
                <CollapsibleTrigger className="flex w-full items-center justify-between rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground">
                  <span>Raw widget.json &amp; bundle files ({preview.fileNames.length})</span>
                  <ChevronDownIcon
                    className={cn(
                      "size-3.5 transition-transform duration-150",
                      manifestOpen && "rotate-180",
                    )}
                  />
                </CollapsibleTrigger>
                <CollapsiblePanel>
                  <div className="mt-2 space-y-2">
                    <div className="flex flex-wrap gap-1">
                      {preview.fileNames.map((name) => (
                        <span
                          key={name}
                          className="rounded border border-border bg-muted/30 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
                        >
                          {name}
                        </span>
                      ))}
                    </div>
                    <pre className="max-h-48 overflow-auto rounded-lg border border-border bg-code p-3 font-mono text-[11px] leading-relaxed text-foreground">
                      {preview.manifestJson}
                    </pre>
                  </div>
                </CollapsiblePanel>
              </Collapsible>
            </div>
          )}
        </div>

        <DialogFooter>
          {preview ? (
            <>
              <Button
                variant="ghost"
                disabled={busy}
                className="sm:mr-auto"
                onClick={() => setPreview(null)}
              >
                <ArrowLeftIcon className="size-3.5" />
                <span>Back</span>
              </Button>
              <DialogClose render={<Button variant="outline">Cancel</Button>} />
              <Button disabled={busy || !slugValid} onClick={() => void handleCommit()}>
                {busy ? <Spinner size="xs" /> : <DownloadIcon className="size-3.5" />}
                <span>{busy ? "Importing..." : "Import widget"}</span>
              </Button>
            </>
          ) : (
            <>
              <DialogClose render={<Button variant="outline">Cancel</Button>} />
              <Button disabled={!canInspect} onClick={() => void handleInspect()}>
                {busy ? <Spinner size="xs" /> : <UploadIcon className="size-3.5" />}
                <span>{busy ? "Inspecting..." : "Inspect bundle"}</span>
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
