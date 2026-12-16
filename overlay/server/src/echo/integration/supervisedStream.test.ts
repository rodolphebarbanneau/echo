import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { supervisedBrowserThreadId } from "@echo/server";
import {
  EnvironmentId,
  ProviderInstanceId,
  SERVER_BROWSER_AUTOMATION_CLIENT_ID,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServer } from "effect/http";
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { SessionStore } from "../../auth/SessionStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as PreviewAutomationBroker from "../../mcp/PreviewAutomationBroker.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as PreviewManager from "../../preview/Manager.ts";
import { ServerBrowser, type ServerBrowserViewerOutput } from "../../preview/ServerBrowser.ts";
import { toOperationError } from "../../preview/ServerBrowserPage.ts";
import { routeLayer } from "../../preview/ServerBrowserStream.ts";
import { SessionControl } from "../../preview/SessionControl.ts";
import { bindSupervisedViewer, invalidateViewer, withSupervision } from "./supervisedPreview.ts";

it.effect("publishes the helper's first blank tab as a server stream even on desktop", () =>
  Effect.gen(function* () {
    const manager = yield* PreviewManager.PreviewManager;
    const opened = yield* manager.subscribeEvents;
    const threadId = supervisedBrowserThreadId("desktop-helper");
    const snapshot = yield* manager.open({ threadId, runtime: "server", automationOwner: "owner" });
    expect(snapshot).toMatchObject({ headless: true, navStatus: { _tag: "Idle" } });
    expect(yield* PubSub.take(opened)).toMatchObject({
      type: "opened",
      snapshot: { headless: true },
    });
    const ordinary = yield* manager.open({
      threadId: ThreadId.make("ordinary"),
      runtime: "server",
    });
    expect(ordinary.headless).toBeUndefined();
  }).pipe(
    Effect.provide(
      PreviewManager.layer.pipe(
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "echo-preview-test-" })),
        Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("passes a missing display explanation through the native automation broker", () =>
  Effect.gen(function* () {
    const broker = yield* PreviewAutomationBroker.make;
    const environmentId = EnvironmentId.make("local");
    const threadId = supervisedBrowserThreadId("disconnected-helper");
    const clientId = SERVER_BROWSER_AUTOMATION_CLIENT_ID;
    const events = yield* broker.connect({ clientId, environmentId }, { preferred: true });
    yield* Stream.runForEach(events, (event) =>
      Effect.gen(function* () {
        if (event.type === "connected") return;
        const { request, connectionId } = event;
        const tab = {
          threadId,
          tabId: "blank",
          closing: false,
          viewers: new Set<never>(),
          control: new SessionControl(request.agentSessionId ?? null),
        };
        const dispatch = withSupervision(new Map([[tab.tabId, tab]]), async () => {
          throw new Error("Unexpected page read");
        });
        const error = yield* Effect.flip(
          Effect.tryPromise({
            try: () => dispatch(request, performance.now() + request.timeoutMs),
            catch: toOperationError,
          }).pipe(Effect.asVoid),
        );
        yield* broker.respond({
          clientId,
          connectionId,
          requestId: request.requestId,
          ok: false,
          error: { _tag: error.tag, message: error.message, detail: error.detail },
        });
      }),
    ).pipe(Effect.forkScoped);
    yield* Effect.yieldNow;
    const failure = yield* Effect.flip(
      broker.invoke<void>({
        scope: {
          environmentId,
          requestNamespace: "helper",
          thread: {
            threadId,
            providerSessionId: "helper",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          capabilities: new Set(["preview"] as const),
          issuedAt: 1,
        },
        operation: "snapshot",
        input: {},
      }),
    );
    expect(failure.message).toContain("No viewer is connected");
    expect(failure.message).toContain("Actions → By you");
    expect(failure.message).not.toContain("fresh snapshot");
  }).pipe(Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer))),
);

// The empty latency probe and image receipt have their own transport ACKs.
// Neither proves the viewer could actually decode and draw the image.
it.effect.each([true, false])(
  "requires a paint receipt from an interactive viewer over WebSocket (interactive=%s)",
  (interactive) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make(supervisedBrowserThreadId("stream-test"));
      const tabId = "shared";
      const agentSessionId = "helper";
      const viewer = { canOperate: false, paused: false };
      const tab = {
        threadId,
        tabId,
        closing: false,
        control: new SessionControl(agentSessionId),
        viewers: new Set([viewer]),
      };
      const dispatch = withSupervision(new Map([[tabId, tab]]), async () => {
        throw new Error("Status must never inspect a page");
      });
      const status = () =>
        Effect.promise(() =>
          dispatch(
            {
              threadId,
              tabId,
              agentSessionId,
              operation: "status",
              input: {},
              requestId: "status",
              timeoutMs: 1000,
            },
            performance.now() + 1000,
          ),
        );
      const output = yield* Queue.make<ServerBrowserViewerOutput>();
      const barriers = yield* Queue.make<number>();
      const image = new Uint8Array([255, 216, 255, 217]);
      yield* Queue.offer(output, { _tag: "frame", data: image, ack: Effect.void });
      const browser = Layer.succeed(ServerBrowser, {
        clearProfile: () => Effect.void,
        profileReporter: Effect.succeed(() => Effect.void),
        openDownload: () => Effect.succeedNone,
        answerFileChooser: () => Effect.succeed(false),
        attachViewer: (input) =>
          Effect.sync(() => {
            expect(input.threadId).toBe(threadId);
            expect(input.tabId).toBe(tabId);
            viewer.canOperate = input.canOperate;
            bindSupervisedViewer(output, viewer, tab);
            return {
              output,
              setPaused: (paused) =>
                Effect.sync(() => {
                  if (paused) invalidateViewer(viewer);
                  viewer.paused = paused;
                }),
              input: () => Effect.void,
              setFrameCap: (width) => Queue.offer(barriers, width).pipe(Effect.asVoid),
            };
          }),
      });
      const auth = yield* Layer.build(
        EnvironmentAuth.layer.pipe(
          Layer.provide(ManagedPolicy.layerTest()),
          Layer.provide(SqlitePersistence.layerMemory),
          Layer.provide(ServerSecretStore.layer),
          Layer.provide(ServerEnvironment.layerIdentity),
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "echo-preview-test-" })),
          Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
        ),
      );
      const authority = Context.get(auth, EnvironmentAuth.EnvironmentAuth);
      const session = yield* authority.issueSession();
      const verified = yield* Context.get(auth, SessionStore).verify(session.token);
      const ticket = yield* authority.issueWebSocketTicket(verified, { use: "media" });
      const platform = NodeHttpPlatform.layer.pipe(Layer.provideMerge(NodeServices.layer));
      const services = yield* Layer.build(
        HttpRouter.serve(routeLayer.pipe(Layer.provide(browser), Layer.provide(platform)), {
          disableListenLog: true,
        }).pipe(
          Layer.provideMerge(NodeHttpServer.layerTest),
          Layer.provide(Layer.succeedContext(auth)),
        ),
      );
      const address = HttpServer.formatAddress(
        Context.get(services, HttpServer.HttpServer).address,
      );
      const url = new URL("/api/preview-stream/ws", address);
      url.protocol = "ws:";
      url.search = new URLSearchParams({
        threadId,
        tabId,
        interactive: String(interactive),
        wsTicket: Redacted.value(ticket.ticket),
      }).toString();
      const received = Promise.withResolvers<void>();
      const socket = yield* Effect.acquireRelease(
        Effect.sync(() => new WebSocket(url)),
        (ws) => Effect.sync(() => ws.close()),
      );
      socket.binaryType = "arraybuffer";
      const sizes: number[] = [];
      let requestedPaint = false;
      socket.addEventListener("error", () => received.reject(new Error("Stream failed")));
      socket.addEventListener("message", ({ data }) => {
        if (!(data instanceof ArrayBuffer)) {
          if (JSON.parse(data).type === "echoDisplay") requestedPaint = true;
          return;
        }
        sizes.push(data.byteLength);
        if (data.byteLength) received.resolve();
      });
      yield* Effect.promise(() => received.promise);
      expect(sizes).toEqual([0, image.length]);
      expect(viewer.canOperate).toBe(interactive);
      expect(requestedPaint).toBe(interactive);
      // Frame caps travel on the same socket. Each is a barrier for the ACK
      // just before it, including on read-only connections.
      for (const width of [800, 900]) {
        socket.send(JSON.stringify({ type: "ack" }));
        socket.send(JSON.stringify({ type: "frameCap", maxWidth: width, maxHeight: 600 }));
        expect(yield* Queue.take(barriers)).toBe(width);
        expect(yield* status()).toMatchObject({ visible: false, tabId });
      }
      if (!interactive) return;
      socket.send(JSON.stringify({ type: "echoPainted", sequence: 1 }));
      socket.send(JSON.stringify({ type: "frameCap", maxWidth: 1000, maxHeight: 600 }));
      expect(yield* Queue.take(barriers)).toBe(1000);
      expect(yield* status()).toMatchObject({ visible: true, tabId });
      socket.send(JSON.stringify({ type: "pause" }));
      socket.send(JSON.stringify({ type: "resume" }));
      socket.send(JSON.stringify({ type: "echoPainted", sequence: 1 }));
      socket.send(JSON.stringify({ type: "frameCap", maxWidth: 1100, maxHeight: 600 }));
      expect(yield* Queue.take(barriers)).toBe(1100);
      expect(yield* status()).toMatchObject({ visible: false, tabId });
    }),
);
