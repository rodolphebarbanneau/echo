import {
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  remainingPercent,
  type LimitPool,
  type LimitPoolWindow,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import {
  collectLimitNotices,
  cursorUsageWindowDetails,
  formatDuration,
  formatResetsIn,
} from "@t3tools/shared/usageLimitsCopy";

export interface UsageLimitGroup {
  readonly key: string;
  readonly driver: LimitPool["driver"] | null;
  readonly label: string | null;
  readonly accountCount: number;
  readonly windows: readonly {
    readonly key: string;
    readonly label: string;
    readonly remainingPercent: number;
    readonly reset: string | null;
  }[];
}

// Apply the Usage page's provider filter before pooling so hidden accounts also
// disappear from hub reports and unavailable-provider notices.
function visibleReports(
  presentations: LimitPresentations,
  hidden: ReadonlySet<string>,
): LimitPresentations {
  if (hidden.size === 0) return presentations;
  return new Map(
    Array.from(
      presentations,
      ([id, { entry, serverConfig }]) =>
        [
          id,
          {
            entry,
            serverConfig: serverConfig && {
              providers: serverConfig.providers.filter(({ driver }) => !hidden.has(driver)),
              usageLimitSources: serverConfig.usageLimitSources?.flatMap((source) => {
                const accounts = source.accounts.filter(({ driver }) => !hidden.has(driver));
                return accounts.length === 0 && source.accounts.length > 0
                  ? []
                  : [{ ...source, accounts }];
              }),
            },
          },
        ] as const,
    ),
  );
}

function nextReset(window: LimitPoolWindow, now: number): string | null {
  const [first] = window.members;
  if (!first) return null;
  if (window.members.length === 1) return formatResetsIn(first.window, now);
  // One account's refill may restore only a fraction of the pool.
  const next = window.resets.find(({ at, restoresPercent }) => at > now && restoresPercent > 0);
  return next ? `+${next.restoresPercent}% in ${formatDuration(next.at - now)}` : null;
}

export function buildUsageLimits(
  presentations: LimitPresentations,
  now: number,
  hiddenDrivers: ReadonlySet<string> = new Set(),
) {
  const reports = visibleReports(presentations, hiddenDrivers);
  const pools = collectLimitPools(collectLimitAccounts(reports), now);
  const groups: UsageLimitGroup[] = pools.map((pool) => ({
    key: pool.driver,
    driver: pool.driver,
    label: null,
    accountCount: pool.accounts.length,
    windows: displayLimitWindows(pool).map((window) => ({
      key: `${window.kind}:${window.id}`,
      label:
        pool.driver === "cursor"
          ? (cursorUsageWindowDetails(window.id, pool)?.label ?? window.label)
          : window.label,
      remainingPercent: window.remainingPercent,
      reset: nextReset(window, now),
    })),
  }));
  for (const source of collectHttpQuotaSources(reports)) {
    for (const account of source.quotaAccounts ?? []) {
      if (account.windows.length === 0) continue;
      groups.push({
        key: `http:${source.key}:${account.id}`,
        driver: null,
        label: `${source.label} · ${account.label}`,
        accountCount: 1,
        windows: account.windows.map((window) => ({
          key: window.id,
          label: window.label,
          remainingPercent: remainingPercent(window),
          reset: formatResetsIn(window, now),
        })),
      });
    }
  }
  return { groups, hasNotices: collectLimitNotices(reports).length > 0 };
}
