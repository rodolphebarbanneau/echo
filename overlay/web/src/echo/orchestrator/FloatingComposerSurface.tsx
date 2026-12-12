import { useLayoutEffect, useRef, type ComponentProps, type RefObject } from "react";

/** One opaque, bottom-anchored shell for Board, Orbit and Action composers. */
export function FloatingComposerSurface({
  expanded,
  orbit,
  hostRef: forwardedHostRef,
  children,
  ...props
}: ComponentProps<"div"> & {
  readonly expanded: boolean;
  readonly orbit: boolean;
  readonly hostRef?: RefObject<HTMLDivElement | null>;
}) {
  const localHostRef = useRef<HTMLDivElement>(null);
  const hostRef = forwardedHostRef ?? localHostRef;
  const contentRef = useRef<HTMLDivElement>(null);

  // Animate a single opaque shell. Only the inner content participates in measuring;
  // changing the outer height cannot feed back into the observer or shift the bottom anchor.
  useLayoutEffect(() => {
    const host = hostRef.current;
    const content = contentRef.current;
    if (!host || !content) return;
    const measure = () => {
      host.style.height = Math.max(44, content.offsetHeight) + "px";
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [hostRef]);

  return (
    <div
      {...props}
      ref={hostRef}
      data-echo-floating-composer=""
      onTransitionRun={(event) => {
        if (event.target === event.currentTarget && event.propertyName === "height")
          event.currentTarget.toggleAttribute("data-resizing", true);
      }}
      onTransitionEnd={(event) => {
        if (event.target === event.currentTarget && event.propertyName === "height")
          event.currentTarget.removeAttribute("data-resizing");
      }}
      onTransitionCancel={(event) => {
        if (event.target === event.currentTarget && event.propertyName === "height")
          event.currentTarget.removeAttribute("data-resizing");
      }}
      data-echo-floating-composer-state={expanded ? "expanded" : "collapsed"}
      data-orbit-composer={orbit ? "" : undefined}
      className="pointer-events-auto relative mx-auto w-full"
    >
      <div ref={contentRef} data-floating-content="">
        {children}
      </div>
    </div>
  );
}
