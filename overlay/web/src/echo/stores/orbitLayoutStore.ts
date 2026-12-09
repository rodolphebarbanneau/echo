import type { EchoProjectId } from "@echo/contracts";
import { create } from "zustand";
import {
  ORBIT_LOOSE_PROJECT_ID,
  type OrbitCluster,
  type OrbitLayoutMode,
  type OrbitPlace,
  type OrbitWorldPoint,
} from "../orbit/orbitTypes";

export const ORBIT_LAYOUT_STORAGE_KEY = "echo_orbit_layout_v1";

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
  return id === ORBIT_LOOSE_PROJECT_ID;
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
  if (!Array.isArray(candidate.projects)) return null;
  const seen = new Set<string>();
  const projects: Array<EchoProjectId> = [];
  for (const item of candidate.projects) {
    if (typeof item !== "string" || item.length === 0 || isLooseId(item) || seen.has(item)) {
      continue;
    }
    seen.add(item);
    projects.push(item as EchoProjectId);
  }
  if (projects.length < 2) return null;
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
  const t = typeof candidate.t === "number" && Number.isFinite(candidate.t) ? candidate.t : undefined;
  return {
    id: candidate.id,
    name,
    projects,
    ...(at !== undefined ? { at } : {}),
    ...(t !== undefined ? { t } : {}),
  };
}

export function readPersistedOrbitLayout(
  storageKey = ORBIT_LAYOUT_STORAGE_KEY,
): PersistedOrbitLayout {
  try {
    if (typeof window === "undefined") return DEFAULT_PERSISTED;
    const raw = window.localStorage?.getItem(storageKey);
    if (!raw) return DEFAULT_PERSISTED;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return DEFAULT_PERSISTED;
    const obj = parsed as Record<string, unknown>;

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

function persistOrbitLayout(state: PersistedOrbitLayout): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage?.setItem(
      ORBIT_LAYOUT_STORAGE_KEY,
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

function stripProjectsFromClusters(
  clusters: ReadonlyArray<OrbitCluster>,
  removeIds: ReadonlySet<EchoProjectId>,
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
    const remaining = cluster.projects.filter((id) => !removeIds.has(id));
    if (remaining.length === cluster.projects.length) {
      nextClusters.push(cluster);
      continue;
    }
    if (remaining.length >= 2) {
      nextClusters.push({ ...cluster, projects: remaining });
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
  survivorId: EchoProjectId | undefined,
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
    const homeScope: Record<string, OrbitPlace> = { ...updated.home };
    homeScope[survivorId] = {
      x: round2(cluster.at.x),
      y: round2(cluster.at.y),
      t: cluster.t ?? 0,
    };
    updated.home = homeScope;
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
    projectIds: ReadonlyArray<EchoProjectId>,
    options?: CreateClusterOptions,
  ) => OrbitCluster | null;
  readonly addProjectToCluster: (
    clusterId: string,
    projectId: EchoProjectId,
    insertIndex?: number,
    scope?: string,
  ) => void;
  readonly removeProjectFromCluster: (
    clusterId: string,
    projectId: EchoProjectId,
    dropScope?: string,
    dropPlace?: OrbitWorldPoint,
  ) => void;
  readonly renameCluster: (clusterId: string, name: string) => void;
  readonly moveCluster: (clusterId: string, at: OrbitWorldPoint, scope?: string) => void;
  readonly pruneClusters: (
    validProjectIds: ReadonlySet<EchoProjectId> | ReadonlyArray<EchoProjectId>,
  ) => void;
  readonly resetAll: () => void;
}

const initial = readPersistedOrbitLayout();

export const useOrbitLayoutStore = create<OrbitLayoutState>((set, get) => ({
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
      const shouldResetClusterAnchors = scope === undefined || scope === "home";
      const clusters: ReadonlyArray<OrbitCluster> = shouldResetClusterAnchors
        ? s.clusters.map((c) => ({
            id: c.id,
            name: c.name,
            projects: c.projects,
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

  createCluster: (projectIds, options) => {
    const unique: Array<EchoProjectId> = [];
    const seen = new Set<string>();
    for (const id of projectIds) {
      if (!id || isLooseId(id) || seen.has(id)) continue;
      seen.add(id);
      unique.push(id);
    }
    if (unique.length < 2) return null;

    const current = get();
    const removeSet = new Set<EchoProjectId>(unique);
    const stripped = stripProjectsFromClusters(
      current.clusters,
      removeSet,
      current.placesByScope,
    );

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
      projects: unique,
      ...(at !== undefined ? { at } : {}),
      t: now,
    };

    let placesByScope = stripped.placesByScope;
    if (at !== undefined) {
      const scope = options?.scope ?? "home";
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

  addProjectToCluster: (clusterId, projectId, insertIndex, scope = "home") => {
    if (!projectId || isLooseId(projectId)) return;
    set((s) => {
      const targetCluster = s.clusters.find((c) => c.id === clusterId);
      if (!targetCluster) return s;

      const stripped = stripProjectsFromClusters(
        s.clusters,
        new Set<EchoProjectId>([projectId]),
        s.placesByScope,
        clusterId,
      );

      const now = Date.now();
      const clusters = stripped.clusters.map((cluster) => {
        if (cluster.id !== clusterId) return cluster;
        const without = cluster.projects.filter((id) => id !== projectId);
        const idx =
          insertIndex === undefined
            ? without.length
            : Math.max(0, Math.min(without.length, insertIndex));
        const nextProjects = [...without];
        nextProjects.splice(idx, 0, projectId);
        return {
          ...cluster,
          projects: nextProjects,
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

  removeProjectFromCluster: (clusterId, projectId, dropScope, dropPlace) => {
    set((s) => {
      const target = s.clusters.find((c) => c.id === clusterId);
      if (!target || !target.projects.includes(projectId)) return s;

      const remaining = target.projects.filter((id) => id !== projectId);
      const now = Date.now();
      let placesByScope: Readonly<Record<string, Readonly<Record<string, OrbitPlace>>>> =
        s.placesByScope;

      if (dropScope && dropPlace) {
        placesByScope = {
          ...placesByScope,
          [dropScope]: {
            ...placesByScope[dropScope],
            [projectId]: {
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
          c.id === clusterId ? { ...c, projects: remaining, t: now } : c,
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

  moveCluster: (clusterId, at, scope = "home") => {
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

  pruneClusters: (validProjectIds) => {
    const validSet =
      validProjectIds instanceof Set ? validProjectIds : new Set<EchoProjectId>(validProjectIds);
    // Keep saved clusters intact when validProjectIds is empty (initial hydration or workspace switch).
    if (validSet.size === 0) return;
    set((s) => {
      let changed = false;
      let placesByScope = s.placesByScope;
      const nextClusters: Array<OrbitCluster> = [];

      for (const cluster of s.clusters) {
        const filtered = cluster.projects.filter(
          (id) => !isLooseId(id) && validSet.has(id),
        );
        if (filtered.length !== cluster.projects.length) {
          changed = true;
        }
        if (filtered.length >= 2) {
          nextClusters.push(
            filtered.length === cluster.projects.length
              ? cluster
              : { ...cluster, projects: filtered },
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
