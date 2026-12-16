// Native transport ACKs release backpressure before JPEG decoding. Only a
// supervised stream asks the canvas for evidence that an image was drawn.
const receipts = new WeakMap<ArrayBuffer, (context: CanvasRenderingContext2D) => void>();

function displayed(canvas: HTMLCanvasElement) {
  return (
    canvas.isConnected &&
    !canvas.ownerDocument.hidden &&
    !canvas.closest('[inert], [hidden], [aria-hidden="true"], [data-nested-dialog-open]') &&
    canvas.clientWidth > 0 &&
    canvas.clientHeight > 0 &&
    canvas.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false
  );
}

// A static page may never send another frame. Settings and other modals can
// leave the native browser mounted and the document visible behind them.
function watchDisplay(
  socket: WebSocket,
  canvas: HTMLCanvasElement,
  setCovered: (covered: boolean) => void,
) {
  const document = canvas.ownerDocument;
  const update = () => setCovered(!displayed(canvas));
  const resize = new ResizeObserver(update);
  resize.observe(canvas);
  const changes = new MutationObserver(update);
  for (let node: HTMLElement | null = canvas; node; node = node.parentElement) {
    changes.observe(node, {
      attributeFilter: [
        "inert",
        "hidden",
        "aria-hidden",
        "data-nested-dialog-open",
        "class",
        "style",
      ],
    });
  }
  document.addEventListener("visibilitychange", update);
  // An opening animation may still have zero opacity when its class changes.
  const settled = (event: Event) => {
    if (event.target instanceof Element && event.target.contains(canvas)) update();
  };
  document.addEventListener("transitionend", settled);
  document.addEventListener("animationend", settled);
  socket.addEventListener(
    "close",
    () => {
      resize.disconnect();
      changes.disconnect();
      document.removeEventListener("visibilitychange", update);
      document.removeEventListener("transitionend", settled);
      document.removeEventListener("animationend", settled);
      setCovered(false);
    },
    { once: true },
  );
  update();
}

export function trackEchoPaint(
  socket: WebSocket,
  activeGeneration: () => number | null,
  setCovered: (covered: boolean) => void,
) {
  let issued = 0;
  let watching = false;
  return (jpeg: ArrayBuffer) => {
    // Both endpoints count every nonempty image, including frames skipped
    // during pause or superseded by a faster frame before decoding.
    const sequence = ++issued;
    const generation = activeGeneration();
    if (generation === null) return;
    receipts.set(jpeg, (context) => {
      if (socket.readyState !== WebSocket.OPEN || activeGeneration() !== generation) return;
      const { canvas } = context;
      if (!watching) {
        watching = true;
        watchDisplay(socket, canvas, setCovered);
      }
      if (!displayed(canvas) || context.isContextLost?.()) return;
      socket.send(JSON.stringify({ type: "echoPainted", sequence }));
    });
  };
}

export function confirmEchoPaint(jpeg: ArrayBuffer, context: CanvasRenderingContext2D) {
  const confirm = receipts.get(jpeg);
  if (!confirm) return;
  receipts.delete(jpeg);
  confirm(context);
}
