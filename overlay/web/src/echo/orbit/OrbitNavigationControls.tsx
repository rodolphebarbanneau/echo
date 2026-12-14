import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react";
import { EchoMark } from "../components/EchoBrand";
import {
  Button,
  Kbd,
  SharedTooltipTrigger,
  cn,
  navigateHistory,
  useCanNavigateHistory,
  useGT,
} from "../t3";

export function OrbitRootButton({
  current,
  working,
  onClick,
}: {
  readonly current?: boolean;
  readonly working?: boolean;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      className="ob-root-link"
      aria-current={current ? "page" : undefined}
      aria-label={gt`Open board for Root`}
      data-echo-workspace="root"
      onClick={onClick}
    >
      <EchoMark size={16} working={working ?? false} />
      <b>Echo</b>
    </button>
  );
}

interface HistoryProps {
  readonly onCloseChat?: (() => void) | undefined;
  readonly onUtilityBack?: (() => void) | undefined;
}

function HistoryButtons({
  canGoBack,
  canGoForward,
  onCloseChat,
  onUtilityBack,
}: HistoryProps & { readonly canGoBack: boolean; readonly canGoForward: boolean }) {
  const gt = useGT();
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
  const controls = [
    {
      label: onCloseChat ? gt`Back to Overview` : gt`Back`,
      icon: ArrowLeftIcon,
      shortcut: onCloseChat ? "Esc" : mac ? "⌘[" : "Alt+←",
      disabled: !onCloseChat && !onUtilityBack && !canGoBack,
      action: onCloseChat ?? onUtilityBack ?? (() => navigateHistory("back")),
    },
    {
      label: gt`Forward`,
      icon: ArrowRightIcon,
      shortcut: mac ? "⌘]" : "Alt+→",
      disabled: !canGoForward,
      action: () => navigateHistory("forward"),
    },
  ];
  return (
    <span
      data-orbit-history=""
      className={cn(
        "ms-2 inline-flex shrink-0 items-center gap-0.5",
        !onUtilityBack && !onCloseChat && "max-md:hidden",
        onCloseChat && "max-[400px]:hidden",
      )}
    >
      {controls.map(({ label, icon: Icon, shortcut, disabled, action }) => (
        <SharedTooltipTrigger
          key={label}
          render={
            <Button
              variant="ghost-muted"
              size="icon-sm"
              aria-label={label}
              data-orbit-chat-back={onCloseChat && action === onCloseChat ? "" : undefined}
              disabled={disabled}
              onClick={action}
            />
          }
          label={
            <span className="inline-flex items-center gap-1.5">
              <span>{label}</span>
              <Kbd>{shortcut}</Kbd>
            </span>
          }
          side="bottom"
        >
          <Icon className="size-3.5" />
        </SharedTooltipTrigger>
      ))}
    </span>
  );
}

function NativeHistoryButtons(props: HistoryProps) {
  const canGoBack = useCanNavigateHistory("back");
  const canGoForward = useCanNavigateHistory("forward");
  return <HistoryButtons {...props} canGoBack={canGoBack} canGoForward={canGoForward} />;
}

/** The native hook requires the Navigation API. History traversal works without it. */
export function OrbitHistoryNav(props: HistoryProps) {
  return typeof window !== "undefined" && "navigation" in window && window.navigation ? (
    <NativeHistoryButtons {...props} />
  ) : (
    <HistoryButtons {...props} canGoBack canGoForward />
  );
}
