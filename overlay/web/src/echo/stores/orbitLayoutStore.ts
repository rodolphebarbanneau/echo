import type { SpaceId } from "@echo/contracts";
import { selectActiveSpaces } from "@echo/client/state/spaces";
import type { EchoClientState } from "@echo/client/sync";
import { useEffect, useState } from "react";
import { createStore } from "zustand";
import {
  decodeOutline,
  filterOutline,
  groupDepthLimit,
  leafIds,
  locate,
  reconcileOutline,
  replaceEntry,
  type Outline,
  type SidebarGroup,
} from "../sidebar/outline";
import {
  clusterScope,
  mergeSpaceGroups,
  putSpaceUnit,
  removeGroupedSpace,
  reorderSpaceUnits,
  sidebarOutlineKey,
  spaceClusters,
  spaceGroupKey,
  spaceOrders,
} from "./spaceGroups";
import {
  ORBIT_LOOSE_SPACE_ID,
  type OrbitCluster,
  type OrbitLayoutMode,
  type OrbitPlace,
  type OrbitWorldPoint,
} from "../orbit/orbitTypes";

export function orbitLayoutStorageKey(hostId: string): string {
  return "echo_orbit_layout_v2:" + encodeURIComponent(hostId);
}

interface PersistedOrbitLayout {
  readonly layoutMode: OrbitLayoutMode;
  readonly placesByScope: Readonly<Record<string, Readonly<Record<string, OrbitPlace>>>>;
  readonly orderByScope: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly spaceOutline: Outline;
}

const DEFAULT_PERSISTED: PersistedOrbitLayout = {
  layoutMode: "",
  placesByScope: {},
  orderByScope: {},
  spaceOutline: [],
};

let clusterIdNonce = 0;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function isLooseId(id: string): boolean {
  return id === ORBIT_LOOSE_SPACE_ID;
}

function isValidLayoutMode(value: unknown): value is OrbitLayoutMode {
  return value === "" || value === "needs" || value === "order";
}

function sanitizePlace(raw: unknown): OrbitPlace | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<OrbitPlace>;
  if (
    typeof candidate.x !== "number" ||
    !Number.isFinite(candidate.x) ||
    typeof candidate.y !== "number" ||
    !Number.isFinite(candidate.y)
  ) {
    return null;
  }
  const t = typeof candidate.t === "number" && Number.isFinite(candidate.t) ? candidate.t : 0;
  return { x: round2(candidate.x), y: round2(candidate.y), t };
}

function sanitizeCluster(raw: unknown): OrbitCluster | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<OrbitCluster>;
  if (typeof candidate.id !== "string" || candidate.id.trim().length === 0) return null;
  if (!Array.isArray(candidate.spaces)) return null;
  const seen = new Set<string>();
  const spaces: Array<SpaceId> = [];
  for (const item of candidate.spaces) {
    if (typeof item !== "string" || item.length === 0 || isLooseId(item) || seen.has(item)) {
      continue;
    }
    seen.add(item);
    spaces.push(item as SpaceId);
  }
  if (!spaces.length) return null;
  const name =
    typeof candidate.name === "string" && candidate.name.trim().length > 0
      ? candidate.name.trim()
      : "Group";
  const atRaw = candidate.at;
  const at =
    atRaw &&
    typeof atRaw === "object" &&
    typeof atRaw.x === "number" &&
    Number.isFinite(atRaw.x) &&
    typeof atRaw.y === "number" &&
    Number.isFinite(atRaw.y)
      ? { x: round2(atRaw.x), y: round2(atRaw.y) }
      : undefined;
  const t =
    typeof candidate.t === "number" && Number.isFinite(candidate.t) ? candidate.t : undefined;
  return {
    id: candidate.id,
    name,
    spaces,
    ...(at !== undefined ? { at } : {}),
    ...(t !== undefined ? { t } : {}),
  };
}

// Run once per browser profile. A failed write must never remove the user's only copy.
function migrateOrbitLayout(
  storage: Storage,
  storageKey: string,
  knownSpaces?: ReadonlySet<SpaceId>,
): string | null {
  const original = storage.getItem("echo_orbit_layout_v1");
  if (!original) return null;
  const source: unknown = JSON.parse(original);
  if (!source || typeof source !== "object" || Array.isArray(source)) return null;
  const layout = source as Record<string, unknown>;
  const isSynthetic = (id: string) => id === "g-idle";
  const removeSynthetic = (value: unknown) => {
    if (!value || typeof value !== "object") return {};
    return Object.fromEntries(
      Object.entries(value)
        .filter(([scope]) => scope !== "cluster:g-idle" && scope !== "g-idle")
        .map(([scope, entries]) => [
          scope,
          Array.isArray(entries)
            ? entries.filter((id) => !isSynthetic(id))
            : Object.fromEntries(Object.entries(entries ?? {}).filter(([id]) => !isSynthetic(id))),
        ]),
    );
  };
  const clusters = Array.isArray(layout.clusters)
    ? layout.clusters.flatMap((entry: unknown) => {
        if (!entry || typeof entry !== "object") return [];
        const { projects, ...rest } = entry as Record<string, unknown>;
        if (rest.id === "g-idle") return [];
        return [{ ...rest, spaces: projects }];
      })
    : [];
  // The old layout was profile-wide. Do not consume it on an unrelated Master.
  if (knownSpaces) {
    const ids = new Set<string>();
    for (const cluster of clusters) {
      if (Array.isArray(cluster.spaces)) {
        for (const id of cluster.spaces) if (typeof id === "string") ids.add(id);
      }
    }
    for (const table of [layout.placesByScope, layout.orderByScope]) {
      if (!table || typeof table !== "object") continue;
      for (const entries of Object.values(table)) {
        if (!entries || typeof entries !== "object") continue;
        for (const id of Array.isArray(entries) ? entries : Object.keys(entries)) {
          if (typeof id === "string" && !id.startsWith("g-") && !isLooseId(id)) ids.add(id);
        }
      }
    }
    if (ids.size > 0 && !Array.from(knownSpaces).some((id) => ids.has(id))) return null;
  }
  const migrated = JSON.stringify({
    layoutMode: layout.layoutMode,
    clusters,
    placesByScope: removeSynthetic(layout.placesByScope),
    orderByScope: removeSynthetic(layout.orderByScope),
  });
  try {
    storage.setItem(storageKey, migrated);
    if (storage.getItem(storageKey) === migrated) storage.removeItem("echo_orbit_layout_v1");
  } catch {
    // Private storage may be read-only. Use the migrated in-memory layout this session.
  }
  return migrated;
}

// Scope keys only. A Space ID, group name or nested placement can contain any text.
function migrateRootScope(layout: Record<string, unknown>, storageKey: string): void {
  let changed = false;
  for (const table of [layout.placesByScope, layout.orderByScope]) {
    if (!table || typeof table !== "object" || !Object.hasOwn(table, "home")) continue;
    const scopes = table as Record<string, unknown>;
    scopes.root ??= scopes.home;
    delete scopes.home;
    changed = true;
  }
  if (!changed) return;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(layout));
  } catch {
    // Keep using the migrated layout in memory if this profile is read-only.
  }
}

function saveLayout(storageKey: string, state: PersistedOrbitLayout, verify = false): boolean {
  try {
    const { layoutMode, placesByScope, orderByScope, spaceOutline } = state;
    const raw = JSON.stringify({ layoutMode, placesByScope, orderByScope, spaceOutline });
    window.localStorage.setItem(storageKey, raw);
    // Only migration removes another source after saving. Ordinary drag
    // updates must not pay for a second synchronous storage operation.
    return !verify || window.localStorage.getItem(storageKey) === raw;
  } catch {
    return false;
  }
}

// Old sidebar and canvas layouts lived under different keys. Adopt only this
// Master's root Spaces and remove the old value only after a successful write.
function migrateGroups(
  key: string,
  layout: PersistedOrbitLayout,
  raw: unknown,
  knownSpaces?: ReadonlySet<SpaceId>,
): PersistedOrbitLayout {
  const hostId = decodeURIComponent(key.slice(orbitLayoutStorageKey("").length));
  const scope = JSON.stringify([hostId, null, "spaces"]);
  const storage = window.localStorage;
  let previous: Record<string, unknown> = {};
  try {
    const data: unknown = JSON.parse(storage.getItem(sidebarOutlineKey) ?? "{}");
    if (data && typeof data === "object" && !Array.isArray(data))
      previous = data as Record<string, unknown>;
  } catch {
    // A corrupt sidebar must not prevent recovery of a valid Orbit layout.
  }
  const sidebar = decodeOutline(previous[scope]);
  const clusters = Array.isArray(raw) ? raw.flatMap((entry) => sanitizeCluster(entry) ?? []) : [];
  const root = { ...layout.placesByScope.root };
  for (const cluster of clusters) {
    if (cluster.at) root[cluster.id] ??= { ...cluster.at, t: cluster.t ?? 0 };
  }
  let spaceOutline = mergeSpaceGroups(sidebar, clusters);
  // Orbit used to keep the visual order separately from cluster membership.
  // Include loose Spaces before ranking so a saved group can follow a loose Space.
  if (!sidebar.length) {
    if (knownSpaces && layout.orderByScope.root?.length) {
      spaceOutline = reconcileOutline(spaceOutline, [
        ...new Set([...leafIds(spaceOutline), ...knownSpaces]),
      ]);
    }
    for (const [level, order] of Object.entries(layout.orderByScope)) {
      spaceOutline = reorderSpaceUnits(spaceOutline, level, order);
    }
  }
  const next = {
    ...layout,
    ...(sidebar.length ? { orderByScope: spaceOrders(spaceOutline, layout.orderByScope) } : {}),
    ...(Object.keys(root).length ? { placesByScope: { ...layout.placesByScope, root } } : {}),
    spaceOutline,
  };
  if (
    (raw || spaceOutline.length) &&
    saveLayout(key, next, true) &&
    Object.hasOwn(previous, scope)
  ) {
    delete previous[scope];
    try {
      if (Object.keys(previous).length)
        storage.setItem(sidebarOutlineKey, JSON.stringify(previous));
      else storage.removeItem(sidebarOutlineKey);
    } catch {
      // The new copy takes precedence even if cleanup failed.
    }
  }
  return next;
}

export function readPersistedOrbitLayout(
  storageKey: string,
  knownSpaces?: ReadonlySet<SpaceId>,
): PersistedOrbitLayout {
  try {
    if (typeof window === "undefined") return DEFAULT_PERSISTED;
    const raw =
      window.localStorage.getItem(storageKey) ??
      migrateOrbitLayout(window.localStorage, storageKey, knownSpaces);
    const parsed: unknown = JSON.parse(raw ?? "{}");
    if (!parsed || typeof parsed !== "object") return DEFAULT_PERSISTED;
    const obj = parsed as Record<string, unknown>;
    migrateRootScope(obj, storageKey);
    const placesByScope: Record<string, Record<string, OrbitPlace>> = {};
    if (obj.placesByScope && typeof obj.placesByScope === "object") {
      for (const [scope, entries] of Object.entries(obj.placesByScope)) {
        if (!entries || typeof entries !== "object") continue;
        const cleanScope: Record<string, OrbitPlace> = {};
        for (const [id, place] of Object.entries(entries)) {
          const clean = sanitizePlace(place);
          if (clean) cleanScope[id] = clean;
        }
        placesByScope[scope] = cleanScope;
      }
    }
    const orderByScope: Record<string, string[]> = {};
    if (obj.orderByScope && typeof obj.orderByScope === "object") {
      for (const [scope, list] of Object.entries(obj.orderByScope)) {
        if (Array.isArray(list))
          orderByScope[scope] = list.filter((id): id is string => typeof id === "string");
      }
    }
    const layout = {
      layoutMode: isValidLayoutMode(obj.layoutMode) ? obj.layoutMode : DEFAULT_PERSISTED.layoutMode,
      placesByScope,
      orderByScope,
      spaceOutline: filterOutline(decodeOutline(obj.spaceOutline), (id) => !isLooseId(id)),
    };
    return Array.isArray(obj.spaceOutline)
      ? layout
      : migrateGroups(storageKey, layout, obj.clusters, knownSpaces);
  } catch {
    return DEFAULT_PERSISTED;
  }
}

function nextClusterId(existing: ReadonlyArray<OrbitCluster>): string {
  const existingIds = new Set(existing.map((c) => c.id));
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    clusterIdNonce += 1;
    const candidate = `g-${Date.now().toString(36)}-${clusterIdNonce.toString(36)}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function nextClusterDefaultName(existing: ReadonlyArray<OrbitCluster>): string {
  const names = new Set(existing.map((c) => c.name.toLowerCase()));
  let n = existing.length + 1;
  while (names.has(`group ${n}`)) {
    n += 1;
  }
  return `Group ${n}`;
}

interface CreateClusterOptions {
  readonly name?: string | undefined;
  readonly at?: OrbitWorldPoint | undefined;
  readonly scope?: string | undefined;
}

export interface OrbitLayoutState extends PersistedOrbitLayout {
  readonly clusters: readonly OrbitCluster[];
  readonly setSpaceOutline: (tree: Outline, expected?: Outline) => void;
  readonly dissolveCluster: (clusterId: string) => void;
  readonly setLayoutMode: (mode: OrbitLayoutMode) => void;
  readonly setPlace: (scope: string, unitId: string, place: OrbitPlace | OrbitWorldPoint) => void;
  readonly snapshotPlaces: (
    scope: string,
    entries: ReadonlyArray<{ readonly id: string; readonly world: OrbitWorldPoint }>,
  ) => void;
  readonly clearPlaces: (scope?: string) => void;
  readonly setOrder: (scope: string, order: ReadonlyArray<string>) => void;
  readonly createCluster: (
    spaceIds: ReadonlyArray<SpaceId>,
    options?: CreateClusterOptions,
  ) => OrbitCluster | null;
  readonly addSpaceToCluster: (
    clusterId: string,
    spaceId: SpaceId,
    beforeSpaceId?: SpaceId,
  ) => void;
  readonly removeSpaceFromCluster: (
    clusterId: string,
    spaceId: SpaceId,
    dropScope?: string,
    dropPlace?: OrbitWorldPoint,
  ) => void;
  readonly renameCluster: (clusterId: string, name: string) => void;
  readonly moveCluster: (clusterId: string, at: OrbitWorldPoint, scope?: string) => void;
  readonly pruneClusters: (
    validSpaceIds: ReadonlySet<SpaceId> | ReadonlyArray<SpaceId>,
    pins?: ReadonlySet<string>,
  ) => void;
  readonly reload: () => void;
  readonly resetAll: () => void;
}

export function createOrbitLayoutStore(hostId: string | null, knownSpaces?: ReadonlySet<SpaceId>) {
  const key = hostId ? orbitLayoutStorageKey(hostId) : null;
  const initial = key ? readPersistedOrbitLayout(key, knownSpaces) : DEFAULT_PERSISTED;
  let known = knownSpaces;
  let pinned: ReadonlySet<string> | undefined;
  return createStore<OrbitLayoutState>((set, get) => {
    const update = (patch: Partial<PersistedOrbitLayout>) => {
      const current = get();
      const next = { ...current, ...patch };
      if (key) saveLayout(key, next);
      const clusters =
        patch.spaceOutline || patch.placesByScope
          ? spaceClusters(next.spaceOutline, next.placesByScope)
          : current.clusters;
      set({ ...patch, clusters });
    };
    const fullTree = (extra: readonly SpaceId[] = []) => {
      const saved = get().spaceOutline;
      const ids = new Set<string>(known ?? leafIds(saved));
      for (const id of extra) ids.add(id);
      return reconcileOutline(saved, [...ids], pinned);
    };
    function commit(tree: Outline, places = get().placesByScope, orders = get().orderByScope) {
      const spaceOutline =
        pinned?.size && tree.length ? reconcileOutline(tree, leafIds(tree), pinned) : tree;
      const remaining = new Set(spaceClusters(spaceOutline, places).map((c) => c.id));
      for (const old of get().clusters) {
        if (remaining.has(old.id)) continue;
        const scope = old.parentId ? clusterScope(old.parentId) : "root";
        const copy = { ...places };
        delete copy[clusterScope(old.id)];
        if (copy[scope]?.[old.id]) {
          const local = { ...copy[scope] };
          delete local[old.id];
          copy[scope] = local;
        }
        places = copy;
      }
      update({
        spaceOutline,
        placesByScope: places,
        orderByScope: spaceOrders(spaceOutline, orders),
      });
    }
    function withPlace(scope: string, id: string, point: OrbitWorldPoint | OrbitPlace) {
      const places = get().placesByScope;
      const place = sanitizePlace({ ...point, t: "t" in point ? point.t : Date.now() });
      return place ? { ...places, [scope]: { ...places[scope], [id]: place } } : places;
    }
    return {
      ...initial,
      clusters: spaceClusters(initial.spaceOutline, initial.placesByScope),
      reload: () => {
        if (!key) return;
        const data = readPersistedOrbitLayout(key, known);
        set({ ...data, clusters: spaceClusters(data.spaceOutline, data.placesByScope) });
      },
      setSpaceOutline: (tree, expected) => {
        if (expected && get().spaceOutline !== expected) return;
        commit(tree);
      },
      setLayoutMode: (layoutMode) => update({ layoutMode }),
      setPlace: (scope, unitId, place) =>
        update({ placesByScope: withPlace(scope, unitId, place) }),
      snapshotPlaces: (scope, entries) => {
        const places = get().placesByScope;
        const local = { ...places[scope] };
        let changed = false;
        for (const { id, world } of entries) {
          if (!id || local[id]) continue;
          const place = sanitizePlace({ ...world, t: 0 });
          if (!place) continue;
          local[id] = place;
          changed = true;
        }
        if (changed) update({ placesByScope: { ...places, [scope]: local } });
      },
      clearPlaces: (scope) => {
        const placesByScope = { ...get().placesByScope };
        const orderByScope = { ...get().orderByScope };
        if (scope === undefined) return update({ placesByScope: {}, orderByScope: {} });
        delete placesByScope[scope];
        delete orderByScope[scope];
        update({ placesByScope, orderByScope });
      },
      setOrder: (scope, order) => {
        const tree = fullTree();
        const orderByScope = { ...get().orderByScope, [scope]: order };
        if (!tree.length) return update({ orderByScope });
        commit(reorderSpaceUnits(tree, scope, order), get().placesByScope, orderByScope);
      },
      createCluster: (ids, options) => {
        const unique = [...new Set(ids)];
        if (!unique.length || unique.some((id) => !id || isLooseId(id))) return null;
        const scope = options?.scope ?? "root";
        const tree = fullTree(unique);
        if (scope !== "root") {
          const parent = locate(tree, spaceGroupKey(scope.slice("cluster:".length)));
          if (!parent || parent.depth + 2 > groupDepthLimit) return null;
        }
        const id = nextClusterId(get().clusters);
        const name = options?.name?.trim().slice(0, 80) || nextClusterDefaultName(get().clusters);
        const group: SidebarGroup = {
          id: spaceGroupKey(id),
          name,
          children: unique,
          collapsed: false,
        };
        commit(
          putSpaceUnit(tree, scope, group),
          options?.at ? withPlace(scope, id, options.at) : undefined,
        );
        return get().clusters.find((cluster) => cluster.id === id) ?? null;
      },
      addSpaceToCluster: (id, spaceId, beforeSpaceId) => {
        if (!spaceId || isLooseId(spaceId)) return;
        const target = get().clusters.find((c) => c.id === id);
        if (!target) return;
        const tree = fullTree([spaceId]);
        const scope = target.parentId ? clusterScope(target.parentId) : "root";
        const place = get().placesByScope[scope]?.[id];
        const positions = place ? withPlace(scope, id, { ...place, t: Date.now() }) : undefined;
        commit(putSpaceUnit(tree, clusterScope(id), spaceId, beforeSpaceId), positions);
      },
      removeSpaceFromCluster: (id, spaceId, scope, point) => {
        const tree = fullTree();
        const next = removeGroupedSpace(tree, id, spaceId);
        if (next !== tree)
          commit(next, scope && point ? withPlace(scope, spaceId, point) : undefined);
      },
      renameCluster: (id, title) => {
        const name = title.trim().slice(0, 80);
        if (!name) return;
        commit(
          replaceEntry(fullTree(), spaceGroupKey(id), (group) =>
            typeof group === "string" ? [group] : [{ ...group, name }],
          ),
        );
      },
      dissolveCluster: (id) => {
        commit(
          replaceEntry(fullTree(), spaceGroupKey(id), (group) =>
            typeof group === "string" ? [group] : group.children,
          ),
        );
      },
      moveCluster: (id, at, scope = "root") => {
        if (get().clusters.some((c) => c.id === id))
          update({ placesByScope: withPlace(scope, id, at) });
      },
      pruneClusters: (validIds, pins) => {
        const valid = new Set(validIds);
        if (!valid.size) return;
        known = valid;
        pinned = pins;
        const saved = get().spaceOutline;
        if (!saved.length) return;
        const tree = reconcileOutline(saved, [...valid], pins);
        if (JSON.stringify(tree) !== JSON.stringify(saved)) commit(tree);
      },
      resetAll: () => update(DEFAULT_PERSISTED),
    };
  });
}

// Share the layout even when Orbit is not mounted. Never adopt another Master's
// browser data while the initial snapshot is still loading.
export function useWorkspaceLayout(hostId: string | null, state: EchoClientState) {
  const owner = state.hydrated ? hostId : null;
  const [layout, setLayout] = useState(() => ({
    owner,
    store: createOrbitLayoutStore(owner, new Set(state.spaces.keys())),
  }));
  if (layout.owner !== owner) {
    setLayout({ owner, store: createOrbitLayoutStore(owner, new Set(state.spaces.keys())) });
  }
  const { store } = layout;
  useEffect(() => {
    if (!owner) return;
    const key = orbitLayoutStorageKey(owner);
    const refresh = (event: StorageEvent) => {
      if (event.key === key || event.key === null) store.getState().reload();
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [owner, store]);
  useEffect(() => {
    if (!owner) return;
    const active = selectActiveSpaces(state);
    const known = new Set([...active.map((s) => s.id), ...state.spaces.keys()]);
    const pins = new Set(active.filter((s) => s.pinned).map((s) => String(s.id)));
    store.getState().pruneClusters(known, pins);
  }, [owner, store, state]);
  return store;
}
