import {
  ECHO_RPC_METHODS,
  widgetDisplayTitle,
  WIDGET_IMPORT_BUNDLE_MAX_BYTES,
  type WidgetRecord,
  type WidgetSlug,
} from "@echo/contracts";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ChevronDownIcon,
  DownloadIcon,
  FileArchiveIcon,
  FileJsonIcon,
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
  Checkbox,
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Input,
  Label,
  Spinner,
  Toggle,
  ToggleGroup,
  cn,
  toastManager,
} from "../t3";
import { WidgetIcon } from "./WidgetAppearance";
import {
  isValidWidgetSlug,
  parseManifestPreview,
  type ParsedManifestPreview,
} from "./widgetCapabilities";

interface ImportPreviewResponse {
  readonly slug: string;
  readonly manifestJson: string;
  readonly fileNames: ReadonlyArray<string>;
  readonly warnings: ReadonlyArray<string>;
  /** Identifies the inspected files. The import is rejected if the source no longer matches. */
  readonly contentDigest: string;
}

interface SelectedBundleFile {
  readonly kind: "zip" | "json";
  readonly name: string;
  readonly size: number;
  readonly payload: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function validateGitUrl(raw: string): { readonly valid: boolean; readonly error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, error: null };
  }
  if (trimmed.startsWith("git@")) {
    return {
      valid: false,
      error: "SSH Git URLs are not supported. Use an https:// repository URL instead.",
    };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return {
        valid: false,
        error: `Only https:// repository URLs are supported (received ${parsed.protocol}).`,
      };
    }
    if (!parsed.hostname) {
      return { valid: false, error: "Enter a complete https:// Git repository URL." };
    }
    return { valid: true, error: null };
  } catch {
    return {
      valid: false,
      error: "Enter a valid https:// Git URL (for example, https://github.com/org/widget.git).",
    };
  }
}

/**
 * 2-step import dialog for `.echo-widget.zip` / `.echo-widget.json` bundles or `https://` Git URLs.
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
  const { state, rpc, mutate } = useEcho();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [sourceMode, setSourceMode] = useState<"file" | "git">("file");
  const [gitUrl, setGitUrl] = useState("");
  const [selectedFile, setSelectedFile] = useState<SelectedBundleFile | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const [preview, setPreview] = useState<(ImportPreviewResponse & ParsedManifestPreview) | null>(
    null,
  );
  const [slugOverride, setSlugOverride] = useState("");
  const [manifestOpen, setManifestOpen] = useState(false);
  const [confirmed, setConfirmed] = useState<WidgetRecord | null>(null);
  const [busy, setBusy] = useState(false);

  const resetAll = () => {
    setPreview(null);
    setSlugOverride("");
    setConfirmed(null);
    setManifestOpen(false);
    setGitUrl("");
    setSelectedFile(null);
    setFileError(null);
    setDragActive(false);
  };

  const handleFileChange = async (file: File | null) => {
    if (!file) return;
    setFileError(null);
    setPreview(null);

    // Guard before reading or base64 encoding so huge files never freeze the browser
    if (file.size > WIDGET_IMPORT_BUNDLE_MAX_BYTES) {
      const msg = `"${file.name}" is ${formatBytes(file.size)}, which exceeds the ${formatBytes(WIDGET_IMPORT_BUNDLE_MAX_BYTES)} import limit.`;
      setSelectedFile(null);
      setFileError(msg);
      toastManager.add({
        title: "Widget bundle is too large",
        description: msg,
        type: "error",
      });
      return;
    }

    const lowerName = file.name.toLowerCase();
    const isJson = lowerName.endsWith(".json");
    const isZip = lowerName.endsWith(".zip");

    if (!isJson && !isZip) {
      const msg = "Choose a .echo-widget.zip or .echo-widget.json widget bundle.";
      setSelectedFile(null);
      setFileError(msg);
      return;
    }

    try {
      if (isJson) {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
        try {
          JSON.parse(text);
        } catch {
          const msg = `"${file.name}" is not valid JSON.`;
          setSelectedFile(null);
          setFileError(msg);
          return;
        }
        setSelectedFile({
          kind: "json",
          name: file.name,
          size: file.size,
          payload: text,
        });
      } else {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const chunks: Array<string> = [];
        const chunkSize = 0x8000;
        for (let i = 0; i < bytes.length; i += chunkSize) {
          chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
        }
        setSelectedFile({
          kind: "zip",
          name: file.name,
          size: file.size,
          payload: btoa(chunks.join("")),
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not read widget file.";
      setSelectedFile(null);
      setFileError(msg);
      toastManager.add({
        title: "Could not read file",
        description: msg,
        type: "error",
      });
    }
  };

  const gitValidation = validateGitUrl(gitUrl);

  const buildSourcePayload = (): Record<string, string> => {
    if (sourceMode === "file" && selectedFile) {
      return selectedFile.kind === "zip"
        ? { zipBase64: selectedFile.payload }
        : { jsonBundle: selectedFile.payload };
    }
    return { gitUrl: gitUrl.trim() };
  };

  const canInspect = !busy && (sourceMode === "file" ? Boolean(selectedFile) : gitValidation.valid);

  const handleInspect = async () => {
    if (!canInspect) return;
    setBusy(true);
    try {
      const res = await rpc<ImportPreviewResponse>(
        ECHO_RPC_METHODS.widgetsPreviewImport,
        buildSourcePayload(),
      );
      const parsed = parseManifestPreview(res.manifestJson);
      if (!parsed) throw new Error("Cannot verify the widget manifest and its capabilities.");
      setPreview({ ...res, ...parsed });
      setSlugOverride(res.slug);
      setConfirmed(null);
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
  const slugValid = normalizedOverride === "" || isValidWidgetSlug(normalizedOverride);
  const effectiveTargetSlug = preview ? normalizedOverride || preview.slug.toLowerCase() : "";
  const collidingWidget = effectiveTargetSlug
    ? ([...state.widgets.values()].find((w) => w.slug.toLowerCase() === effectiveTargetSlug) ??
      null)
    : null;
  const collidesWithBuiltin = collidingWidget?.kind === "builtin";
  const collidesWithCustom = collidingWidget?.kind === "custom";

  const building = collidingWidget?.status === "building";
  const replace =
    collidesWithCustom &&
    confirmed?.id === collidingWidget.id &&
    confirmed.codeDigest === collidingWidget.codeDigest &&
    confirmed.manifestDigest === collidingWidget.manifestDigest;
  const cannotCommit =
    busy || !slugValid || collidesWithBuiltin || building || (collidesWithCustom && !replace);

  const handleCommit = async () => {
    if (!preview || cannotCommit) return;
    setBusy(true);
    try {
      const widget = await mutate<WidgetRecord>(ECHO_RPC_METHODS.widgetsCommitImport, {
        ...buildSourcePayload(),
        expectedContentDigest: preview.contentDigest,
        ...(replace && confirmed
          ? {
              replaceExisting: true,
              expectedBase: {
                codeDigest: confirmed.codeDigest,
                manifestDigest: confirmed.manifestDigest,
              },
            }
          : {}),
        ...(normalizedOverride && normalizedOverride !== preview.slug
          ? { slugOverride: normalizedOverride as WidgetSlug }
          : {}),
      });
      toastManager.add({
        title: `Imported "${widgetDisplayTitle(widget)}"`,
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
      // The source no longer matches what was inspected. Nothing was imported, and the
      // stale preview must not be confirmed again.
      if ((err as { readonly code?: unknown } | null)?.code === "conflict") setPreview(null);
      toastManager.add({
        title: "Widget import failed",
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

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
              : "Import a .echo-widget.zip archive, a .echo-widget.json bundle, or an https:// Git repository. Capabilities are never auto-approved."}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {!preview ? (
            <>
              {/* Step 1: Source mode selector */}
              <ToggleGroup
                variant="segmented"
                value={[sourceMode]}
                onValueChange={(vals) => {
                  const next = vals[0] as "file" | "git" | undefined;
                  if (next) setSourceMode(next);
                }}
                className="w-full"
              >
                <Toggle value="file" variant="segmented" size="segmented" className="flex-1">
                  <FileArchiveIcon className="size-3.5" />
                  <span>Bundle (.zip / .json)</span>
                </Toggle>
                <Toggle value="git" variant="segmented" size="segmented" className="flex-1">
                  <GitBranchIcon className="size-3.5" />
                  <span>Git URL</span>
                </Toggle>
              </ToggleGroup>

              {sourceMode === "file" ? (
                <div className="space-y-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".zip,.echo-widget.zip,.json,.echo-widget.json"
                    className="sr-only"
                    onChange={(e) => {
                      void handleFileChange(e.target.files?.[0] ?? null);
                      e.target.value = "";
                    }}
                  />

                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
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
                      "flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-5 py-8 text-center transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      dragActive
                        ? "border-primary bg-primary/6"
                        : fileError
                          ? "border-destructive/50 bg-destructive/5 hover:border-destructive/70"
                          : "border-input bg-muted hover:border-foreground/30 hover:bg-accent",
                    )}
                  >
                    <UploadIcon className="size-5 text-muted-foreground" />
                    <div className="space-y-0.5">
                      <p className="text-xs font-medium text-foreground">
                        Drop a <span className="font-mono">.echo-widget.zip</span> or{" "}
                        <span className="font-mono">.echo-widget.json</span> file here
                      </p>
                      <p className="text-xs text-muted-foreground">
                        or click to choose a file (max {formatBytes(WIDGET_IMPORT_BUNDLE_MAX_BYTES)}
                        )
                      </p>
                    </div>
                  </button>

                  {fileError ? (
                    <p className="text-xs text-destructive-foreground">{fileError}</p>
                  ) : null}

                  {selectedFile ? (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-xs">
                      <div className="flex min-w-0 items-center gap-2">
                        {selectedFile.kind === "json" ? (
                          <FileJsonIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        ) : (
                          <FileArchiveIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        )}
                        <span className="truncate font-medium text-foreground">
                          {selectedFile.name}
                        </span>
                        <Badge variant="outline" size="sm">
                          {selectedFile.kind.toUpperCase()}
                        </Badge>
                        <span className="shrink-0 text-muted-foreground tabular-nums">
                          {formatBytes(selectedFile.size)}
                        </span>
                      </div>
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label="Clear selected file"
                        onClick={() => {
                          setSelectedFile(null);
                          setFileError(null);
                        }}
                      >
                        <XIcon className="size-3.5" />
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="echo-widget-import-git-url">Repository URL</Label>
                  <Input
                    id="echo-widget-import-git-url"
                    autoFocus
                    placeholder="https://github.com/owner/echo-widget-example.git"
                    value={gitUrl}
                    aria-invalid={Boolean(gitValidation.error) || undefined}
                    onChange={(e) => setGitUrl(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && canInspect) void handleInspect();
                    }}
                  />
                  {gitValidation.error ? (
                    <p className="text-2xs text-destructive-foreground">{gitValidation.error}</p>
                  ) : (
                    <p className="text-2xs text-muted-foreground">
                      Only <code className="font-mono">https://</code> Git URLs are supported.
                    </p>
                  )}
                </div>
              )}
            </>
          ) : (
            /* Step 2: Inspect & confirm preview */
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3 rounded-xl border border-border bg-muted p-3.5">
                <WidgetIcon widget={preview} size={18} className="mt-0.5" />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="truncate text-sm font-medium text-foreground">
                    {preview.manifest.title}
                  </p>
                  {preview.manifest.description ? (
                    <p className="text-xs break-words text-muted-foreground">
                      {preview.manifest.description}
                    </p>
                  ) : null}
                  <p className="font-mono text-2xs text-muted-foreground">{preview.slug}</p>
                </div>
                <Badge variant="outline" size="sm">
                  {preview.fileNames.length} {preview.fileNames.length === 1 ? "file" : "files"}
                </Badge>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="echo-widget-slug-override">Widget slug (optional override)</Label>
                <Input
                  id="echo-widget-slug-override"
                  size="compact"
                  font="mono"
                  placeholder={preview.slug}
                  value={slugOverride}
                  aria-invalid={!slugValid || collidesWithBuiltin || undefined}
                  onChange={(e) => {
                    setConfirmed(null);
                    setSlugOverride(e.target.value);
                  }}
                />
                {!slugValid ? (
                  <p className="text-2xs text-destructive-foreground">
                    Use lowercase letters, numbers, and hyphens only (for example,{" "}
                    <code className="font-mono">team-metrics</code>).
                  </p>
                ) : collidesWithBuiltin ? (
                  <p className="text-2xs text-destructive-foreground">
                    Slug <code className="font-mono">{effectiveTargetSlug}</code> is reserved by a
                    built-in Echo widget. Enter a different slug above.
                  </p>
                ) : collidesWithCustom ? (
                  building ? (
                    <p className="text-2xs text-warning-foreground">
                      This widget is being built. Wait for it to finish or choose another slug.
                    </p>
                  ) : (
                    <label className="flex items-start gap-2 text-xs">
                      <Checkbox
                        checked={replace}
                        onCheckedChange={(checked) =>
                          setConfirmed(checked ? collidingWidget : null)
                        }
                      />
                      <span>
                        Replace the files in <strong>{widgetDisplayTitle(collidingWidget)}</strong>{" "}
                        and revoke its approval. Existing board placements will use the new widget.
                      </span>
                    </label>
                  )
                ) : null}
              </div>

              {/* Parsed capability trust badges */}
              <div className="space-y-2">
                <span className="text-xs font-medium text-muted-foreground">
                  Declared capabilities
                </span>
                {preview.chips.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {preview.chips.map((chip) => (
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
                      {preview.warnings.map((w) => (
                        <li key={w}>{w}</li>
                      ))}
                    </ul>
                  </AlertDescription>
                </Alert>
              ) : null}

              {/* Collapsible raw widget.json */}
              <Collapsible open={manifestOpen} onOpenChange={setManifestOpen}>
                <CollapsibleTrigger className="flex w-full items-center justify-between rounded-lg border border-border bg-muted px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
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
                          className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-2xs text-muted-foreground"
                        >
                          {name}
                        </span>
                      ))}
                    </div>
                    <pre className="max-h-48 overflow-auto rounded-lg border border-border bg-code p-3 font-mono text-2xs leading-relaxed text-foreground">
                      {preview.manifestJson}
                    </pre>
                  </div>
                </CollapsiblePanel>
              </Collapsible>
            </div>
          )}
        </DialogPanel>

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
              <Button disabled={cannotCommit} onClick={() => void handleCommit()}>
                {busy ? <Spinner size="xs" /> : <DownloadIcon className="size-3.5" />}
                <span>
                  {busy ? "Importing…" : collidesWithCustom ? "Replace widget" : "Import widget"}
                </span>
              </Button>
            </>
          ) : (
            <>
              <DialogClose render={<Button variant="outline">Cancel</Button>} />
              <Button disabled={!canInspect} onClick={() => void handleInspect()}>
                {busy ? <Spinner size="xs" /> : <UploadIcon className="size-3.5" />}
                <span>{busy ? "Inspecting…" : "Inspect bundle"}</span>
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
