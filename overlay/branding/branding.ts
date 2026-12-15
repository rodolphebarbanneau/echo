import { resolveEchoStage } from "./echoRelease";
import pkg from "../package.json" with { type: "json" };
import { formatAppDisplayName, resolveHostedAppChannelLabel } from "./branding.logic";

const injectedDesktopAppBranding =
  typeof window === "undefined" ? null : window.desktopBridge?.getAppBranding();
const hostedAppChannel = import.meta.env.VITE_HOSTED_APP_CHANNEL?.trim().toLowerCase();

export const HOSTED_APP_CHANNEL =
  hostedAppChannel === "latest" || hostedAppChannel === "nightly" ? hostedAppChannel : null;
export const HOSTED_APP_CHANNEL_LABEL = resolveHostedAppChannelLabel(HOSTED_APP_CHANNEL);
export const APP_BASE_NAME = injectedDesktopAppBranding?.baseName ?? "Echo";
export const APP_STAGE_LABEL =
  injectedDesktopAppBranding?.stageLabel ?? resolveEchoStage(pkg.echoVersion, import.meta.env.DEV);
export const APP_DISPLAY_NAME =
  injectedDesktopAppBranding?.displayName ??
  formatAppDisplayName({ baseName: APP_BASE_NAME, stageLabel: APP_STAGE_LABEL });
// T3 compares the runtime version during pairing and fleet updates.
export const APP_VERSION = import.meta.env.APP_VERSION || pkg.version;
export const ECHO_VERSION = pkg.echoVersion;
export const DESKTOP_DOWNLOAD_URL = "https://echo.brbnn.com/download/";
export const MOBILE_APP_URL = "https://github.com/rodolphebarbanneau/echo";
export const ECHO_TRADEMARK_NOTICE =
  "Echo is an unofficial open-source project based on the T3 Code source code (MIT), not affiliated with or endorsed by T3 Tools, Inc.";
