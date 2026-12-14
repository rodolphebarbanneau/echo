import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEcho } from "../EchoProvider";
import { getBuiltinTitle, getWidgetTitle } from "../boards/widgetCatalog";
import { BREADCRUMB_LINK_CLASS } from "../components/ScopePath";
import { safeDecodeURIComponent } from "../routes/echoRoutes";
import {
  AppRouteModalClose,
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  useGT,
} from "../t3";

const WIDGETS_PATH = "/settings/widgets";

function StudioBreadcrumb({ pathname }: { pathname: string }) {
  const { state } = useEcho();
  const navigate = useNavigate();
  const gt = useGT();
  const rawSlug = pathname.slice(`${WIDGETS_PATH}/`.length).split("/")[0] ?? "";
  const slug = safeDecodeURIComponent(rawSlug);
  const matchedWidget = [...state.widgets.values()].find((w) => w.slug === slug) ?? null;
  const widgetTitle = matchedWidget ? getWidgetTitle(matchedWidget) : getBuiltinTitle(slug);

  return (
    <WorkspaceBreadcrumb ariaLabel="Settings breadcrumb">
      <WorkspaceBreadcrumbItem>{gt`Settings`}</WorkspaceBreadcrumbItem>
      <WorkspaceBreadcrumbSeparator />
      <WorkspaceBreadcrumbItem>
        <button
          type="button"
          className={BREADCRUMB_LINK_CLASS}
          onClick={() => void navigate({ to: WIDGETS_PATH })}
        >
          {gt`Widgets`}
        </button>
      </WorkspaceBreadcrumbItem>
      <WorkspaceBreadcrumbSeparator />
      <WorkspaceBreadcrumbItem current className="truncate">
        <span className="truncate">{widgetTitle}</span>
      </WorkspaceBreadcrumbItem>
    </WorkspaceBreadcrumb>
  );
}

/** Studio owns the toolbar so editing actions and the native close button share a row. */
export function useStudioChrome() {
  const pathname = useLocation({ select: (location) => location.pathname });
  if (!pathname.startsWith("/settings/widgets/")) return null;
  return {
    renderBreadcrumb: () => <StudioBreadcrumb pathname={pathname} />,
    renderCloseButton: () => <AppRouteModalClose />,
  };
}
