import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { waitForClarification } from "./clarification";

describe("waiting for an Action clarification", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("releases the deadline on replies and provider errors", async () => {
    vi.useFakeTimers();
    const { signal } = new AbortController();
    await expect(waitForClarification(Promise.resolve("ready"), signal)).resolves.toBe("ready");
    await expect(
      waitForClarification(Promise.reject(new Error("offline")), signal),
    ).rejects.toThrow("offline");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops waiting immediately without letting a late response overwrite the retry", async () => {
    vi.useFakeTimers();
    const first = Promise.withResolvers<string>();
    const controller = new AbortController();
    const waiting = waitForClarification(first.promise, controller.signal);
    controller.abort();
    await expect(waiting).rejects.toThrow("Stopped waiting");
    const retry = waitForClarification(Promise.resolve("new reply"), new AbortController().signal);
    first.resolve("late reply");
    await expect(retry).resolves.toBe("new reply");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("releases the composer if no RPC response arrives", async () => {
    vi.useFakeTimers();
    const response = Promise.withResolvers<string>();
    const waiting = waitForClarification(response.promise, new AbortController().signal);
    const deadline = expect(waiting).rejects.toThrow("No reply yet");
    await vi.advanceTimersByTimeAsync(60_000);
    await deadline;
    expect(vi.getTimerCount()).toBe(0);
  });
});
