import { ECHO_SERVER_VERSION } from "@echo/contracts";
import { Link, createFileRoute } from "@tanstack/react-router";
import { ExternalLinkIcon } from "lucide-react";
import { useState } from "react";
import { EchoMark } from "../echo/components/EchoBrand";
import {
  APP_DISPLAY_NAME,
  Badge,
  Button,
  ECHO_TRADEMARK_NOTICE,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
  canCheckForUpdate,
  downloadLocalUpdate,
  ensureLocalApi,
  getDesktopUpdateActionError,
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateDisabledReason,
  getDesktopUpdateInstallConfirmationMessage,
  installDesktopUpdate,
  isDesktopUpdateButtonDisabled,
  resolveDesktopUpdateButtonAction,
  resolveT3Message,
  stackedThreadToast,
  thrownErrorMessage,
  toastManager,
  useDesktopUpdateState,
} from "../echo/t3";

const ECHO_REPO_URL = "https://github.com/rodolphebarbanneau/echo";
const ECHO_ABOUT_DESCRIPTION =
  "Goal-driven orchestration, Actions, and live workspace boards running on your own machines.";

function EchoAboutSettingsRoute() {
  const updateState = useDesktopUpdateState();
  const [isUpdateActionPending, setIsUpdateActionPending] = useState(false);

  const hasDesktopBridge = typeof window !== "undefined" && Boolean(window.desktopBridge);
  const displayVersion = updateState?.currentVersion ?? ECHO_SERVER_VERSION;
  const formattedVersion = displayVersion.startsWith("v") ? displayVersion : `v${displayVersion}`;

  const action = updateState ? resolveDesktopUpdateButtonAction(updateState) : "none";
  const buttonTooltip = updateState ? getDesktopUpdateButtonTooltip(updateState) : null;
  const buttonDisabled =
    action === "none"
      ? !canCheckForUpdate(updateState)
      : isDesktopUpdateButtonDisabled(updateState);

  const actionLabel: Record<string, string> = {
    download: "Download",
    install: "Install",
  };
  const downloadingLabel =
    typeof updateState?.downloadPercent === "number"
      ? `Downloading (${Math.floor(updateState.downloadPercent)}%)…`
      : "Downloading…";
  const statusLabel: Record<string, string> = {
    checking: "Checking…",
    downloading: downloadingLabel,
    "up-to-date": "Up to Date",
  };
  const buttonLabel =
    actionLabel[action] ?? statusLabel[updateState?.status ?? ""] ?? "Check for Updates";

  const disabledReason = hasDesktopBridge ? getDesktopUpdateDisabledReason(updateState) : null;
  const description =
    updateState?.status === "downloading"
      ? typeof updateState.downloadPercent === "number"
        ? `Downloading update (${Math.floor(updateState.downloadPercent)}%)…`
        : "Downloading update…"
      : action === "install"
        ? `Update v${updateState?.downloadedVersion ?? updateState?.availableVersion ?? ""} ready to install.`
        : action === "download"
          ? `Update v${updateState?.availableVersion ?? ""} available.`
          : (disabledReason ?? ECHO_ABOUT_DESCRIPTION);

  const handleUpdateButtonClick = async () => {
    const bridge = window.desktopBridge;
    if (!bridge) return;

    if (action === "download") {
      if (isUpdateActionPending) return;
      setIsUpdateActionPending(true);
      void downloadLocalUpdate(bridge, { notifyDownloaded: false }).finally(() => {
        setIsUpdateActionPending(false);
      });
      return;
    }

    if (action === "install") {
      if (isUpdateActionPending) return;
      setIsUpdateActionPending(true);
      let confirmed = false;
      try {
        confirmed = await ensureLocalApi().dialogs.confirm(
          getDesktopUpdateInstallConfirmationMessage(
            updateState ?? { availableVersion: null, downloadedVersion: null },
          ),
          { initialFocus: "confirm" },
        );
      } catch (error) {
        setIsUpdateActionPending(false);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not confirm update",
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, resolveT3Message) ?? error.message)
                : "Update confirmation failed.",
          }),
        );
        return;
      }
      if (!confirmed) {
        setIsUpdateActionPending(false);
        return;
      }
      void installDesktopUpdate(bridge)
        .then((result) => {
          const actionError = getDesktopUpdateActionError(result);
          if (!actionError) return;
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Could not install update",
              description: actionError,
            }),
          );
        })
        .catch((error: unknown) => {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Could not install update",
              description:
                error instanceof Error
                  ? (thrownErrorMessage(error, resolveT3Message) ?? error.message)
                  : "Install failed.",
            }),
          );
        })
        .finally(() => {
          setIsUpdateActionPending(false);
        });
      return;
    }

    if (typeof bridge.checkForUpdate !== "function") return;
    if (isUpdateActionPending) return;
    setIsUpdateActionPending(true);
    void bridge
      .checkForUpdate()
      .then((result) => {
        if (!result.checked) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Could not check for updates",
              description:
                result.state.message ?? "Automatic updates are not available in this build.",
            }),
          );
        }
      })
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not check for updates",
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, resolveT3Message) ?? error.message)
                : "Update check failed.",
          }),
        );
      })
      .finally(() => {
        setIsUpdateActionPending(false);
      });
  };

  return (
    <SettingsPageContainer>
      <SettingsSection id="about" title="App">
        <SettingsRow
          id="app-version"
          title={
            <span className="inline-flex items-center gap-2">
              <EchoMark size={18} />
              <span>{APP_DISPLAY_NAME}</span>
              <Badge variant="secondary" size="sm">
                <span className="font-mono tabular-nums">{formattedVersion}</span>
              </Badge>
            </span>
          }
          description={description}
          {...(hasDesktopBridge
            ? {
                control: (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={buttonDisabled || isUpdateActionPending}
                          onClick={() => {
                            void handleUpdateButtonClick();
                          }}
                        >
                          {buttonLabel}
                        </Button>
                      }
                    />
                    {buttonTooltip ? <TooltipPopup>{buttonTooltip}</TooltipPopup> : null}
                  </Tooltip>
                ),
              }
            : {})}
        />

        <SettingsRow
          title="Source repository"
          description="Documentation, issue tracker, and MIT-licensed source code on GitHub."
          control={
            <Button
              size="sm"
              variant="outline"
              render={<a href={ECHO_REPO_URL} target="_blank" rel="noreferrer noopener" />}
            >
              <span>View on GitHub</span>
              <ExternalLinkIcon className="size-3.5" />
            </Button>
          }
        />
      </SettingsSection>

      <SettingsSection id="legal" title="Legal & attribution">
        <SettingsRow
          id="trademark-notice"
          title="Independent open-source project"
          description={ECHO_TRADEMARK_NOTICE}
        />

        <SettingsRow
          id="privacy-policy"
          title="Local-first networking"
          description="Echo connects directly over your local network or Tailscale. Cloud relay sign-in and hosted product telemetry are disabled."
        />

        <SettingsRow
          id="open-source-licenses"
          title="Open-source licenses"
          description="Notices for dependencies, assets, and optional tools included in this build."
          control={
            <Button
              render={<Link to="/settings/open-source-licenses" />}
              size="sm"
              variant="outline"
            >
              View licenses
            </Button>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/about")({
  component: EchoAboutSettingsRoute,
});
