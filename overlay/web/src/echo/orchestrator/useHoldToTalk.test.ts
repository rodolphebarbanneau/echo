import { describe, expect, it, vi } from "vite-plus/test";
import { createVoiceHold } from "./useHoldToTalk";

describe("Orbit hold to talk", () => {
  it("does not start the microphone if the editor mounts after key release", async () => {
    const hold = createVoiceHold();
    const start = vi.fn(async () => {});
    await hold.release();
    hold.start({ start, bindRecording: () => ({ stop: async () => {}, cancel: () => {} }) });
    expect(start).not.toHaveBeenCalled();
  });

  it("waits for native setup and stops the original recording just once", async () => {
    const hold = createVoiceHold();
    const setup = Promise.withResolvers<void>();
    const stop = vi.fn(async () => {});
    const start = vi.fn(() => setup.promise);
    const source = { start, bindRecording: () => ({ stop, cancel: () => {} }) };
    hold.start(source);
    hold.start(source);
    const released = hold.release();
    await hold.release();
    expect(start).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
    setup.resolve();
    await released;
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
