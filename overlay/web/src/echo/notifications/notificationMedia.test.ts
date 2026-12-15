import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  isAudioContextClosed,
  normalizeBadgeCount,
  playFallbackNotificationAudio,
  prepareNotificationAudioContext,
  readAudioResponseBuffer,
  recordNotificationSoundPlayed,
  resetClosedAudioContext,
  resumeAudioContextBounded,
  syncWebAppBadge,
  validateBadgeImage,
} from "./notificationMedia";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("notificationMedia badge helpers", () => {
  it("normalizes invalid, negative, fractional, and overflowing counts", () => {
    expect(normalizeBadgeCount(-5)).toBe(0);
    expect(normalizeBadgeCount(0)).toBe(0);
    expect(normalizeBadgeCount(Number.NaN)).toBe(0);
    expect(normalizeBadgeCount(Number.POSITIVE_INFINITY)).toBe(0);
    expect(normalizeBadgeCount(3.9)).toBe(3);
    expect(normalizeBadgeCount(9_999_999_999)).toBe(2_147_483_647);
  });

  it("accepts only valid bounded PNG base64 data URLs", () => {
    expect(validateBadgeImage("data:image/png;base64,aGVsbG8=")).toBe(
      "data:image/png;base64,aGVsbG8=",
    );
    expect(validateBadgeImage("data:,")).toBeNull();
    expect(validateBadgeImage("data:image/jpeg;base64,aGVsbG8=")).toBeNull();
    expect(validateBadgeImage("https://example.invalid/badge.png")).toBeNull();
    expect(validateBadgeImage(`data:image/png;base64,${"A".repeat(16_384)}`)).toBeNull();
    expect(validateBadgeImage(null)).toBeNull();
  });

  it("syncs PWA navigator badge APIs when supported and ignores rejections", () => {
    const setAppBadge = vi.fn(() => Promise.reject(new Error("blocked")));
    const clearAppBadge = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { setAppBadge, clearAppBadge });

    syncWebAppBadge(4);
    expect(setAppBadge).toHaveBeenCalledWith(4);
    expect(clearAppBadge).not.toHaveBeenCalled();

    syncWebAppBadge(0);
    expect(clearAppBadge).toHaveBeenCalledTimes(1);
  });
});

describe("notificationMedia audio resilience", () => {
  it("rejects HTTP error responses while remaining compatible with mocks that omit ok", async () => {
    const buf = new ArrayBuffer(8);
    await expect(
      readAudioResponseBuffer({ ok: true, status: 200, arrayBuffer: async () => buf }),
    ).resolves.toBe(buf);
    await expect(readAudioResponseBuffer({ arrayBuffer: async () => buf })).resolves.toBe(buf);
    await expect(
      readAudioResponseBuffer({ ok: false, status: 503, arrayBuffer: async () => buf }),
    ).rejects.toThrow("503");
  });

  it("resets closed AudioContexts along with cached buffers and burst timestamps", () => {
    const buffers = new Map<string, Promise<AudioBuffer>>([
      ["a", Promise.resolve({} as AudioBuffer)],
    ]);
    const playingUntil = new Map<string, number>([["a", 12]]);
    const running = { state: "running" } as AudioContext;
    expect(isAudioContextClosed(running)).toBe(false);
    expect(resetClosedAudioContext(running, buffers, playingUntil)).toBe(running);
    expect(buffers.size).toBe(1);
    expect(playingUntil.size).toBe(1);

    const closed = { state: "closed" } as AudioContext;
    expect(isAudioContextClosed(closed)).toBe(true);
    expect(resetClosedAudioContext(closed, buffers, playingUntil)).toBeUndefined();
    expect(buffers.size).toBe(0);
    expect(playingUntil.size).toBe(0);
  });

  it("recovers suspended AudioContexts and bounds hanging autoplay-blocked resume calls", async () => {
    vi.useFakeTimers();

    const suspended = {
      state: "suspended" as AudioContextState,
      resume: vi.fn(function (this: { state: AudioContextState }) {
        this.state = "running";
        return Promise.resolve();
      }),
    };
    await expect(
      resumeAudioContextBounded(suspended as unknown as AudioContext, 250),
    ).resolves.toBe(true);
    expect(suspended.resume).toHaveBeenCalledTimes(1);

    // Simulates Chromium autoplay block where resume() never resolves until a user gesture.
    const hanging = {
      state: "suspended" as AudioContextState,
      resume: vi.fn(() => new Promise<void>(() => {})),
    };
    const pending = resumeAudioContextBounded(hanging as unknown as AudioContext, 250);
    await vi.advanceTimersByTimeAsync(250);
    await expect(pending).resolves.toBe(false);
  });

  it("lazily creates and resumes AudioContext on desktop or after closure, but avoids leaking on ungestured web tabs", async () => {
    const created: Array<{ state: AudioContextState; resume: ReturnType<typeof vi.fn> }> = [];
    class FakeAudioContext {
      state: AudioContextState = "suspended";
      resume = vi.fn(() => {
        this.state = "running";
        return Promise.resolve();
      });
      constructor() {
        created.push(this);
      }
    }
    vi.stubGlobal("AudioContext", FakeAudioContext);

    // Ungestured web tab without desktopBridge: returns null without allocating a suspended context.
    vi.stubGlobal("window", {});
    const onReplaceWeb = vi.fn();
    await expect(
      prepareNotificationAudioContext(undefined, onReplaceWeb, () => true),
    ).resolves.toBeNull();
    expect(created).toHaveLength(0);

    // Desktop with desktopBridge: allocates and resumes automatically.
    vi.stubGlobal("window", { desktopBridge: {} });
    const onReplaceDesktop = vi.fn();
    const ctx = await prepareNotificationAudioContext(undefined, onReplaceDesktop, () => true);
    expect(ctx).toBe(created[0]);
    expect(onReplaceDesktop).toHaveBeenCalledWith(created[0]);
    expect(created[0]!.state).toBe("running");

    // Closed context on web still recovers cleanly by replacing it.
    vi.stubGlobal("window", {});
    const onReplaceClosed = vi.fn();
    const recovered = await prepareNotificationAudioContext(
      { state: "closed" } as AudioContext,
      onReplaceClosed,
      () => true,
    );
    expect(recovered).toBe(created[1]);
    expect(onReplaceClosed).toHaveBeenNthCalledWith(1, undefined);
    expect(onReplaceClosed).toHaveBeenNthCalledWith(2, created[1]);
  });

  it("falls back to HTMLAudioElement with per-URL burst coalescing and respects shouldPlay", async () => {
    const played: Array<{ url: string; paused: boolean }> = [];
    let shouldReject = false;
    class FakeAudio {
      preload = "";
      duration = 0.6;
      paused = false;
      constructor(readonly url: string) {}
      play() {
        if (shouldReject) return Promise.reject(new Error("autoplay blocked"));
        const entry = { url: this.url, paused: false };
        played.push(entry);
        this.pause = () => {
          this.paused = true;
          entry.paused = true;
        };
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
    }
    vi.stubGlobal("Audio", FakeAudio);

    const t0 = 10_000;
    await expect(playFallbackNotificationAudio("/completion.mp3", () => true, t0)).resolves.toBe(
      true,
    );
    // Same URL within duration window is coalesced; different URL plays independently.
    await expect(
      playFallbackNotificationAudio("/completion.mp3", () => true, t0 + 200),
    ).resolves.toBe(false);
    await expect(playFallbackNotificationAudio("/input.mp3", () => true, t0 + 200)).resolves.toBe(
      true,
    );
    expect(played.map((p) => p.url)).toEqual(["/completion.mp3", "/input.mp3"]);

    // Web Audio playback also blocks redundant fallback overlap for that URL.
    recordNotificationSoundPlayed("/completion.mp3", 0.6, t0 + 1_000);
    await expect(
      playFallbackNotificationAudio("/completion.mp3", () => true, t0 + 1_200),
    ).resolves.toBe(false);
    await expect(
      playFallbackNotificationAudio("/completion.mp3", () => true, t0 + 1_700),
    ).resolves.toBe(true);

    // Rejected play releases slot so next attempt can succeed.
    shouldReject = true;
    await expect(playFallbackNotificationAudio("/retry.mp3", () => true, t0 + 2_000)).resolves.toBe(
      false,
    );
    shouldReject = false;
    await expect(playFallbackNotificationAudio("/retry.mp3", () => true, t0 + 2_050)).resolves.toBe(
      true,
    );

    // Mid-flight disable pauses immediately and does not hold slot.
    let allow = true;
    await expect(
      playFallbackNotificationAudio(
        "/cancel.mp3",
        () => {
          const current = allow;
          allow = false;
          return current;
        },
        t0 + 3_000,
      ),
    ).resolves.toBe(false);
    expect(played.at(-1)).toEqual({ url: "/cancel.mp3", paused: true });
  });
});
