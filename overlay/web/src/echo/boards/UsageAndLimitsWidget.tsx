import { Link, useRouter } from "@tanstack/react-router";
import { environmentIdsKey, refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import { formatTokens, formatUsd, makeWindow } from "@t3tools/shared/usageFormat";
import { usageLimitDisplayPercent } from "@t3tools/shared/usageLimits";
import { ChevronRightIcon, GaugeIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import {
  PROVIDER_PRESENTATION,
  ProviderInstanceIcon,
  cn,
  environmentPresentations,
  providerClients,
  readUsagePagePreferences,
  serverEnvironment,
  useAtomCommand,
  useAtomValue,
  useClientSettings,
  useFormattingLocale,
  useUsage,
} from "../t3";
import { buildUsageLimits, type UsageLimitGroup } from "./UsageAndLimitsWidget.logic";

type UsagePreferences = ReturnType<typeof readUsagePagePreferences>;

function useProviderLimits(hidden: UsagePreferences["hiddenProviders"]) {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const connected = [...presentations].flatMap(([id, presentation]) =>
    presentation.connection.phase === "connected" && presentation.serverConfig !== null ? [id] : [],
  );
  const connectedKey = environmentIdsKey(connected);
  const [now, setNow] = useState(() => Date.now());
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");

  // Provider changes arrive via the presentation atom. Share the Usage page's
  // cooldown and in-flight requests, including when both surfaces are mounted.
  const refresh = useEffectEvent(() =>
    Promise.all(
      connected.map((environmentId) =>
        refreshUsageLimits(
          environmentId,
          () => refreshProviders({ environmentId, input: { limitsOnly: true, fresh: false } }),
          true,
        ),
      ),
    ),
  );
  useEffect(() => {
    let disposed = false;
    const update = () => {
      if (document.hidden) return;
      setNow(Date.now());
      if (!connectedKey) return;
      void refresh()
        .then((results) => {
          if (disposed) return;
          const failed = results.some((result) => result?._tag === "Failure");
          setStatus((previous) => {
            if (failed) return "failed";
            if (results.every((result) => !result) && previous === "failed") return previous;
            return "ready";
          });
        })
        .catch(() => {
          if (!disposed) setStatus("failed");
        });
    };
    update();
    const timer = window.setInterval(update, 60_000);
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
    };
  }, [connectedKey]);

  const hiddenDrivers = new Set(hidden?.map((kind) => PROVIDER_PRESENTATION[kind].driverKind));
  const { groups, hasNotices } = buildUsageLimits(presentations, now, hiddenDrivers);
  const hasData = groups.length > 0;
  let notice: string | null = null;
  if (!connectedKey) {
    notice = hasData ? "Offline · Last reported limits" : "Connect to see provider limits.";
  } else if (!hasData && hiddenDrivers.size === Object.keys(PROVIDER_PRESENTATION).length) {
    notice = "All providers are hidden in Usage.";
  } else if (status === "failed" || hasNotices) {
    notice = hasData ? "Some provider limits are unavailable." : "Provider limits unavailable.";
  } else if (!hasData) {
    notice = status === "loading" ? "Checking provider limits…" : "No provider limits reported.";
  }
  return { groups, notice, now };
}

function ProviderLimits({
  group,
  showUsed,
}: {
  readonly group: UsageLimitGroup;
  readonly showUsed: boolean;
}) {
  const { driver, accountCount, windows } = group;
  const provider = Object.values(PROVIDER_PRESENTATION).find(
    (entry) => entry.driverKind === driver,
  );
  const name = driver
    ? (providerClients.get(driver)?.label ?? provider?.label ?? driver)
    : group.label;
  const color = provider?.color ?? "var(--foreground)";
  return (
    <section className="min-w-0 space-y-3">
      <h3 className="flex items-center gap-1.5 text-sm font-medium">
        {driver ? (
          <ProviderInstanceIcon
            driverKind={driver}
            displayName={name ?? driver}
            className="size-4 shrink-0"
            iconClassName="size-4"
          />
        ) : (
          <GaugeIcon className="size-4 shrink-0 text-muted-foreground" />
        )}
        <span className="truncate">{name}</span>
        {accountCount > 1 && (
          <span className="shrink-0 text-xs font-normal text-muted-foreground">
            {accountCount} accounts
          </span>
        )}
      </h3>
      {windows.map(({ key, label, remainingPercent, reset }) => {
        const percent = usageLimitDisplayPercent(remainingPercent, showUsed);
        const value = `${percent}% ${showUsed ? "used" : "left"}`;
        return (
          <div key={key} className="space-y-1.5 text-xs tabular-nums">
            <div className="flex items-baseline justify-between gap-2">
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="truncate">{label}</span>
                {reset && <span className="text-muted-foreground">{reset}</span>}
              </span>
              <span
                className={cn(
                  "shrink-0 font-medium",
                  remainingPercent === 0 && "text-destructive",
                  remainingPercent > 0 && remainingPercent <= 10 && "text-warning",
                )}
              >
                {value}
              </span>
            </div>
            <div
              role="meter"
              aria-label={`${name} · ${label}`}
              aria-valuenow={percent}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuetext={value}
              className="h-1 overflow-hidden rounded-full bg-foreground/10"
            >
              <div
                className="h-full rounded-full"
                style={{ width: `${percent}%`, backgroundColor: color }}
              />
            </div>
          </div>
        );
      })}
    </section>
  );
}

function UsageSummary({ preferences }: { readonly preferences: UsagePreferences }) {
  const { windowDays, hiddenProviders } = preferences;
  const locale = useFormattingLocale();
  const [period] = useState(() =>
    makeWindow(windowDays, undefined, windowDays === 1 ? "hour" : "day"),
  );
  const hidden = new Set(hiddenProviders);
  const { merged, selectedEnvironments, isPending, isPartial } = useUsage(period, null, hidden);
  const needsAccess = selectedEnvironments.some((env) =>
    env.accessRequests.some((request) => !hidden.has(request.provider)),
  );
  const failed =
    merged.contractMismatches.length > 0 ||
    selectedEnvironments.some(
      (env) =>
        env.error ||
        env.summary?.sources.some(
          (source) =>
            !hidden.has(source.fingerprint.provider) &&
            (source.status === "failed" || source.status === "partial"),
        ),
    );
  if (!merged.totalTokens && !merged.costUsd) {
    if (needsAccess) return <span>Allow usage access to see totals.</span>;
    if (isPending) return <span>Loading usage…</span>;
    if (failed) return <span>Usage totals unavailable.</span>;
    return null;
  }
  const partial =
    isPartial || needsAccess || failed || selectedEnvironments.some((env) => !env.isConnected);
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 tabular-nums">
      <span className="whitespace-nowrap">
        <span className="@max-[21rem]/tile:sr-only">
          {windowDays === 1 ? "Last 24 hours" : `Last ${windowDays} days`}
        </span>
        <span aria-hidden className="hidden @max-[21rem]/tile:inline">
          {windowDays === 1 ? "24h" : `${windowDays}d`}
        </span>
      </span>
      <span className="font-medium whitespace-nowrap text-foreground">
        {formatTokens(merged.totalTokens, locale)} tokens
      </span>
      {merged.costQuality.unpricedShare === 0 && (
        <span className="whitespace-nowrap">{formatUsd(merged.costUsd, locale)} est.</span>
      )}
      {partial && <span>Partial data</span>}
    </div>
  );
}

export function UsageAndLimitsWidget() {
  const router = useRouter();
  const [preferences, setPreferences] = useState(readUsagePagePreferences);
  // The board stays mounted behind the Usage dialog.
  useEffect(
    () =>
      router.subscribe("onResolved", ({ fromLocation }) => {
        if (fromLocation?.pathname === "/usage") setPreferences(readUsagePagePreferences());
      }),
    [router],
  );
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const { groups, notice, now } = useProviderLimits(preferences.hiddenProviders);
  const days = preferences.windowDays;
  const periodKey = days === 1 ? Math.floor(now / 3_600_000) : new Date(now).toDateString();
  return (
    <div className="border-t border-border">
      {groups.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-x-6 gap-y-5 py-3">
          {groups.map((group) => (
            <ProviderLimits key={group.key} group={group} showUsed={showUsed} />
          ))}
        </div>
      )}
      <div
        className={cn(
          "flex items-center justify-between gap-2 py-2 text-xs text-muted-foreground",
          groups.length > 0 && "border-t border-border",
        )}
      >
        <div className="min-w-0 space-y-1">
          {notice && <p>{notice}</p>}
          <UsageSummary key={`${days}:${periodKey}`} preferences={preferences} />
        </div>
        <Link
          to="/usage"
          className="inline-flex shrink-0 items-center gap-1 rounded-sm py-1 font-medium hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          View usage <ChevronRightIcon className="size-3.5" />
        </Link>
      </div>
    </div>
  );
}
