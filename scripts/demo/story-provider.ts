// Story entry for the isolated offline child. It layers the demo story on the
// standard offline fixture: the guard, the empty driver graph and every startup
// check still come from ../fixture-child.ts, which this module imports last.
import { type EventEmitter } from "node:events";
import { registerHooks } from "node:module";

// A story clock lets a capture show the same dates on every run. It only moves
// forward, and only inside this child. Timers keep running on real time.
const clock = process.env.ECHO_STORY_CLOCK;
let setClock: (at: string) => boolean = () => false;
if (clock) {
  const RealDate = Date;
  let offset = RealDate.parse(clock) - RealDate.now();
  if (!Number.isFinite(offset) || offset < 0)
    throw new Error("The story clock must be in the future.");
  const now = () => RealDate.now() + offset;
  function StoryDate(...args: unknown[]) {
    if (!new.target) return new RealDate(now()).toString();
    return Reflect.construct(RealDate, args.length ? args : [now()], new.target);
  }
  Object.setPrototypeOf(StoryDate, RealDate);
  StoryDate.prototype = RealDate.prototype;
  StoryDate.now = now;
  StoryDate.parse = RealDate.parse;
  StoryDate.UTC = RealDate.UTC;
  globalThis.Date = StoryDate as DateConstructor;
  setClock = (at) => {
    const next = RealDate.parse(at) - RealDate.now();
    if (!Number.isFinite(next) || next < offset) return false;
    offset = next;
    return true;
  };
}

const server = new URL("../../.build/t3code/apps/server/src/", import.meta.url).href;
const composition = new URL("./story-composition.ts", import.meta.url).href;
const baseComposition = new URL("../fixture-composition.ts", import.meta.url).href;
const adapter = new URL("./story-adapter.ts", import.meta.url).href;
const composed = new Set([server + "provider/builtInDrivers.ts", server + "echo/EchoHostLive.ts"]);
const recorder = server + "orchestration-v2/testkit/CapturingCodexAdapter.ts";

// Registered before the fixture's own hook, so that hook still runs first and
// sees these results. The story composition imports both composed modules
// itself, which is what lets the fixture count its own aliases as installed.
registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context);
    const parent = context.parentURL;
    if (composed.has(result.url) && parent !== composition && parent !== baseComposition) {
      return { url: composition, shortCircuit: true };
    }
    if (result.url === recorder && parent !== adapter) {
      return { url: adapter, shortCircuit: true };
    }
    return result;
  },
});

// The fixture reads its start message with a listener it adds once its own imports
// have loaded. This module listens earlier, so a message that arrives in between
// would reach only this listener. Those are kept and delivered again as soon as
// the fixture starts to listen.
if (!process.send) throw new Error("Missing story fixture IPC.");
const send = process.send.bind(process);
type Request = { type: string; id: string; at: string; folder: string; title: string };
const early: Request[] = [];
process.on("newListener", (event) => {
  if (event !== "message" || !early.length) return;
  process.nextTick(() => {
    for (const input of early.splice(0)) (process as EventEmitter).emit("message", input);
  });
});

process.on("message", (input: Request) => {
  if (!String(input?.type).startsWith("story.")) {
    if (process.listenerCount("message") === 1) early.push(input);
    return;
  }
  if (input?.type === "story.clock") {
    send({ id: input.id, ok: setClock(input.at) });
    return;
  }
  if (input?.type !== "story.project") return;
  import(composition)
    .then((story) => story.createStoryProject(input.folder, input.title))
    .then(
      (project) => send({ id: input.id, project }),
      () => send({ id: input.id, error: "Could not create the story project." }),
    );
});

await import("../fixture-child.ts");
