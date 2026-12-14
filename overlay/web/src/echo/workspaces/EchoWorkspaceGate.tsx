import { Navigate, useLocation, useParams } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { useEcho } from "../EchoProvider";
import {
  useWorkspaceStore,
  rememberWorkspace,
  saveSetup,
  selectWorkspace,
  rememberWindowPath,
} from "../stores/workspaceStore";
import { resolveEchoRouteTarget } from "../routes/echoRoutes";
import { safeLocation } from "../stores/workspaceRegistry";
import { useEnvironments } from "../t3";

export function EchoWorkspaceGate({ children }: { readonly children: ReactNode }) {
  const {
    localRole,
    state,
    activeHostLabel,
    hostProbes,
    activeHostEnvironmentId,
    isInitialLoading,
  } = useEcho();
  const pathname = useLocation({ select: (location) => location.pathname });
  // A directly authorized T3 thread remains usable independently of a
  // workspace host. Preserve native links on a machine without Echo.
  const nativeThread = useParams({
    strict: false,
    select: (params) => Boolean(params.threadId || params.linkedThreadId || params.draftId),
  });
  const { profile, damaged, preferredHostEnvironmentId: selected } = useWorkspaceStore();
  const { environments } = useEnvironments();
  const active = state.hello?.masterEnvironmentId;
  const [local] = useState(() => window.desktopBridge?.getEchoHosts?.());
  const [openedAt] = useState(() => Date.now());
  const recovering = damaged || local?.status === "recovery";
  const waiting =
    !selected &&
    (localRole !== "master" || profile.detached || (!isInitialLoading && !activeHostEnvironmentId));
  const missingLocalHost = local?.hosts.some(
    (host) => host.environmentId === selected && host.unavailable,
  );
  const offline = missingLocalHost || (!state.hydrated && state.status === "unavailable");
  const settings = pathname.startsWith("/settings/");
  const setup = profile.setup;
  const confirmInvite =
    !selected &&
    !setup &&
    !!active &&
    state.hydrated &&
    state.hello?.permissions !== undefined &&
    !state.hello.permissions.includes("access:write") &&
    !profile.entries.some((entry) => entry.id === active);
  const path = resolveEchoRouteTarget(pathname) ? safeLocation(pathname) : null;

  useEffect(() => {
    if (
      recovering ||
      missingLocalHost ||
      profile.detached ||
      !state.hydrated ||
      !active ||
      (selected && active !== selected)
    )
      return;
    if (confirmInvite) {
      saveSetup({ kind: "verify", id: active });
      return;
    }
    if (setup) return;
    // Persist only after local navigation or a host update. Another window's
    // last path must not trigger us to write our own location back.
    const live = useWorkspaceStore.getState();
    if (live.preferredHostEnvironmentId !== selected) return;
    const entry = live.profile.entries.find((record) => record.id === active);
    if (path) rememberWindowPath(active, path);
    const host = activeHostLabel;
    const name = state.hello?.workspaceName || entry?.name || host;
    const icon = state.hello?.workspaceIcon ?? null;
    if (
      !entry ||
      entry.icon !== icon ||
      entry.name !== name ||
      entry.host !== host ||
      (path && entry.path !== path) ||
      (entry.lastConnectedAt ?? 0) < openedAt
    ) {
      rememberWorkspace(active, {
        host,
        name,
        icon,
        ...(path ? { path } : {}),
        ...((entry?.lastConnectedAt ?? 0) < openedAt ? { lastConnectedAt: openedAt } : {}),
      });
    }
    if (!selected) selectWorkspace(active);
  }, [
    openedAt,
    active,
    activeHostLabel,
    confirmInvite,
    setup,
    path,
    profile.detached,
    recovering,
    missingLocalHost,
    selected,
    state.hello,
    state.hydrated,
  ]);

  // Register the original local host alongside a migrated remote selection.
  useEffect(() => {
    if (recovering || profile.detached || !selected || localRole !== "master") return;
    const primary = environments.find((env) => env.entry.target._tag === "PrimaryConnectionTarget");
    // On the web the primary is an ordinary saved remote and can be
    // explicitly forgotten. Only import a desktop service we actually host.
    if (
      !primary ||
      !local?.hosts.some(
        (host) => host.primary && !host.archived && host.environmentId === primary.environmentId,
      ) ||
      profile.entries.some((entry) => entry.id === primary.environmentId)
    )
      return;
    const probe = hostProbes.get(primary.environmentId);
    if (probe?.status === "master")
      rememberWorkspace(primary.environmentId, {
        host: primary.label,
        name: probe.hello?.workspaceName || primary.label,
        icon: probe.hello?.workspaceIcon ?? null,
      });
  }, [environments, local, localRole, hostProbes, profile, recovering, selected]);

  if (confirmInvite) return null;
  const needsHost = !nativeThread || !!selected || profile.detached;
  if (!settings && (recovering || setup || (needsHost && (waiting || offline)))) {
    return <Navigate to="/welcome" hash={offline && !setup ? "reconnect" : ""} replace />;
  }
  return children;
}
