// The source of the story's custom widget, as a person would write it in Widget
// Studio. It reads Goals, checks and open Actions through the widget SDK and shows
// how close each Space is to the release. It prints no clock time, so the same
// story renders the same widget on every run.
export const RELEASE_READINESS_WIDGET = `import { defineWidget, ui } from "@echo/widget-sdk";
import type { WidgetContext, WidgetRenderOptions } from "@echo/widget-sdk";

interface Gate {
  readonly space: string;
  readonly goal: string;
  readonly met: number;
  readonly total: number;
}

interface Readiness {
  readonly gates: ReadonlyArray<Gate>;
  readonly met: number;
  readonly total: number;
  readonly waiting: number;
}

export default defineWidget<Readiness>({
  async read(ctx: WidgetContext): Promise<Readiness> {
    const [spaces, goals, checks, open] = await Promise.all([
      ctx.echo?.spaces() ?? Promise.resolve([]),
      ctx.echo?.goals() ?? Promise.resolve([]),
      ctx.echo?.checks() ?? Promise.resolve([]),
      ctx.echo?.actions({ status: "open" }) ?? Promise.resolve([]),
    ]);
    const names = new Map(spaces.map((space) => [space.id, space.name]));
    const gates = goals
      .filter((goal) => goal.status === "active")
      .map((goal) => {
        const own = checks.filter((check) => check.goalId === goal.id && check.status === "active");
        return {
          space: names.get(goal.spaceId) ?? "Space",
          goal: goal.title,
          met: own.filter((check) => check.met).length,
          total: own.length,
        };
      })
      .filter((gate) => gate.total > 0);
    return {
      gates,
      met: gates.reduce((sum, gate) => sum + gate.met, 0),
      total: gates.reduce((sum, gate) => sum + gate.total, 0),
      waiting: open.length,
    };
  },
  render(data: Readiness, { size }: WidgetRenderOptions) {
    const gates = data.gates ?? [];
    const ready = data.total > 0 && data.met === data.total;
    if (size === "s") {
      return ui.stat(data.met + " of " + data.total, "Release checks met", {
        tone: ready ? "ok" : "warn",
      });
    }
    if (gates.length === 0) return ui.empty("No active Goals gate this release.");
    return ui.stack(
      [
        ui.row(
          [
            ui.stat(data.met + " of " + data.total, "Checks met", { tone: ready ? "ok" : "neutral" }),
            ui.stat(String(data.waiting), "Waiting on you", {
              tone: data.waiting > 0 ? "warn" : "ok",
            }),
            ui.stat(String(gates.length), "Open Goals", { tone: "neutral" }),
          ],
          "sm",
        ),
        ...gates.map((gate) =>
          ui.progress(
            gate.space + " · " + gate.goal,
            (100 * gate.met) / gate.total,
            gate.met + " of " + gate.total,
          ),
        ),
      ],
      { direction: "vertical", gap: "sm" },
    );
  },
});
`;
