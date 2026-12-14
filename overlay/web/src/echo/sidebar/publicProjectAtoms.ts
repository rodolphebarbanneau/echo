import { Atom } from "effect/reactivity";
import { internalProjectKeys, isInternalProject, publicThreads } from "./internalProjects";

/** Filter discovery lists only. The native store owns individual project and thread lookups. */
export function publicProjectAtoms<
  Project extends Parameters<typeof isInternalProject>[0] & {
    readonly environmentId: string;
    readonly id: string;
  },
  Thread extends { readonly environmentId: string; readonly projectId: string },
>(
  projects: Atom.Atom<readonly Project[]>,
  shells: {
    readonly visibleThreadShellsAtom: Atom.Atom<readonly Thread[]>;
    readonly quietThreadShellsAtom: Atom.Atom<readonly Thread[]>;
  },
) {
  const hidden = Atom.make((get) => internalProjectKeys(get(projects)));
  const visible = (source: Atom.Atom<readonly Thread[]>) =>
    Atom.make((get) => publicThreads(get(source), get(hidden)));
  return {
    publicProjectsAtom: Atom.make((get) =>
      get(projects).filter((project) => !isInternalProject(project)),
    ),
    publicThreadsAtom: visible(shells.visibleThreadShellsAtom),
    quietPublicThreadsAtom: visible(shells.quietThreadShellsAtom),
  };
}
