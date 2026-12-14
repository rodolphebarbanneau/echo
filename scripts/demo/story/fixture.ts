import type { ChildProcess } from "node:child_process";
import { launchFixture, requestFixture, type StoryFixtureOptions } from "../../offline/provider.ts";
export type StoryFixture = ReturnType<typeof launchFixture>;

export function launchStoryFixture(
  root: string,
  port: number,
  options: StoryFixtureOptions = {},
): StoryFixture {
  return launchFixture(root, port, "server", options);
}

export interface StoryProject {
  readonly environmentId: string;
  readonly projectId: string;
}

/** Creates an empty native Project in the disposable home. `folder` is relative to its projects directory. */
export function storyProject(
  child: ChildProcess,
  folder: string,
  title: string,
): Promise<StoryProject> {
  return requestFixture(
    child,
    { type: "story.project", folder, title },
    (response) => response.project,
  );
}

/** Moves the child's clock forward. Returns false when no story clock is installed. */
export function storyClock(child: ChildProcess, at: string) {
  return requestFixture(child, { type: "story.clock", at }, (response) =>
    typeof response.ok === "boolean" ? response.ok : undefined,
  );
}
