import { selectRootBudgets } from "@echo/client/state/policy";
import {
  DEFAULT_ROOT_BUDGETS,
  ECHO_RPC_METHODS,
  LEGACY_DEFAULT_SPACE_BUDGETS,
  type RootBudgets,
} from "@echo/contracts";
import { AuthSettingsWriteScope } from "@t3tools/contracts";
import { RotateCcwIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useEcho } from "../EchoProvider";
import {
  Button,
  Label,
  SettingsRow,
  SettingsSection,
  toastManager,
  useEnvironmentScopeDenied,
  useGT,
} from "../t3";
import { BudgetLimitControl } from "./BudgetLimitControl";

const ROOT_BUDGET_FIELDS: ReadonlyArray<{
  readonly key: keyof RootBudgets;
  readonly label: string;
  readonly hint: string;
  readonly defaultValue: number;
}> = [
  {
    key: "orchestratorRunsPerHour",
    label: "Wakes / hour",
    hint: "Maximum Root orchestrator runs in any 60 minutes.",
    defaultValue: LEGACY_DEFAULT_SPACE_BUDGETS.orchestratorRunsPerHour,
  },
  {
    key: "orchestratorRunsPerDay",
    label: "Wakes / day",
    hint: "Maximum Root orchestrator runs in any 24 hours.",
    defaultValue: LEGACY_DEFAULT_SPACE_BUDGETS.orchestratorRunsPerDay,
  },
  {
    key: "maxToolCallsPerRun",
    label: "Tool calls / wake",
    hint: "Maximum tool calls in a single Root wake.",
    defaultValue: LEGACY_DEFAULT_SPACE_BUDGETS.maxToolCallsPerRun,
  },
];

function sameRootBudgets(a: RootBudgets, b: RootBudgets): boolean {
  return (
    a.orchestratorRunsPerHour === b.orchestratorRunsPerHour &&
    a.orchestratorRunsPerDay === b.orchestratorRunsPerDay &&
    a.maxToolCallsPerRun === b.maxToolCallsPerRun
  );
}

export function RootBudgetsSection() {
  const gt = useGT();
  const { state, mutate, activeHostEnvironmentId } = useEcho();
  const denied = useEnvironmentScopeDenied(activeHostEnvironmentId, AuthSettingsWriteScope);
  const readOnlyReason = denied
    ? gt`You need permission to edit settings on the Master to change these budgets.`
    : state.status !== "connected" || state.error !== null
      ? gt`Reconnect to the Master to change these budgets.`
      : undefined;

  return (
    <RootBudgetsSectionView
      synced={selectRootBudgets(state)}
      readOnlyReason={readOnlyReason}
      save={(budgets) =>
        mutate<RootBudgets>(ECHO_RPC_METHODS.orchestratorSetRootBudgets, { budgets })
      }
    />
  );
}

export function RootBudgetsSectionView({
  synced,
  readOnlyReason,
  save,
}: {
  readonly synced: RootBudgets;
  readonly readOnlyReason?: string | undefined;
  readonly save: (budgets: RootBudgets) => Promise<RootBudgets>;
}) {
  const gt = useGT();
  const inFlight = useRef(false);
  const [saving, setSaving] = useState(false);
  const [optimistic, setOptimistic] = useState<{
    readonly base: RootBudgets;
    readonly next: RootBudgets;
  } | null>(null);

  // The feed replaces this object only on a Root budget update or fresh snapshot.
  // A later reset to the same values must not resurrect an earlier local edit.
  const budgets = optimistic?.base === synced ? optimistic.next : synced;
  const allOff = sameRootBudgets(budgets, DEFAULT_ROOT_BUDGETS);
  const disabled = !!readOnlyReason || saving;

  const saveBudgets = async (next: RootBudgets, message: string) => {
    if (readOnlyReason || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setOptimistic({ base: synced, next });
    try {
      const saved = await save(next);
      setOptimistic({ base: synced, next: saved });
      toastManager.add({ title: message });
    } catch (err) {
      setOptimistic(null);
      toastManager.add({
        title: gt`Couldn’t save change`,
        description: err instanceof Error ? err.message : String(err),
        type: "error",
      });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  return (
    <SettingsSection
      id="root-budgets"
      title={gt`Root orchestrator budgets`}
      description={
        readOnlyReason ??
        gt`Optional caps on Root orchestrator activity across Spaces. Off by default.`
      }
      headerAction={
        <Button
          variant="ghost-muted"
          size="xs"
          disabled={disabled || allOff}
          onClick={() => void saveBudgets({ ...DEFAULT_ROOT_BUDGETS }, gt`Root budgets turned off`)}
        >
          <RotateCcwIcon className="size-3" />
          <span>{gt`Turn all off`}</span>
        </Button>
      }
    >
      {ROOT_BUDGET_FIELDS.map((field) => (
        <SettingsRow
          key={field.key}
          title={
            <Label
              htmlFor={`echo-root-budget-${field.key}`}
              className="text-sm font-medium text-foreground"
            >
              {field.label}
            </Label>
          }
          description={field.hint}
          control={
            <BudgetLimitControl
              id={`echo-root-budget-${field.key}`}
              ariaLabel={`Root ${field.label}`}
              value={budgets[field.key]}
              defaultEnabledValue={field.defaultValue}
              disabled={disabled}
              onCommit={(nextValue) =>
                void saveBudgets(
                  { ...budgets, [field.key]: nextValue },
                  nextValue === null ? gt`Root budget turned off` : gt`Root budget updated`,
                )
              }
            />
          }
        />
      ))}
    </SettingsSection>
  );
}
