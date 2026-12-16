import type { ScopedThreadRef } from "@echo/contracts";
import { ArrowUpRightIcon, MonitorIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState, type ComponentProps } from "react";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogPopup,
  DialogTitle,
  ServerBrowserSurface,
} from "../t3";
import type { PreviewState } from "./sharedBrowser";

type Tab = PreviewState["sessions"][string];
type Control = Parameters<NonNullable<ComponentProps<typeof ServerBrowserSurface>["onControl"]>>[0];

// Show the destination independently of the page, without exposing credentials or URL parameters.
function destination(tab: Tab) {
  if (tab.navStatus._tag === "Idle" || tab.navStatus.url === "about:blank") return "Blank tab";
  if (!URL.canParse(tab.navStatus.url)) return "Shared tab";
  const url = new URL(tab.navStatus.url);
  return url.protocol === "https:" || url.protocol === "http:" ? url.origin : "Shared tab";
}

// The native surface pauses its stream on document.hidden without dropping human control.
// Also handle a native modal covering the tab without unmounting the Action underneath it.
function useDisplayedViewer() {
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const [displayed, setDisplayed] = useState(false);
  useEffect(() => {
    if (!node) return;
    function update() {
      setDisplayed(
        !!node?.isConnected &&
          node.clientHeight > 0 &&
          node.clientWidth > 0 &&
          !node.closest(
            '[inert], [hidden], [aria-hidden="true"], [data-nested-dialog-open], [data-starting-style], [data-ending-style]',
          ),
      );
    }
    const resize = new ResizeObserver(update);
    resize.observe(node);
    const changes = new MutationObserver(update);
    for (let ancestor: HTMLElement | null = node; ancestor; ancestor = ancestor.parentElement) {
      changes.observe(ancestor, {
        attributeFilter: [
          "inert",
          "hidden",
          "aria-hidden",
          "data-nested-dialog-open",
          "data-starting-style",
          "data-ending-style",
        ],
      });
    }
    update();
    return () => {
      changes.disconnect();
      resize.disconnect();
    };
  }, [node]);
  return { container: setNode, displayed };
}

function guidance(frame: "waiting" | "shown" | "stalled", control: Control, turnEnded: boolean) {
  if (control && !control.canOperate)
    return "This viewer is read-only. Use a device with browser access.";
  if (control?.controller === "you")
    return "Choose Release control when you’re ready for the helper to continue.";
  if (control?.controller === "another-viewer")
    return "The other viewer must release control before the helper can continue.";
  if (frame === "stalled")
    return "No picture received. Reconnect to this tab or check the helper thread.";
  if (!control || frame === "waiting") return "Waiting for the helper’s browser to display…";
  if (turnEnded)
    return "The last turn ended. Open this tab in the helper thread to ask the helper to continue.";
  return "Keep this view open. To reply while watching, open this tab in the helper thread.";
}

function LiveViewer({
  target,
  tabId,
  turnEnded,
  reconnect,
  openInThread,
}: {
  target: ScopedThreadRef;
  tabId: string;
  turnEnded: boolean;
  reconnect: () => void;
  openInThread: () => void;
}) {
  const [frame, setFrame] = useState<"waiting" | "shown" | "stalled">("waiting");
  const [control, setControl] = useState<Control>(null);
  return (
    <>
      <ServerBrowserSurface
        environmentId={target.environmentId}
        threadId={target.threadId}
        tabId={tabId}
        visible
        className="min-h-0 flex-1"
        onFirstFrame={() => setFrame("shown")}
        onNoFrames={() => setFrame("stalled")}
        onControl={setControl}
      />
      <div className="flex flex-wrap items-center gap-2 border-t px-3 py-2">
        <p role="status" className="min-w-44 flex-1 text-xs text-muted-foreground">
          {guidance(frame, control, turnEnded)}
        </p>
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={control?.controller === "you"}
          onClick={reconnect}
        >
          <RefreshCwIcon className="size-3" />
          Reconnect
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={control?.controller === "you"}
          onClick={openInThread}
        >
          Open in helper thread
          <ArrowUpRightIcon className="size-3" />
        </Button>
      </div>
    </>
  );
}

/** Mount the exact shared stream, including its initial blank page. */
export function AssistanceViewer({
  target,
  tab,
  turnEnded,
  reconnect,
  attempt,
  close,
  openInThread,
}: {
  target: ScopedThreadRef;
  tab: Tab;
  turnEnded: boolean;
  reconnect: () => void;
  attempt: number;
  close: () => void;
  openInThread: () => void;
}) {
  const { container, displayed } = useDisplayedViewer();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="h-[min(90dvh,56rem)] max-w-6xl overflow-hidden bg-background">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 pe-12">
          <DialogTitle className="flex items-center gap-2 text-sm">
            <MonitorIcon className="size-4 text-muted-foreground" />
            Shared browser
          </DialogTitle>
          <DialogDescription className="min-w-0 text-xs wrap-anywhere" dir="ltr">
            {destination(tab)}
          </DialogDescription>
        </div>
        <div ref={container} className="flex min-h-0 flex-1 flex-col">
          {displayed && (
            <LiveViewer
              key={attempt}
              target={target}
              tabId={tab.tabId}
              turnEnded={turnEnded}
              reconnect={reconnect}
              openInThread={openInThread}
            />
          )}
        </div>
      </DialogPopup>
    </Dialog>
  );
}
