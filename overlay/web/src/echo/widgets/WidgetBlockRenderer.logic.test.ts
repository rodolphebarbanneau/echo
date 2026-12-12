import type { WidgetAudioNode } from "@echo/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  assignStableKeys,
  computeBarGeometry,
  formatChartValue,
  isSafeAudioUrl,
  isSafeHttpUrl,
  mapToneToAlertVariant,
  mapToneToBadgeVariant,
  parseSafeAudioUrl,
  parseSafeHttpUrl,
  resolveAudioStations,
  statDeltaToneClass,
  statToneClass,
  widgetNodeKeySignature,
} from "./WidgetBlockRenderer.logic";
import {
  extractCapabilityChips,
  isValidWidgetSlug,
  parseManifestPreview,
} from "./widgetCapabilities";

describe("WidgetBlockRenderer.logic", () => {
  describe("safe HTTP URL validation", () => {
    it("allows valid https: and http: URLs", () => {
      expect(parseSafeHttpUrl("https://github.com/org/repo/pull/42")).toBe(
        "https://github.com/org/repo/pull/42",
      );
      expect(parseSafeHttpUrl("http://status.example.com/health?ok=1")).toBe(
        "http://status.example.com/health?ok=1",
      );
      expect(isSafeHttpUrl("  https://example.com  ")).toBe(true);
    });

    it("rejects javascript:, data:, file:, ftp:, and malformed URLs", () => {
      expect(parseSafeHttpUrl("javascript:alert(1)")).toBeNull();
      expect(parseSafeHttpUrl("JAVASCRIPT:void(0)")).toBeNull();
      expect(parseSafeHttpUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
      expect(parseSafeHttpUrl("vbscript:msgbox(1)")).toBeNull();
      expect(parseSafeHttpUrl("file:///etc/passwd")).toBeNull();
      expect(parseSafeHttpUrl("ftp://files.example.com/archive.zip")).toBeNull();
      expect(parseSafeHttpUrl("/relative/path")).toBeNull();
      expect(parseSafeHttpUrl("")).toBeNull();
      expect(isSafeHttpUrl("javascript:alert(document.cookie)")).toBe(false);
    });
  });

  describe("safe audio stream URL validation and stations", () => {
    it("allows strictly http: and https: audio stream URLs and rejects unsafe schemes", () => {
      expect(parseSafeAudioUrl("https://icecast.radiofrance.fr/fip-midfi.mp3")).toBe(
        "https://icecast.radiofrance.fr/fip-midfi.mp3",
      );
      expect(isSafeAudioUrl("http://stream.example.org:8000/live.aac")).toBe(true);

      expect(isSafeAudioUrl("javascript:alert(1)")).toBe(false);
      expect(isSafeAudioUrl("data:audio/mpeg;base64,SUQz")).toBe(false);
      expect(isSafeAudioUrl("blob:https://example.com/1234")).toBe(false);
      expect(isSafeAudioUrl("file:///tmp/track.mp3")).toBe(false);
      expect(isSafeAudioUrl("not a url")).toBe(false);
      expect(parseSafeAudioUrl("   ")).toBeNull();
    });

    it("filters unsafe station URLs, deduplicates, and preserves primary stream", () => {
      const node: WidgetAudioNode = {
        type: "audio",
        title: "FIP",
        streamUrl: "https://icecast.radiofrance.fr/fip-midfi.mp3",
        stations: [
          { label: "FIP Live", streamUrl: "https://icecast.radiofrance.fr/fip-midfi.mp3" },
          { label: "FIP Jazz", streamUrl: "https://icecast.radiofrance.fr/fipjazz-midfi.mp3" },
          { label: "Bad JS", streamUrl: "javascript:alert(1)" },
          { label: "Bad Data", streamUrl: "data:audio/mp3;base64,AAA" },
          { label: "FIP Jazz Dup", streamUrl: "https://icecast.radiofrance.fr/fipjazz-midfi.mp3" },
        ],
      };

      const resolved = resolveAudioStations(node);
      expect(resolved.defaultStreamUrl).toBe("https://icecast.radiofrance.fr/fip-midfi.mp3");
      expect(resolved.stations).toEqual([
        { label: "FIP Live", streamUrl: "https://icecast.radiofrance.fr/fip-midfi.mp3" },
        { label: "FIP Jazz", streamUrl: "https://icecast.radiofrance.fr/fipjazz-midfi.mp3" },
      ]);
    });

    it("falls back to first safe station when primary streamUrl is invalid", () => {
      const node: WidgetAudioNode = {
        type: "audio",
        title: "Radio",
        streamUrl: "javascript:void(0)",
        stations: [
          { label: "Fallback", streamUrl: "https://streams.example.com/live.mp3" },
        ],
      };

      const resolved = resolveAudioStations(node);
      expect(resolved.defaultStreamUrl).toBe("https://streams.example.com/live.mp3");
      expect(resolved.stations).toHaveLength(1);
    });

    it("prepends primary stream when stations omit it", () => {
      const node: WidgetAudioNode = {
        type: "audio",
        title: "FIP Direct",
        streamUrl: "https://icecast.radiofrance.fr/fip-midfi.mp3",
        stations: [
          { label: "FIP Rock", streamUrl: "https://icecast.radiofrance.fr/fiprock-midfi.mp3" },
        ],
      };

      const resolved = resolveAudioStations(node);
      expect(resolved.stations).toEqual([
        { label: "FIP Direct", streamUrl: "https://icecast.radiofrance.fr/fip-midfi.mp3" },
        { label: "FIP Rock", streamUrl: "https://icecast.radiofrance.fr/fiprock-midfi.mp3" },
      ]);
    });
  });

  describe("tone mapping and stat delta classes", () => {
    it("maps WidgetTone values to Alert and Badge variants", () => {
      expect(mapToneToAlertVariant("ok")).toBe("success");
      expect(mapToneToAlertVariant("warn")).toBe("warning");
      expect(mapToneToAlertVariant("bad")).toBe("error");
      expect(mapToneToAlertVariant("run")).toBe("info");
      expect(mapToneToAlertVariant("neutral")).toBe("default");
      expect(mapToneToAlertVariant("muted")).toBe("default");

      expect(mapToneToBadgeVariant("ok")).toBe("success");
      expect(mapToneToBadgeVariant("warn")).toBe("warning");
      expect(mapToneToBadgeVariant("bad")).toBe("error");
      expect(mapToneToBadgeVariant("run")).toBe("info");
      expect(mapToneToBadgeVariant("neutral")).toBe("secondary");
      expect(mapToneToBadgeVariant("muted")).toBe("secondary");
    });

    it("styles stat deltas from explicit tone and defaults to muted neutral", () => {
      expect(statDeltaToneClass(undefined)).toBe("bg-secondary text-muted-foreground");
      expect(statDeltaToneClass("neutral")).toBe("bg-secondary text-muted-foreground");
      expect(statDeltaToneClass("ok")).toContain("text-success-foreground");
      expect(statDeltaToneClass("bad")).toContain("text-destructive-foreground");
      expect(statToneClass("run")).toBe("text-info-foreground");
      expect(statToneClass(undefined)).toBe("text-foreground");
    });
  });

  describe("chart helpers", () => {
    it("formats chart values with currency prefixes or unit suffixes", () => {
      expect(formatChartValue(1250, "$")).toBe("$1,250");
      expect(formatChartValue(42.5, "ms")).toBe("42.5 ms");
      expect(formatChartValue(99, undefined)).toBe("99");
    });

    it("draws positive bars upward and negative bars downward from true zero baseline", () => {
      const geo = computeBarGeometry([-10, 0, 20], 320, 120, 10);
      expect(geo.hasNegative).toBe(true);
      // domainSpan = 30, usableHeight = 100, zeroY = 10 + (20/30)*100 = 76.666...
      expect(geo.zeroY).toBeCloseTo(76.67, 1);

      const [negBar, zeroBar, posBar] = geo.bars;
      expect(negBar!.isNegative).toBe(true);
      expect(negBar!.y).toBeCloseTo(geo.zeroY, 2);
      expect(negBar!.y + negBar!.height).toBeCloseTo(110, 1);

      expect(zeroBar!.isNegative).toBe(false);
      expect(zeroBar!.height).toBe(2);

      expect(posBar!.isNegative).toBe(false);
      expect(posBar!.y).toBeCloseTo(10, 1);
      expect(posBar!.y + posBar!.height).toBeCloseTo(geo.zeroY, 2);
    });

    it("anchors all-negative bars downward from the top zero baseline", () => {
      const geo = computeBarGeometry([-30, -10], 320, 120, 10);
      expect(geo.hasNegative).toBe(true);
      expect(geo.zeroY).toBe(10);
      expect(geo.bars[0]!.y).toBe(10);
      expect(geo.bars[0]!.height).toBe(100);
      expect(geo.bars[1]!.y).toBe(10);
      expect(geo.bars[1]!.height).toBeCloseTo(33.33, 1);
    });

    it("anchors all-positive bars upward from the bottom zero baseline", () => {
      const geo = computeBarGeometry([10, 30], 320, 120, 10);
      expect(geo.hasNegative).toBe(false);
      expect(geo.zeroY).toBe(110);
      expect(geo.bars[1]!.y).toBe(10);
      expect(geo.bars[1]!.height).toBe(100);
    });
  });

  describe("widgetCapabilities helpers", () => {
    it("extracts trust-tiered capability chips for local read, http, mcp, and exec", () => {
      const chips = extractCapabilityChips({
        t3Read: true,
        echoRead: true,
        http: ["https://api.github.com/repos/org/app"],
        mcp: [{ server: "github", tool: "list_prs" }],
        exec: [{ command: "git", args: ["status"], timeoutMs: 5000, maxOutputBytes: 4096 }],
      });

      expect(chips).toEqual([
        { key: "t3Read", label: "t3Read", variant: "secondary" },
        { key: "echoRead", label: "echoRead", variant: "secondary" },
        {
          key: "http:https://api.github.com/repos/org/app",
          label: "http: api.github.com",
          variant: "warning",
        },
        { key: "mcp:github:list_prs", label: "mcp: github.list_prs", variant: "warning" },
        { key: "exec:git", label: "exec: git", variant: "error" },
      ]);
      expect(extractCapabilityChips(undefined)).toEqual([]);
    });

    const manifest = {
      schemaVersion: 1,
      id: "deploy-radar",
      title: "Deploy Radar",
      description: "Tracks production rollouts",
      icon: "radar",
      sizes: ["s", "l"],
      defaultSize: "s",
      refreshSeconds: 60,
      capabilities: { echoRead: true, http: ["https://status.example.com/api"] },
    };

    it("previews the complete widget identity and its capabilities together", () => {
      const preview = parseManifestPreview(JSON.stringify(manifest));
      expect(preview?.manifest).toEqual(manifest);
      expect(preview?.chips).toHaveLength(2);
      expect(preview?.chips[1]?.label).toBe("http: status.example.com");

      for (const icon of [
        { kind: "lucide", name: "radar", color: "indigo" },
        { kind: "emoji", emoji: "\u{1F680}" },
        { kind: "monogram", text: "DR", color: "sky" },
      ]) {
        const styled = parseManifestPreview(JSON.stringify({ ...manifest, icon }));
        expect(styled?.manifest.icon).toEqual(icon);
        expect(styled?.chips).toEqual(preview?.chips);
      }
    });

    it("rejects malformed or incomplete import previews", () => {
      expect(parseManifestPreview("{broken")).toBeNull();
      expect(parseManifestPreview(JSON.stringify({ title: "Unknown" }))).toBeNull();
      const invalid = { ...manifest, icon: { kind: "lucide", name: "radar", color: "invalid" } };
      expect(parseManifestPreview(JSON.stringify(invalid))).toBeNull();
    });

    it("validates custom widget slugs strictly", () => {
      expect(isValidWidgetSlug("release-readiness")).toBe(true);
      expect(isValidWidgetSlug("a")).toBe(true);
      expect(isValidWidgetSlug("by_space")).toBe(false);
      expect(isValidWidgetSlug("-leading-dash")).toBe(false);
      expect(isValidWidgetSlug("Upper")).toBe(false);
      expect(isValidWidgetSlug("")).toBe(false);
    });
  });

  describe("stable render key helpers", () => {
    it("derives content-based keys and disambiguates duplicates without array indices", () => {
      const keyed = assignStableKeys(
        ["alpha", "beta", "alpha", "alpha"],
        (value) => value,
      );
      expect(keyed.map((entry) => entry.key)).toEqual(["alpha", "beta", "alpha#2", "alpha#3"]);
      expect(keyed.map((entry) => entry.item)).toEqual(["alpha", "beta", "alpha", "alpha"]);
    });

    it("produces distinct signatures for heterogeneous widget nodes", () => {
      expect(
        widgetNodeKeySignature({ type: "stat", label: "Latency", value: "42ms" }),
      ).toBe("stat:Latency");
      expect(
        widgetNodeKeySignature({
          type: "table",
          columns: ["Name", "State"],
          rows: [["API", "OK"]],
        }),
      ).toBe("table:Name,State:1");
    });
  });
});
