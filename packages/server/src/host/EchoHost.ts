import type { AuthEnvironmentScope, EnvironmentId } from "@t3tools/contracts";

export interface EchoAuthenticatedUser {
  readonly sessionId: string;
  readonly subject: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}

/**
 * The ONLY contract between `@echo/server` and the Master T3 Code server process.
 * Implemented solely by `overlay/server/src/echo/EchoHostLive.ts`.
 */
export interface EchoHost {
  readonly echoHome: string;
  readonly masterEnvironmentId: EnvironmentId;
  readonly masterLoopbackUrl: string;
  readonly getMasterLoopbackToken: () => Promise<string>;
  readonly getSecret: (key: string) => Promise<string | null>;
  readonly setSecret: (key: string, value: string) => Promise<void>;
  readonly deleteSecret: (key: string) => Promise<void>;
  /** Registers or updates Echo's loopback MCP server entry for an orchestrator workspace in Master settings (I10). */
  readonly registerOrchestratorMcp: (input: {
    readonly workspacePath: string;
    readonly mcpUrl: string;
    readonly bearerToken: string;
  }) => Promise<void>;
  readonly revokeMasterSession: (sessionId: string) => Promise<boolean>;
}
