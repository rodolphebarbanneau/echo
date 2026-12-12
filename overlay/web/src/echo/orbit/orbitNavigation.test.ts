import { describe, expect, it } from "vite-plus/test";
import {
  isOrbit,
  isUtility,
  orbitOrigin,
  orbitReturnHref,
  orbitReturnSteps,
  rememberOrbitNavigation,
} from "./orbitNavigation";

function entry(href: string, index: number, key: string) {
  return {
    href,
    pathname: href.split(/[?#]/)[0]!,
    state: { __TSR_key: key, __TSR_index: index },
  };
}

describe("Orbit presentation history", () => {
  it("tracks the original view through utility details, modal settings and forward navigation", () => {
    const root = entry("/echo/orbit?cluster=g-core&face=board&board=ops", 1, "origin");
    const issues = entry("/issues?filter=mine", 2, "issues");
    const issue = entry("/issues/42", 3, "issue");
    const settings = entry("/settings/spaces?spaceId=test", 4, "settings");
    const usage = entry("/usage", 5, "usage");
    const pull = entry("/pull-requests/1", 6, "pull");
    let previous = root;
    for (const next of [issues, issue, settings, usage, pull]) {
      rememberOrbitNavigation(previous, next);
      expect(orbitOrigin(next)).toEqual({ href: root.href, index: 1 });
      previous = next;
    }
    expect(orbitReturnSteps(pull, "previous")).toBe(1);
    expect(orbitReturnSteps(pull, "origin")).toBe(5);
    rememberOrbitNavigation(pull, root);
    rememberOrbitNavigation(root, issues);
    expect(orbitReturnHref(issues)).toBe(root.href);
  });

  it("keeps direct links and entries opened from the standard workspace independent", () => {
    const workspace = entry("/echo/spaces/alpha", 1, "workspace");
    const standard = entry("/issues", 2, "standard");
    const orbit = entry("/echo/orbit/spaces/alpha/goals/ship", 3, "goal");
    const fromOrbit = entry("/issues", 4, "orbit-issues");
    rememberOrbitNavigation(undefined, standard);
    rememberOrbitNavigation(workspace, standard);
    rememberOrbitNavigation(orbit, fromOrbit);
    rememberOrbitNavigation(orbit, standard);
    rememberOrbitNavigation(fromOrbit, workspace);
    expect(orbitReturnHref(standard)).toBeNull();
    expect(orbitReturnHref(workspace)).toBeNull();
    expect(orbitReturnHref(fromOrbit)).toBe(orbit.href);
    expect(orbitReturnHref(entry("/issues", 0, "direct"))).toBeNull();
  });

  it("does not cross into another workspace if the first utility replaced Orbit", () => {
    const root = entry("/echo/orbit?cluster=group", 4, "replace-root");
    const issues = entry("/issues", 4, "replace-issues");
    rememberOrbitNavigation(root, issues);
    expect(orbitReturnSteps(issues, "previous")).toBe(0);
    expect(orbitReturnSteps(issues, "origin")).toBe(0);
    expect(orbitReturnHref(issues)).toBe(root.href);
  });

  it("distinguishes utility and Orbit paths from unrelated prefixes", () => {
    expect(isOrbit("/echo/orbit")).toBe(true);
    expect(isOrbit("/echo/orbital")).toBe(false);
    expect(isUtility("/issues-hidden")).toBe(false);
    expect(isUtility("/projects/p/issues/42")).toBe(true);
    expect(isUtility("/workflows")).toBe(true);
    expect(isUtility("/settings")).toBe(false);
  });
});
