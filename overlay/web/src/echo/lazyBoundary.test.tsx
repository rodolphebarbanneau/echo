import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import { createLazyBoundary } from "./lazyBoundary";

function View({ title }: { readonly title: string }) {
  return <h1>{title}</h1>;
}

describe("lazy shell boundaries", () => {
  it("shares a preload with the required render and confines its fallback to the view", async () => {
    const pending = Promise.withResolvers<{ default: typeof View }>();
    const load = vi.fn(() => pending.promise);
    const required = vi.fn();
    const Boundary = createLazyBoundary(load, {
      renderFallback: ({ title }) => <span>Opening {title}</span>,
      trackRequired: (request) => {
        required();
        return request();
      },
    });
    expect(load).not.toHaveBeenCalled();
    Boundary.preload();
    Boundary.preload();
    expect(required).not.toHaveBeenCalled();
    expect(
      renderToStaticMarkup(
        <main>
          <Boundary title="Board" />
        </main>,
      ),
    ).toBe("<main><span>Opening Board</span></main>");
    expect(required).toHaveBeenCalledTimes(1);
    pending.resolve({ default: View });
    const stream = await renderToReadableStream(<Boundary title="Board" />);
    await stream.allReady;
    expect(await new Response(stream).text()).toContain("<h1>Board</h1>");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("retries a failed speculative import when the user actually opens the view", async () => {
    const load = vi.fn(async () => ({ default: View })).mockRejectedValueOnce(new Error("offline"));
    let speculative: Promise<unknown> | undefined;
    const Boundary = createLazyBoundary(load, {
      preload: (request) => {
        speculative = request();
      },
    });
    Boundary.preload();
    await expect(speculative).rejects.toThrow("offline");
    const stream = await renderToReadableStream(<Boundary title="Goal" />);
    await stream.allReady;
    expect(await new Response(stream).text()).toContain("<h1>Goal</h1>");
    expect(load).toHaveBeenCalledTimes(2);
  });
});
