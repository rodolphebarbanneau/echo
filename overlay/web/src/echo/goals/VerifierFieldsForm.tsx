import type { CheckDecider, VerifierKind } from "@echo/contracts";
import {
  Input,
  Label,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Toggle,
  ToggleGroup,
} from "../t3";
import { CommandEditor } from "./CommandCheck";
import type { TargetRepoOption, VerifierFieldsState } from "./checkContext";

const VERIFIER_KIND_LABELS: Record<VerifierKind, string> = {
  none: "None (manual)",
  pr_merged: "PR merged",
  ci_green: "CI green",
  file_exists: "File exists",
  command: "Command",
};

export function VerifierFieldsForm({
  idPrefix,
  value,
  targetOptions,
  validationError,
  onChange,
}: {
  readonly idPrefix: string;
  readonly value: VerifierFieldsState;
  readonly targetOptions: ReadonlyArray<TargetRepoOption>;
  readonly validationError: string | null;
  readonly onChange: (next: VerifierFieldsState) => void;
}) {
  const effectiveTarget = value.targetKey
    ? targetOptions.find((o) => o.key === value.targetKey)
    : targetOptions[0];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        {/* Verified by segmented control */}
        <div className="space-y-1">
          <span className="block text-2xs font-medium text-muted-foreground">Verified by</span>
          <ToggleGroup
            variant="segmented"
            value={[value.decider]}
            onValueChange={(vals) => {
              const next = vals[0] as CheckDecider | undefined;
              if (!next) return;
              onChange({
                ...value,
                decider: next,
                verifierKind:
                  next === "echo" && value.verifierKind === "none"
                    ? "pr_merged"
                    : value.verifierKind,
              });
            }}
          >
            <Toggle value="human" variant="segmented" size="segmented">
              Only I can say
            </Toggle>
            <Toggle value="echo" variant="segmented" size="segmented">
              Echo verifies
            </Toggle>
          </ToggleGroup>
        </div>

        {/* Automated verifier select */}
        <div className="min-w-44 space-y-1">
          <span className="block text-2xs font-medium text-muted-foreground">
            Automated verifier
          </span>
          <Select
            value={value.verifierKind}
            onValueChange={(val) => {
              if (!val) return;
              const nextKind = val as VerifierKind;
              onChange({
                ...value,
                verifierKind: nextKind,
                decider: nextKind === "none" && value.decider === "echo" ? "human" : value.decider,
              });
            }}
          >
            <SelectTrigger size="compact" aria-label="Automated verifier">
              <SelectValue>{VERIFIER_KIND_LABELS[value.verifierKind]}</SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              {(Object.keys(VERIFIER_KIND_LABELS) as Array<VerifierKind>).map((kind) => (
                <SelectItem key={kind} value={kind}>
                  {VERIFIER_KIND_LABELS[kind]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>

        {/* Target repository selector */}
        {value.verifierKind !== "none" ? (
          <div className="min-w-52 flex-1 space-y-1">
            <span className="block text-2xs font-medium text-muted-foreground">
              Target repository
            </span>
            {targetOptions.length > 0 ? (
              <Select
                value={effectiveTarget?.key ?? null}
                onValueChange={(val) => {
                  if (val) onChange({ ...value, targetKey: String(val) });
                }}
              >
                <SelectTrigger size="compact" aria-label="Target repository">
                  <SelectValue>{effectiveTarget?.label ?? "Select repository"}</SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  {targetOptions.map((opt) => (
                    <SelectItem key={opt.key} value={opt.key}>
                      {opt.label}
                      {!opt.isMember ? " (unmapped)" : ""}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : (
              <p className="py-1 text-xs text-warning-foreground">
                No repositories available yet. Link a repository to this space to enable automated
                verifiers.
              </p>
            )}
          </div>
        ) : null}
      </div>

      {value.verifierKind === "pr_merged" ? (
        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="space-y-1">
            <Label
              htmlFor={`${idPrefix}-pr-num`}
              className="text-2xs font-medium text-muted-foreground"
            >
              Pull request number
            </Label>
            <Input
              id={`${idPrefix}-pr-num`}
              size="compact"
              type="number"
              min={1}
              placeholder="e.g. 147"
              value={value.prNumber}
              onChange={(e) => onChange({ ...value, prNumber: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label
              htmlFor={`${idPrefix}-pr-repo`}
              className="text-2xs font-medium text-muted-foreground"
            >
              Repository (optional)
            </Label>
            <Input
              id={`${idPrefix}-pr-repo`}
              size="compact"
              font="mono"
              placeholder="owner/repo"
              value={value.repository}
              onChange={(e) => onChange({ ...value, repository: e.target.value })}
            />
          </div>
        </div>
      ) : null}

      {value.verifierKind === "ci_green" ? (
        <div className="grid gap-2.5 sm:grid-cols-3">
          <div className="space-y-1">
            <Label
              htmlFor={`${idPrefix}-ci-branch`}
              className="text-2xs font-medium text-muted-foreground"
            >
              Branch (optional)
            </Label>
            <Input
              id={`${idPrefix}-ci-branch`}
              size="compact"
              font="mono"
              placeholder="main"
              value={value.branch}
              onChange={(e) => onChange({ ...value, branch: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label
              htmlFor={`${idPrefix}-ci-pr`}
              className="text-2xs font-medium text-muted-foreground"
            >
              PR # (optional)
            </Label>
            <Input
              id={`${idPrefix}-ci-pr`}
              size="compact"
              type="number"
              min={1}
              placeholder="147"
              value={value.prNumber}
              onChange={(e) => onChange({ ...value, prNumber: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label
              htmlFor={`${idPrefix}-ci-repo`}
              className="text-2xs font-medium text-muted-foreground"
            >
              Repository (optional)
            </Label>
            <Input
              id={`${idPrefix}-ci-repo`}
              size="compact"
              font="mono"
              placeholder="owner/repo"
              value={value.repository}
              onChange={(e) => onChange({ ...value, repository: e.target.value })}
            />
          </div>
        </div>
      ) : null}

      {value.verifierKind === "file_exists" ? (
        <div className="space-y-1">
          <Label
            htmlFor={`${idPrefix}-file-path`}
            className="text-2xs font-medium text-muted-foreground"
          >
            Relative file path
          </Label>
          <Input
            id={`${idPrefix}-file-path`}
            size="compact"
            font="mono"
            placeholder="e.g. docs/release-notes.md"
            value={value.relativePath}
            onChange={(e) => onChange({ ...value, relativePath: e.target.value })}
          />
        </div>
      ) : null}

      {value.verifierKind === "command" ? (
        <CommandEditor
          idPrefix={idPrefix}
          value={value}
          onChange={(changes) => onChange({ ...value, ...changes })}
        />
      ) : null}

      <div className="space-y-1">
        <Label
          htmlFor={`${idPrefix}-expected-proof`}
          className="text-2xs font-medium text-muted-foreground"
        >
          Expected proof (optional)
        </Label>
        <Input
          id={`${idPrefix}-expected-proof`}
          size="compact"
          placeholder="e.g. Passing staging smoke run and link to release artifact"
          value={value.expectedProof}
          onChange={(e) => onChange({ ...value, expectedProof: e.target.value })}
        />
      </div>

      {validationError ? (
        <p className="text-xs text-warning-foreground">{validationError}</p>
      ) : null}
    </div>
  );
}
