// oxlint-disable effecttsgo/node-builtin-import -- one local workspace move before Master services start.
import * as Fs from "node:fs";
import * as Path from "node:path";
import { orchestratorTitle, widgetBuilderTitle, widgetDisplayTitle } from "@echo/contracts";
import { isSpaceWorkspaceId } from "../engine/OrchestratorThreads.ts";
import type { EchoHost } from "../host/EchoHost.ts";
import type { OrchestrationStore } from "./OrchestrationStore.ts";

function directoryExists(path: string): boolean {
  const stat = Fs.lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`Expected an Echo workspace directory at ${path}.`);
  }
  return true;
}

function childDirectory(parent: string, name: string) {
  const path = Path.resolve(parent, name);
  if (Path.dirname(path) !== parent || Path.basename(path) !== name) {
    throw new Error(`Invalid internal workspace name: ${name}`);
  }
  return path;
}

/**
 * Schema 9 can be applied offline. Leave its marker until the Master has also
 * moved the workspace and reconciled the native Projects. Every step may be retried.
 */
export async function migrateRootWorkspace(
  host: Pick<EchoHost, "echoHome" | "syncInternalThreadTitle">,
  store: OrchestrationStore,
): Promise<void> {
  const db = store.database.db;
  if (!db.prepare("SELECT 1 FROM schema_meta WHERE key = 'root_workspace_pending'").get()) return;

  const parent = Path.resolve(host.echoHome, "orchestrators");
  const builders = Path.resolve(host.echoHome, "widget-builders");
  const previous = Path.join(parent, "home");
  const current = Path.join(parent, "root");
  const spaces = store.listSpaces();
  const widgets = store.boards.listWidgets();
  const workspaces = [
    {
      workspacePath: current,
      previousWorkspacePath: previous,
      existingThreadId: store.getRootOrchestratorThreadId(),
      title: orchestratorTitle(null),
    },
    ...spaces.map((space) => {
      if (!isSpaceWorkspaceId(space.id) || space.id.toLowerCase() === "home") {
        throw new Error(`Space ID conflicts with an internal workspace: ${space.id}`);
      }
      return {
        workspacePath: childDirectory(parent, space.id),
        existingThreadId: space.orchestratorThreadId,
        title: orchestratorTitle(space.name),
      };
    }),
    ...widgets
      .filter((widget) => widget.kind === "custom")
      .map((widget) => ({
        workspacePath: childDirectory(builders, widget.slug),
        existingThreadId: widget.builderThreadId ?? null,
        title: widgetBuilderTitle(widgetDisplayTitle(widget)),
      })),
  ];

  directoryExists(parent);
  const oldExists = directoryExists(previous);
  const newExists = directoryExists(current);
  if (oldExists && newExists) {
    throw new Error(
      `Cannot migrate Echo with both ${previous} and ${current} present. Resolve the workspace conflict and restart.`,
    );
  }
  if (oldExists) Fs.renameSync(previous, current);
  for (const workspace of workspaces) {
    await host.syncInternalThreadTitle?.(workspace);
  }
  db.prepare("DELETE FROM schema_meta WHERE key = 'root_workspace_pending'").run();
}
