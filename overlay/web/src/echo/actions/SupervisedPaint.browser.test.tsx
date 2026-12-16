import {
  createPreviewFramePainter,
  createPreviewStreamClient,
} from "@t3tools/client-runtime/preview/server-browser-stream";
import { expect, it, vi } from "vite-plus/test";
import { fakeTimers } from "../../../test/render";

// Keep the real browser JPEG decoder, canvas and native stream client. Only the
// transport is simulated, so we can race several frames against a single decode.
class StreamSocket extends EventTarget {
  static readonly OPEN = 1;
  static current: StreamSocket;
  readyState = StreamSocket.OPEN;
  readonly sent: unknown[] = [];

  constructor() {
    super();
    StreamSocket.current = this;
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  receive(data: string | ArrayBuffer) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new CloseEvent("close", { code: 1012 }));
  }
}

const ack = { type: "ack" };
const pause = { type: "pause" };
const resume = { type: "resume" };
const display = JSON.stringify({ type: "echoDisplay" });
const painted = (sequence: number) => ({ type: "echoPainted", sequence });

async function viewer(supervised = true) {
  const source = document.createElement("canvas");
  source.width = source.height = 4;
  const blob = await new Promise<Blob | null>((resolve) => source.toBlob(resolve, "image/jpeg"));
  if (!blob) throw new Error("Could not encode a test frame");
  const jpeg = await blob.arrayBuffer();
  const canvas = document.createElement("canvas");
  const panel = document.createElement("div");
  panel.append(canvas);
  document.body.append(panel);
  const drawn = vi.fn();
  const painter = createPreviewFramePainter(canvas, drawn);
  vi.stubGlobal("WebSocket", StreamSocket);
  const client = createPreviewStreamClient(
    {
      access: {
        httpBase: "https://preview.test",
        wsBase: "wss://preview.test",
        query: {},
        credentials: true,
      },
      threadId: "helper",
      tabId: "tab",
      maxWidth: 800,
      maxHeight: 600,
    },
    {
      onFrame: painter.paint,
      onViewport: vi.fn(),
      onConnectedChange: vi.fn(),
      onUnauthorized: vi.fn(),
    },
  );
  const socket = StreamSocket.current;
  if (supervised) socket.receive(display);
  return {
    canvas,
    panel,
    socket,
    client,
    frame: () => StreamSocket.current.receive(jpeg.slice(0)),
    waitForDraws: (count: number) => expect.poll(() => drawn.mock.calls.length).toBe(count),
    [Symbol.dispose]() {
      client.stop();
      painter.stop();
      panel.remove();
      vi.unstubAllGlobals();
    },
  };
}

it("keeps ordinary T3 streams on transport ACKs alone", async () => {
  using stream = await viewer(false);
  stream.frame();
  await stream.waitForDraws(1);
  stream.panel.inert = true;
  stream.frame();
  await stream.waitForDraws(2);
  expect(stream.socket.sent).toEqual([ack, ack]);
});

it.each(["inert", "hidden", "aria-hidden", "data-nested-dialog-open", "style"])(
  "pauses a painted idle session when an ancestor sets %s and requires a fresh draw on return",
  async (attribute) => {
    using stream = await viewer();
    stream.frame();
    await stream.waitForDraws(1);
    stream.panel.setAttribute(attribute, attribute === "style" ? "visibility: hidden" : "true");
    await expect.poll(() => stream.socket.sent).toEqual([ack, painted(1), pause]);
    // A native resume while covered must not reactivate the viewer.
    stream.client.setPaused(true);
    stream.client.setPaused(false);
    expect(stream.socket.sent).toEqual([ack, painted(1), pause]);
    stream.panel.removeAttribute(attribute);
    await expect.poll(() => stream.socket.sent).toEqual([ack, painted(1), pause, resume]);
    stream.frame();
    await stream.waitForDraws(2);
    expect(stream.socket.sent).toEqual([ack, painted(1), pause, resume, ack, painted(2)]);
  },
);

it("keeps a native pause across uncovering the panel and ignores a buffered frame", async () => {
  using stream = await viewer();
  stream.frame();
  await stream.waitForDraws(1);
  stream.client.setPaused(true);
  stream.panel.inert = true;
  await Promise.resolve();
  stream.frame();
  stream.panel.inert = false;
  await Promise.resolve();
  expect(stream.socket.sent).toEqual([ack, painted(1), pause, ack]);
  stream.client.setPaused(false);
  await stream.waitForDraws(2);
  expect(stream.socket.sent).toEqual([ack, painted(1), pause, ack, resume]);
});

it("counts images only and confirms exactly the JPEGs the painter drew", async () => {
  using stream = await viewer();
  stream.socket.receive(new ArrayBuffer(0));
  stream.frame();
  stream.frame();
  stream.frame();
  expect(stream.socket.sent).toEqual([ack, ack, ack, ack]);
  await stream.waitForDraws(2);
  expect(stream.socket.sent).toEqual([ack, ack, ack, ack, painted(1), painted(3)]);
});

it("cannot confirm a failed decode or a first frame drawn while hidden", async () => {
  using stream = await viewer();
  stream.socket.receive(new Uint8Array([0xff]).buffer);
  stream.canvas.style.visibility = "hidden";
  stream.frame();
  await stream.waitForDraws(1);
  expect(stream.socket.sent).toEqual([ack, ack, pause]);
  stream.canvas.style.visibility = "visible";
  await expect.poll(() => stream.socket.sent).toEqual([ack, ack, pause, resume]);
  stream.frame();
  await stream.waitForDraws(2);
  expect(stream.socket.sent).toEqual([ack, ack, pause, resume, ack, painted(3)]);
});

it("cannot confirm a detached surface", async () => {
  using stream = await viewer();
  stream.canvas.remove();
  stream.frame();
  await stream.waitForDraws(1);
  expect(stream.socket.sent).toEqual([ack, pause]);
});

it("discards receipts for both in-flight and buffered frames across a pause", async () => {
  using stream = await viewer();
  stream.frame();
  stream.client.setPaused(true);
  stream.frame();
  stream.client.setPaused(false);
  await stream.waitForDraws(2);
  stream.frame();
  await stream.waitForDraws(3);
  expect(stream.socket.sent).toEqual([
    ack,
    { type: "pause" },
    ack,
    { type: "resume" },
    ack,
    painted(3),
  ]);
});

it("never confirms an old socket's decode and restarts numbering on reconnect", async () => {
  using stream = await viewer();
  {
    using _timers = fakeTimers();
    stream.frame();
    stream.socket.close();
    vi.advanceTimersByTime(500);
  }
  const next = StreamSocket.current;
  expect(next).not.toBe(stream.socket);
  next.receive(display);
  stream.frame();
  await stream.waitForDraws(2);
  expect(stream.socket.sent).toEqual([ack]);
  expect(next.sent).toEqual([ack, painted(1)]);
});
