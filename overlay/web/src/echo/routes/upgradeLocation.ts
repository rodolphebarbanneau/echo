/** Upgrade bookmarks that used /projects for Spaces, before the router reads browser or Electron history. */
export function upgradeLocation(href: string, hashHistory: boolean): string {
  const page = new URL(href);
  if (hashHistory && !page.hash.startsWith("#/")) return href;
  const route = hashHistory ? new URL("https://echo.invalid" + page.hash.slice(1)) : page;
  const oldPath = route.pathname;

  if (oldPath === "/settings/projects" && route.searchParams.has("echoProject")) {
    const id = route.searchParams.get("echoProject");
    route.pathname = "/settings/spaces";
    route.searchParams.delete("echoProject");
    if (id && !route.searchParams.has("spaceId")) route.searchParams.set("spaceId", id);
  } else {
    route.pathname = oldPath.replace(/^([/]echo(?:[/]orbit)?)[/]projects(?=[/][^/])/, "$1/spaces");
  }

  if (route.pathname === oldPath) return href;
  if (hashHistory) page.hash = route.pathname + route.search + route.hash;
  return page.href;
}

export function upgradeStartupLocation(hashHistory: boolean): void {
  const next = upgradeLocation(window.location.href, hashHistory);
  if (next !== window.location.href) window.history.replaceState(window.history.state, "", next);
}
