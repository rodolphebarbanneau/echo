import { describe, expect, it } from "vite-plus/test";
import { canManageLocalHost } from "./localHost";

describe("local workspace availability", () => {
  it("keeps a missing workspace manageable without starting or overwriting its data", () => {
    const host = { archived: false, unavailable: true };
    for (const kind of ["start", "autostart", "backup", "restore"] as const) {
      expect(canManageLocalHost(host, kind)).toBe(false);
      expect(canManageLocalHost({ archived: false }, kind)).toBe(true);
    }
    expect(canManageLocalHost(host, "rename")).toBe(true);
    expect(canManageLocalHost(host, "delete")).toBe(true);
  });

  it("can return an archived entry to the list while the folder is missing", () => {
    const host = { archived: true, unavailable: true };
    expect(canManageLocalHost(host, "unarchive")).toBe(true);
    expect(canManageLocalHost(host, "start")).toBe(false);
    expect(canManageLocalHost(host, "rename")).toBe(false);
  });
});
