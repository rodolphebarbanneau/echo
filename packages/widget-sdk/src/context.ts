import type {
  Action,
  Space,
  EnvironmentId,
  FleetEnvironment,
  Goal,
  GoalCheck,
  ThreadId,
  WidgetSize,
} from "@echo/contracts";

/** The host deliberately omits endpoint addresses, grants and credential references. */
export type WidgetEnvironmentSummary = Pick<
  FleetEnvironment,
  "environmentId" | "name" | "role" | "status" | "t3Version" | "lastSeenAt"
>;

export interface WidgetThreadSummary {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly status: string;
  readonly updatedAt: string;
}

export interface WidgetPullRequestSummary {
  readonly repository: string;
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly checksState: string;
  readonly url: string;
  readonly updatedAt: string;
}

export interface WidgetIssueSummary {
  readonly key: string;
  readonly title: string;
  readonly state: string;
  readonly url: string;
}

export interface WidgetUsageSummary {
  readonly provider: string;
  readonly label: string;
  readonly sessionPercent: number;
  readonly resetsAt: string | null;
}

export interface WidgetT3ReadContext {
  readonly threads: (filter?: {
    readonly status?: string;
  }) => Promise<ReadonlyArray<WidgetThreadSummary>>;
  readonly pullRequests: (filter?: {
    readonly state?: "open" | "closed" | "merged";
  }) => Promise<ReadonlyArray<WidgetPullRequestSummary>>;
  readonly issues: (filter?: {
    readonly state?: "open" | "closed";
  }) => Promise<ReadonlyArray<WidgetIssueSummary>>;
  readonly usage: () => Promise<ReadonlyArray<WidgetUsageSummary>>;
  readonly environments: () => Promise<ReadonlyArray<WidgetEnvironmentSummary>>;
  readonly getState?: () => Promise<Record<string, unknown>>;
}

export interface WidgetEchoReadContext {
  readonly spaces: () => Promise<ReadonlyArray<Space>>;
  readonly goals: () => Promise<ReadonlyArray<Goal>>;
  readonly checks: () => Promise<ReadonlyArray<GoalCheck>>;
  readonly actions: (filter?: {
    readonly status?: Action["status"];
  }) => Promise<ReadonlyArray<Action>>;
  readonly getState?: () => Promise<Record<string, unknown>>;
}

export interface WidgetHttpContext {
  readonly get: (
    url: string,
    headers?: Record<string, string>,
  ) => Promise<{
    readonly status: number;
    readonly text: string;
    readonly json: () => unknown;
  }>;
  readonly getJson?: (url: string, headers?: Record<string, string>) => Promise<unknown>;
  readonly getText?: (url: string, headers?: Record<string, string>) => Promise<string>;
}

export interface WidgetMcpContext {
  readonly call: (server: string, tool: string, args?: Record<string, unknown>) => Promise<unknown>;
}

export interface WidgetExecContext {
  readonly run: (
    command: string,
    args: ReadonlyArray<string>,
  ) => Promise<{
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
  }>;
}

export interface WidgetContext<TConfig = Record<string, unknown>> {
  readonly config: TConfig;
  readonly now: string;
  readonly size: WidgetSize;
  readonly t3?: WidgetT3ReadContext;
  readonly echo?: WidgetEchoReadContext;
  readonly http?: WidgetHttpContext;
  readonly mcp?: WidgetMcpContext;
  readonly exec?: WidgetExecContext;
}

export interface WidgetRenderOptions<TConfig = Record<string, unknown>> {
  readonly size: WidgetSize;
  readonly config: TConfig;
}
