import type { SpaceId } from "@echo/contracts";
import { createContext, useContext } from "react";
import { createStore, useStore } from "zustand";
import {
  ORBIT_LOOSE_SPACE_ID,
  type OrbitCluster,
  type OrbitLayoutMode,
  type OrbitPlace,
  type OrbitWorldPoint,
} from "../orbit/orbitTypes";

export function orbitLayoutStorageKey(masterId: string): string {
  return "echo_orbit_layout_v2:" + encodeURIComponent(masterId);
}

interface PersistedOrbitLayout {
  readonly layoutMode: OrbitLayoutMode;
  readonly placesByScope: Readonly<Record<string, Readonly<Record<string, OrbitPlace>>>>;
  readonly orderByScope: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly clusters: ReadonlyArray<OrbitCluster>;
}

const DEFAULT_PERSISTED: PersistedOrbitLayout = {
  layoutMode: "",
  placesByScope: {},
  orderByScope: {},
  clusters: [],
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
  if (spaces.length < 2) return null;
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
    storage.removeItem("echo_orbit_layout_v1");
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

export function readPersistedOrbitLayout(
  storageKey: string,
  knownSpaces?: ReadonlySet<SpaceId>,
): PersistedOrbitLayout {
  try {
    if (typeof window === "undefined") return DEFAULT_PERSISTED;
    const raw =
      window.localStorage?.getItem(storageKey) ??
      migrateOrbitLayout(window.localStorage, storageKey, knownSpaces);
    if (!raw) return DEFAULT_PERSISTED;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return DEFAULT_PERSISTED;
    const obj = parsed as Record<string, unknown>;
    migrateRootScope(obj, storageKey);

    const layoutMode: OrbitLayoutMode = isValidLayoutMode(obj.layoutMode) ? obj.layoutMode : "";

    const placesByScope: Record<string, Record<string, OrbitPlace>> = {};
    if (obj.placesByScope && typeof obj.placesByScope === "object") {
      for (const [scope, scopePlaces] of Object.entries(
        obj.placesByScope as Record<string, unknown>,
      )) {
        if (!scopePlaces || typeof scopePlaces !== "object") continue;
        const cleanScope: Record<string, OrbitPlace> = {};
        for (const [unitId, place] of Object.entries(scopePlaces as Record<string, unknown>)) {
          const valid = sanitizePlace(place);
          if (valid) cleanScope[unitId] = valid;
        }
        placesByScope[scope] = cleanScope;
      }
    }

    const orderByScope: Record<string, ReadonlyArray<string>> = {};
    if (obj.orderByScope && typeof obj.orderByScope === "object") {
      for (const [scope, list] of Object.entries(obj.orderByScope as Record<string, unknown>)) {
        if (!Array.isArray(list)) continue;
        orderByScope[scope] = list.filter((item): item is string => typeof item === "string");
      }
    }

    const clusters: Array<OrbitCluster> = [];
    if (Array.isArray(obj.clusters)) {
      for (const rawCluster of obj.clusters) {
        const clean = sanitizeCluster(rawCluster);
        if (clean) clusters.push(clean);
      }
    }

    return { layoutMode, placesByScope, orderByScope, clusters };
  } catch {
    return DEFAULT_PERSISTED;
  }
}

function saveLayout(storageKey: string, state: PersistedOrbitLayout): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage?.setItem(
      storageKey,
      JSON.stringify({
        layoutMode: state.layoutMode,
        placesByScope: state.placesByScope,
        orderByScope: state.orderByScope,
        clusters: state.clusters,
      }),
    );
  } catch {
    // Ignore storage quota / privacy mode errors.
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

function stripSpacesFromClusters(
  clusters: ReadonlyArray<OrbitCluster>,
  removeIds: ReadonlySet<SpaceId>,
  placesByScope: Readonly<Record<string, Readonly<Record<string, OrbitPlace>>>>,
  excludeClusterId?: string,
): {
  readonly clusters: ReadonlyArray<OrbitCluster>;
  readonly placesByScope: Readonly<Record<string, Readonly<Record<string, OrbitPlace>>>>;
} {
  let nextPlaces = placesByScope;
  const nextClusters: Array<OrbitCluster> = [];

  for (const cluster of clusters) {
    if (cluster.id === excludeClusterId) {
      nextClusters.push(cluster);
      continue;
    }
    const remaining = cluster.spaces.filter((id) => !removeIds.has(id));
    if (remaining.length === cluster.spaces.length) {
      nextClusters.push(cluster);
      continue;
    }
    if (remaining.length >= 2) {
      nextClusters.push({ ...cluster, spaces: remaining });
    } else {
      // Auto-dissolve cluster with < 2 members; transfer anchor to sole remaining survivor.
      const survivorId = remaining[0];
      nextPlaces = transferDissolvedClusterPlace(nextPlaces, cluster, survivorId);
    }
  }

  return { clusters: nextClusters, placesByScope: nextPlaces };
}

function transferDissolvedClusterPlace(
  placesByScope: Readonly<Record<string, Readonly<Record<string, OrbitPlace>>>>,
  cluster: OrbitCluster,
  survivorId: SpaceId | undefined,
): Readonly<Record<string, Readonly<Record<string, OrbitPlace>>>> {
  const updated: Record<string, Readonly<Record<string, OrbitPlace>>> = { ...placesByScope };
  let transferred = false;

  for (const [scope, scopeMap] of Object.entries(placesByScope)) {
    const clusterPlace = scopeMap[cluster.id];
    if (!clusterPlace) continue;
    const nextScope: Record<string, OrbitPlace> = { ...scopeMap };
    delete nextScope[cluster.id];
    if (survivorId) {
      nextScope[survivorId] = { x: clusterPlace.x, y: clusterPlace.y, t: clusterPlace.t };
      transferred = true;
    }
    updated[scope] = nextScope;
  }

  if (survivorId && !transferred && cluster.at) {
    const rootScope: Record<string, OrbitPlace> = { ...updated.root };
    rootScope[survivorId] = {
      x: round2(cluster.at.x),
      y: round2(cluster.at.y),
      t: cluster.t ?? 0,
    };
    updated.root = rootScope;
  }

  return updated;
}

export interface CreateClusterOptions {
  readonly name?: string | undefined;
  readonly at?: OrbitWorldPoint | undefined;
  readonly scope?: string | undefined;
}

export interface OrbitLayoutState extends PersistedOrbitLayout {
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
    insertIndex?: number,
    scope?: string,
  ) => void;
  readonly removeSpaceFromCluster: (
    clusterId: string,
    spaceId: SpaceId,
    dropScope?: string,
    dropPlace?: OrbitWorldPoint,
  ) => void;
  readonly renameCluster: (clusterId: string, name: string) => void;
  readonly moveCluster: (clusterId: string, at: OrbitWorldPoint, scope?: string) => void;
  readonly pruneClusters: (validSpaceIds: ReadonlySet<SpaceId> | ReadonlyArray<SpaceId>) => void;
  readonly resetAll: () => void;
}

export function createOrbitLayoutStore(
  masterId: string | null,
  knownSpaces?: ReadonlySet<SpaceId>,
) {
  const key = masterId ? orbitLayoutStorageKey(masterId) : null;
  const initial = key ? readPersistedOrbitLayout(key, knownSpaces) : DEFAULT_PERSISTED;
  const persistOrbitLayout = (layout: PersistedOrbitLayout) => {
    if (key) saveLayout(key, layout);
  };
  return createStore<OrbitLayoutState>((set, get) => ({
    layoutMode: initial.layoutMode,
    placesByScope: initial.placesByScope,
    orderByScope: initial.orderByScope,
    clusters: initial.clusters,

    setLayoutMode: (layoutMode) => {
      set((s) => {
        const next: PersistedOrbitLayout = {
          layoutMode,
          placesByScope: s.placesByScope,
          orderByScope: s.orderByScope,
          clusters: s.clusters,
        };
        persistOrbitLayout(next);
        return { layoutMode };
      });
    },

    setPlace: (scope, unitId, place) => {
      const t = "t" in place && typeof place.t === "number" ? place.t : Date.now();
      const clean: OrbitPlace = {
        x: round2(place.x),
        y: round2(place.y),
        t,
      };
      set((s) => {
        const scopeMap: Record<string, OrbitPlace> = {
          ...s.placesByScope[scope],
          [unitId]: clean,
        };
        const placesByScope = {
          ...s.placesByScope,
          [scope]: scopeMap,
        };
        persistOrbitLayout({
          layoutMode: s.layoutMode,
          placesByScope,
          orderByScope: s.orderByScope,
          clusters: s.clusters,
        });
        return { placesByScope };
      });
    },

    snapshotPlaces: (scope, entries) => {
      if (entries.length === 0) return;
      set((s) => {
        const existingScope = s.placesByScope[scope] ?? {};
        let changed = false;
        const nextScope: Record<string, OrbitPlace> = { ...existingScope };
        for (const entry of entries) {
          if (!entry.id || existingScope[entry.id] !== undefined) continue;
          if (!Number.isFinite(entry.world.x) || !Number.isFinite(entry.world.y)) continue;
          nextScope[entry.id] = {
            x: round2(entry.world.x),
            y: round2(entry.world.y),
            t: 0,
          };
          changed = true;
        }
        if (!changed) return s;
        const placesByScope = {
          ...s.placesByScope,
          [scope]: nextScope,
        };
        persistOrbitLayout({
          layoutMode: s.layoutMode,
          placesByScope,
          orderByScope: s.orderByScope,
          clusters: s.clusters,
        });
        return { placesByScope };
      });
    },

    clearPlaces: (scope) => {
      set((s) => {
        let placesByScope: Readonly<Record<string, Readonly<Record<string, OrbitPlace>>>>;
        let orderByScope: Readonly<Record<string, ReadonlyArray<string>>>;
        if (scope === undefined) {
          placesByScope = {};
          orderByScope = {};
        } else {
          const nextPlaces = { ...s.placesByScope };
          delete nextPlaces[scope];
          const nextOrders = { ...s.orderByScope };
          delete nextOrders[scope];
          placesByScope = nextPlaces;
          orderByScope = nextOrders;
        }
        const shouldResetClusterAnchors = scope === undefined || scope === "root";
        const clusters: ReadonlyArray<OrbitCluster> = shouldResetClusterAnchors
          ? s.clusters.map((c) => ({
              id: c.id,
              name: c.name,
              spaces: c.spaces,
            }))
          : s.clusters;
        persistOrbitLayout({
          layoutMode: s.layoutMode,
          placesByScope,
          orderByScope,
          clusters,
        });
        return { placesByScope, orderByScope, clusters };
      });
    },

    setOrder: (scope, order) => {
      set((s) => {
        const orderByScope = {
          ...s.orderByScope,
          [scope]: [...order],
        };
        persistOrbitLayout({
          layoutMode: s.layoutMode,
          placesByScope: s.placesByScope,
          orderByScope,
          clusters: s.clusters,
        });
        return { orderByScope };
      });
    },

    createCluster: (spaceIds, options) => {
      const unique: Array<SpaceId> = [];
      const seen = new Set<string>();
      for (const id of spaceIds) {
        if (!id || isLooseId(id) || seen.has(id)) continue;
        seen.add(id);
        unique.push(id);
      }
      if (unique.length < 2) return null;

      const current = get();
      const removeSet = new Set<SpaceId>(unique);
      const stripped = stripSpacesFromClusters(current.clusters, removeSet, current.placesByScope);

      const now = Date.now();
      const id = nextClusterId(stripped.clusters);
      const name =
        options?.name && options.name.trim().length > 0
          ? options.name.trim()
          : nextClusterDefaultName(stripped.clusters);
      const at = options?.at ? { x: round2(options.at.x), y: round2(options.at.y) } : undefined;
      const created: OrbitCluster = {
        id,
        name,
        spaces: unique,
        ...(at !== undefined ? { at } : {}),
        t: now,
      };

      let placesByScope = stripped.placesByScope;
      if (at !== undefined) {
        const scope = options?.scope ?? "root";
        placesByScope = {
          ...placesByScope,
          [scope]: {
            ...placesByScope[scope],
            [id]: { x: at.x, y: at.y, t: now },
          },
        };
      }

      const clusters = [...stripped.clusters, created];
      persistOrbitLayout({
        layoutMode: current.layoutMode,
        placesByScope,
        orderByScope: current.orderByScope,
        clusters,
      });
      set({ clusters, placesByScope });
      return created;
    },

    addSpaceToCluster: (clusterId, spaceId, insertIndex, scope = "root") => {
      if (!spaceId || isLooseId(spaceId)) return;
      set((s) => {
        const targetCluster = s.clusters.find((c) => c.id === clusterId);
        if (!targetCluster) return s;

        const stripped = stripSpacesFromClusters(
          s.clusters,
          new Set<SpaceId>([spaceId]),
          s.placesByScope,
          clusterId,
        );

        const now = Date.now();
        const clusters = stripped.clusters.map((cluster) => {
          if (cluster.id !== clusterId) return cluster;
          const without = cluster.spaces.filter((id) => id !== spaceId);
          const idx =
            insertIndex === undefined
              ? without.length
              : Math.max(0, Math.min(without.length, insertIndex));
          const nextSpaces = [...without];
          nextSpaces.splice(idx, 0, spaceId);
          return {
            ...cluster,
            spaces: nextSpaces,
            t: now,
          };
        });

        let placesByScope = stripped.placesByScope;
        const existingPlace = placesByScope[scope]?.[clusterId];
        if (existingPlace) {
          placesByScope = {
            ...placesByScope,
            [scope]: {
              ...placesByScope[scope],
              [clusterId]: { ...existingPlace, t: now },
            },
          };
        } else if (targetCluster.at) {
          placesByScope = {
            ...placesByScope,
            [scope]: {
              ...placesByScope[scope],
              [clusterId]: {
                x: round2(targetCluster.at.x),
                y: round2(targetCluster.at.y),
                t: now,
              },
            },
          };
        }

        persistOrbitLayout({
          layoutMode: s.layoutMode,
          placesByScope,
          orderByScope: s.orderByScope,
          clusters,
        });
        return { clusters, placesByScope };
      });
    },

    removeSpaceFromCluster: (clusterId, spaceId, dropScope, dropPlace) => {
      set((s) => {
        const target = s.clusters.find((c) => c.id === clusterId);
        if (!target || !target.spaces.includes(spaceId)) return s;

        const remaining = target.spaces.filter((id) => id !== spaceId);
        const now = Date.now();
        let placesByScope: Readonly<Record<string, Readonly<Record<string, OrbitPlace>>>> =
          s.placesByScope;

        if (dropScope && dropPlace) {
          placesByScope = {
            ...placesByScope,
            [dropScope]: {
              ...placesByScope[dropScope],
              [spaceId]: {
                x: round2(dropPlace.x),
                y: round2(dropPlace.y),
                t: now,
              },
            },
          };
        }

        let clusters: ReadonlyArray<OrbitCluster>;
        if (remaining.length < 2) {
          const survivorId = remaining[0];
          placesByScope = transferDissolvedClusterPlace(placesByScope, target, survivorId);
          clusters = s.clusters.filter((c) => c.id !== clusterId);
        } else {
          clusters = s.clusters.map((c) =>
            c.id === clusterId ? { ...c, spaces: remaining, t: now } : c,
          );
        }

        persistOrbitLayout({
          layoutMode: s.layoutMode,
          placesByScope,
          orderByScope: s.orderByScope,
          clusters,
        });
        return { clusters, placesByScope };
      });
    },

    renameCluster: (clusterId, name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      set((s) => {
        let changed = false;
        const clusters = s.clusters.map((c) => {
          if (c.id !== clusterId || c.name === trimmed) return c;
          changed = true;
          return { ...c, name: trimmed };
        });
        if (!changed) return s;
        persistOrbitLayout({
          layoutMode: s.layoutMode,
          placesByScope: s.placesByScope,
          orderByScope: s.orderByScope,
          clusters,
        });
        return { clusters };
      });
    },

    moveCluster: (clusterId, at, scope = "root") => {
      const cleanAt: OrbitWorldPoint = { x: round2(at.x), y: round2(at.y) };
      const now = Date.now();
      set((s) => {
        let found = false;
        const clusters = s.clusters.map((c) => {
          if (c.id !== clusterId) return c;
          found = true;
          return { ...c, at: cleanAt, t: now };
        });
        if (!found) return s;
        const placesByScope = {
          ...s.placesByScope,
          [scope]: {
            ...s.placesByScope[scope],
            [clusterId]: { x: cleanAt.x, y: cleanAt.y, t: now },
          },
        };
        persistOrbitLayout({
          layoutMode: s.layoutMode,
          placesByScope,
          orderByScope: s.orderByScope,
          clusters,
        });
        return { clusters, placesByScope };
      });
    },

    pruneClusters: (validSpaceIds) => {
      const validSet =
        validSpaceIds instanceof Set ? validSpaceIds : new Set<SpaceId>(validSpaceIds);
      // Keep saved clusters intact when validSpaceIds is empty (initial hydration or workspace switch).
      if (validSet.size === 0) return;
      set((s) => {
        let changed = false;
        let placesByScope = s.placesByScope;
        const nextClusters: Array<OrbitCluster> = [];

        for (const cluster of s.clusters) {
          const filtered = cluster.spaces.filter((id) => !isLooseId(id) && validSet.has(id));
          if (filtered.length !== cluster.spaces.length) {
            changed = true;
          }
          if (filtered.length >= 2) {
            nextClusters.push(
              filtered.length === cluster.spaces.length
                ? cluster
                : { ...cluster, spaces: filtered },
            );
          } else {
            changed = true;
            placesByScope = transferDissolvedClusterPlace(placesByScope, cluster, filtered[0]);
          }
        }

        if (!changed) return s;
        persistOrbitLayout({
          layoutMode: s.layoutMode,
          placesByScope,
          orderByScope: s.orderByScope,
          clusters: nextClusters,
        });
        return { clusters: nextClusters, placesByScope };
      });
    },

    resetAll: () => {
      persistOrbitLayout(DEFAULT_PERSISTED);
      set({
        layoutMode: "",
        placesByScope: {},
        orderByScope: {},
        clusters: [],
      });
    },
  }));
}

export const OrbitLayoutContext = createContext<ReturnType<typeof createOrbitLayoutStore> | null>(
  null,
);

export function useOrbitLayoutStore<T>(select: (state: OrbitLayoutState) => T): T {
  const store = useContext(OrbitLayoutContext);
  if (!store) throw new Error("Orbit layout requires a Master context.");
  return useStore(store, select);
}
