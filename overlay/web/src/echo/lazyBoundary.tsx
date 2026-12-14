import {
  createElement,
  lazy,
  Suspense,
  type ComponentProps,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode,
} from "react";

export interface LazyBoundaryOptions<P> {
  readonly fallback?: ReactNode;
  readonly renderFallback?: (props: P) => ReactNode;
  readonly preload?: (load: () => Promise<unknown>) => void;
  readonly trackRequired?: <T>(load: () => Promise<T>) => Promise<T>;
}

export type LazyBoundaryComponent<P extends object> = ComponentType<P> & {
  readonly preload: () => void;
};

/**
 * Isolates a heavy component behind a local `React.lazy` + `Suspense` boundary with a cached
 * load promise and `.preload()`, keeping ancestor shells mounted without unmount or focus loss.
 */
export function createLazyBoundary<T extends ComponentType<any>>(
  load: () => Promise<{ readonly default: T }>,
  options?: LazyBoundaryOptions<NoInfer<ComponentProps<T>>>,
): LazyBoundaryComponent<ComponentProps<T>> {
  let promise: Promise<{ readonly default: T }> | null = null;

  const loadOnce = (): Promise<{ readonly default: T }> => {
    if (promise === null) {
      promise = load().catch((error: unknown) => {
        promise = null;
        throw error;
      });
    }
    return promise;
  };

  const LazyComponent: LazyExoticComponent<T> = lazy(() =>
    options?.trackRequired ? options.trackRequired(loadOnce) : loadOnce(),
  );

  function LazyBoundary(props: ComponentProps<T>) {
    const fallback = options?.renderFallback
      ? options.renderFallback(props)
      : (options?.fallback ?? null);
    return <Suspense fallback={fallback}>{createElement(LazyComponent, props)}</Suspense>;
  }

  const preload = () => {
    if (options?.preload) {
      options.preload(loadOnce);
    } else {
      void loadOnce().catch(() => undefined);
    }
  };

  return Object.assign(LazyBoundary, { preload });
}
