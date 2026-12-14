import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useReducedMotion } from "./useReducedMotion";
import type { OrbitCanvasProps, CanvasLayout } from "./useCanvasLayout";
import type { CanvasInteraction } from "./useCanvasInteraction";
import {
  type SpringRenderSnapshot,
  type OrbitSimState,
  snapshotAndSyncSim,
  stepOrStartSim,
  stopSimLoop,
  syncSimState,
  createInitialSimState,
} from "./canvasSimulation";
import { buildRestSnapshot, buildCanvasScene } from "./canvasScene";

export function useCanvasMotion(
  view: OrbitCanvasProps,
  layout: CanvasLayout,
  interaction: CanvasInteraction,
) {
  const { world, metrics } = view;
  const { laid } = layout;
  const { dragState } = interaction;
  const reducedMotion = useReducedMotion();
  const currentViewportKey = `${Math.round(metrics.W)}x${Math.round(metrics.H)}:${metrics.turn ? 1 : 0}`;

  // Spring physics simulation & pure-DOM orbiting dot refs (accessed ONLY in effects/rAF/handlers)
  const simRef = useRef<OrbitSimState | null>(null);
  const dotElRefs = useRef<Map<string, SVGCircleElement>>(new Map());
  const dotHitRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  // Immutable spring render snapshot (seeded from initial rest layout; stepped by rAF outside render)
  const [springSnapshot, setSpringSnapshot] = useState<SpringRenderSnapshot>(() =>
    buildRestSnapshot(currentViewportKey, laid, world, metrics),
  );

  const matchingSnapshot =
    !reducedMotion && springSnapshot.viewportKey === currentViewportKey ? springSnapshot : null;

  const scene = buildCanvasScene(view, layout, interaction, matchingSnapshot, reducedMotion);
  const { targetMembers, nextDotEntries } = scene;
  const publishSnapshot = () => {
    if (simRef.current) setSpringSnapshot(snapshotAndSyncSim(simRef.current));
  };
  const isDragActive = dragState?.active === true;

  // Sync physics simulation ref with render targets and drive auto-sleeping rAF outside render
  useLayoutEffect(() => {
    let sim = simRef.current;
    if (!sim) {
      sim = createInitialSimState(
        currentViewportKey,
        laid.frame,
        targetMembers,
        nextDotEntries,
        reducedMotion,
      );
      simRef.current = sim;
    } else {
      syncSimState(sim, {
        viewportKey: currentViewportKey,
        targetFrame: laid.frame,
        targetMembers,
        dots: nextDotEntries,
        reducedMotion,
        isDragActive,
      });
    }

    stepOrStartSim(
      sim,
      currentViewportKey,
      dotElRefs.current,
      dotHitRefs.current,
      setSpringSnapshot,
    );
  }, [
    laid.frame,
    targetMembers,
    nextDotEntries,
    currentViewportKey,
    reducedMotion,
    isDragActive,
    dotElRefs,
    dotHitRefs,
  ]);

  useEffect(
    () => () => {
      if (simRef.current) stopSimLoop(simRef.current);
    },
    [],
  );
  return { scene, publishSnapshot, dotElRefs, dotHitRefs };
}
