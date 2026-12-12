import type {
  CommandVerificationResult,
  CommandVerifierConfig,
  IsoDateTime,
} from "@echo/contracts";
import { PlusIcon, ShieldAlertIcon, XIcon } from "lucide-react";
import { useState } from "react";
import {
  Button,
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
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
  Textarea,
  Toggle,
  ToggleGroup,
  cn,
  commitNumberFieldOnEnter,
} from "../t3";
import type { CommandFields } from "./GoalView.logic";

export function CommandEditor({
  value,
  idPrefix,
  onChange,
}: {
  readonly value: CommandFields;
  readonly idPrefix: string;
  readonly onChange: (changes: Partial<CommandFields>) => void;
}) {
  const direct = value.commandMode === "exec";
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <ToggleGroup
          aria-label="Execution mode"
          variant="segmented"
          value={[value.commandMode]}
          onValueChange={([next]) => {
            if (next === "exec" || next === "shell") onChange({ commandMode: next });
          }}
        >
          <Toggle value="exec" variant="segmented" size="segmented">
            Executable
          </Toggle>
          <Toggle value="shell" variant="segmented" size="segmented">
            Shell
          </Toggle>
        </ToggleGroup>
        <div className="max-w-40 space-y-1">
          <Label
            htmlFor={`${idPrefix}-timeout`}
            className="text-2xs font-medium text-muted-foreground"
          >
            Timeout (ms)
          </Label>
          <NumberField
            id={`${idPrefix}-timeout`}
            size="sm"
            min={1000}
            max={300_000}
            step={1000}
            value={value.timeoutMs}
            onValueChange={(val) => {
              if (val !== null) onChange({ timeoutMs: val });
            }}
          >
            <NumberFieldGroup>
              <NumberFieldDecrement aria-label="Decrease timeout" />
              <NumberFieldInput onKeyDown={commitNumberFieldOnEnter} />
              <NumberFieldIncrement aria-label="Increase timeout" />
            </NumberFieldGroup>
          </NumberField>
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${idPrefix}-cmd`} className="text-2xs font-medium text-muted-foreground">
          {direct ? "Executable name or path" : "Shell command"}
        </Label>
        {direct ? (
          <Input
            id={`${idPrefix}-cmd`}
            size="compact"
            font="mono"
            placeholder="node"
            value={value.executable}
            onChange={(e) => onChange({ executable: e.target.value })}
          />
        ) : (
          <Textarea
            id={`${idPrefix}-cmd`}
            rows={2}
            className="font-mono text-xs"
            placeholder="pnpm test"
            value={value.command}
            onChange={(e) => onChange({ command: e.target.value })}
          />
        )}
      </div>
      {direct ? (
        <div className="space-y-1.5">
          {value.args.map((arg, index) => (
            <div key={arg.id} className="flex items-start gap-1">
              <Textarea
                rows={1}
                aria-label={`Argument ${index + 1}`}
                placeholder={`Argument ${index + 1}`}
                value={arg.value}
                className="min-h-7 min-w-0 flex-1 font-mono text-xs"
                onChange={(e) =>
                  onChange({
                    args: value.args.map((item) =>
                      item.id === arg.id ? { ...item, value: e.target.value } : item,
                    ),
                  })
                }
              />
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                aria-label={`Remove argument ${index + 1}`}
                onClick={() => onChange({ args: value.args.filter((item) => item.id !== arg.id) })}
              >
                <XIcon />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => {
              const id = (value.args.at(-1)?.id ?? -1) + 1;
              onChange({ args: [...value.args, { id, value: "" }] });
            }}
          >
            <PlusIcon /> Add argument
          </Button>
          <p className="text-2xs text-muted-foreground">
            One literal argument per field. Spaces and empty arguments are preserved. Omit shell
            quotes.
          </p>
        </div>
      ) : (
        <p className="text-2xs text-muted-foreground">
          Uses cmd.exe on Windows or /bin/sh on Unix. Use the Master's shell syntax for quoting and
          pipes.
        </p>
      )}
      <p className="text-2xs text-muted-foreground">
        Runs from the project root after approval. Output is saved on the check. Keep secrets out of
        commands and output.
      </p>
    </div>
  );
}

export function CommandApproval({
  config,
  project,
  environment,
  disabled,
  onApprove,
}: {
  readonly config: CommandVerifierConfig;
  readonly project: { readonly title: string; readonly workspaceRoot: string } | undefined;
  readonly environment: string | undefined;
  readonly disabled: boolean;
  readonly onApprove: (reviewed: CommandVerifierConfig) => void;
}) {
  // Review a snapshot. A concurrent edit must not change what the button approves.
  const [review, setReview] = useState<CommandVerifierConfig | null>(null);
  return (
    <>
      <Button
        variant="warning-outline"
        size="xs"
        disabled={disabled}
        onClick={() => setReview(config)}
      >
        <ShieldAlertIcon className="size-3.5" /> Review command
      </Button>
      <Dialog
        open={review !== null}
        onOpenChange={(open) => {
          if (!open) setReview(null);
        }}
      >
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Allow automatic verification?</DialogTitle>
            <DialogDescription>
              Echo can repeat this command on the Master whenever it checks progress. Its output is
              saved. Review the arguments and any side effects.
            </DialogDescription>
          </DialogHeader>
          {review && (
            <DialogPanel className="space-y-2 text-sm">
              <p className="wrap-anywhere">
                {environment ?? review.environmentId} · {project?.title ?? review.projectId} ·{" "}
                {review.timeoutMs / 1000}s timeout
              </p>
              {project && (
                <p className="font-mono text-xs wrap-anywhere text-muted-foreground">
                  {project.workspaceRoot}
                </p>
              )}
              <p className="font-medium">
                {review.mode === "exec" ? "Executable and literal arguments" : "Shell command"}
              </p>
              <pre className="overflow-auto rounded-lg bg-muted p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
                {review.mode === "shell"
                  ? review.command
                  : JSON.stringify([review.executable, ...review.args], null, 2)}
              </pre>
            </DialogPanel>
          )}
          <DialogFooter>
            <DialogClose
              render={
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              }
            />
            <Button
              type="button"
              disabled={disabled || !review}
              onClick={() => {
                if (review) onApprove(review);
                setReview(null);
              }}
            >
              Approve command
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}

export function LastCommandRun({
  result,
  at,
}: {
  readonly result: CommandVerificationResult;
  readonly at: IsoDateTime | null;
}) {
  const failed = result.error !== null || result.exitCode !== 0;
  return (
    <details className="ml-6 min-w-0 rounded-lg border border-border/70 text-xs">
      <summary className="cursor-pointer rounded-lg px-2.5 py-2 text-muted-foreground hover:bg-accent">
        <span className={cn("font-medium", failed ? "text-destructive" : "text-success")}>
          {result.exitCode === null ? "Command failed" : `Exit ${result.exitCode}`}
        </span>
        {" · "}
        {result.durationMs} ms
        {at && <time dateTime={at}> · {new Date(at).toLocaleString()}</time>}
      </summary>
      <div className="space-y-2 border-t border-border/70 p-2.5">
        {result.error && <p className="wrap-anywhere text-destructive">{result.error}</p>}
        {result.cwd && (
          <p className="font-mono wrap-anywhere text-muted-foreground">{result.cwd}</p>
        )}
        {(["stdout", "stderr"] as const).map((stream) => (
          <div key={stream}>
            <p className="mb-1 font-medium">{stream}</p>
            <pre className="max-h-44 overflow-auto rounded-md bg-muted p-2 font-mono whitespace-pre-wrap wrap-anywhere">
              {result[stream] || "No output"}
            </pre>
          </div>
        ))}
      </div>
    </details>
  );
}
