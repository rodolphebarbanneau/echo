import type { AuthEnvironmentScope } from "@t3tools/contracts";
import type {
  EffectPayload,
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
} from "@echo/contracts";
import type { EchoHost } from "../host/EchoHost.ts";
import type { EchoStore } from "../persistence/EchoStore.ts";
import type {
  GatewayDiffSnapshot,
  GatewayPullRequestState,
  GatewayShellDelta,
  GatewayThreadDigest,
  GatewayThreadShell,
  T3Gateway,
} from "./T3Gateway.ts";

/**
 * Live gateway talking to stock worker T3 Code servers and the Master loopback server
 * via T3 Code's authenticated HTTP & MCP APIs.
 */
export class T3GatewayLive implements T3Gateway {
  private readonly host: EchoHost;
  private readonly store: EchoStore;

  constructor(host: EchoHost, store: EchoStore) {
    this.host = host;
    this.store = store;
  }

  private async resolveEndpoint(environmentId: EnvironmentId): Promise<{
    readonly endpointUrl: string;
    readonly token: string;
  }> {
    if (environmentId === this.host.masterEnvironmentId) {
      return {
        endpointUrl: this.host.masterLoopbackUrl,
        token: await this.host.getMasterLoopbackToken(),
      };
    }
    const env = this.store.getEnvironment(environmentId);
    if (!env || env.status === "removed") {
      throw new Error(`Worker environment not registered: ${environmentId}`);
    }
    const token = await this.host.getSecret(env.sessionSecretRef);
    if (!token) {
      throw new Error(`Missing stored session credential for worker ${env.name} (${environmentId})`);
    }
    return { endpointUrl: env.endpointUrl.replace(/\/$/u, ""), token };
  }

  private async fetchJson<T>(
    endpointUrl: string,
    path: string,
    token: string,
    init?: RequestInit,
  ): Promise<T> {
    const response = await fetch(`${endpointUrl}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    if (!response.ok) {
      const body = await response.text().catch(() => response.statusText);
      throw new Error(`T3 server ${path} returned ${response.status}: ${body}`);
    }
    return (await response.json()) as T;
  }

  async redeemPairingUrl(pairingUrl: string): Promise<{
    readonly environmentId: EnvironmentId;
    readonly endpointUrl: string;
    readonly name: string;
    readonly sessionToken: string;
    readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
    readonly t3Version: string | null;
    readonly capabilities: ReadonlyArray<string>;
  }> {
    const parsed = new URL(pairingUrl);
    const credential =
      parsed.searchParams.get("token") ??
      parsed.searchParams.get("code") ??
      parsed.hash.replace(/^#(?:token=)?/u, "");
    const endpointUrl = parsed.origin;

    const exchange = await fetch(`${endpointUrl}/api/auth/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        credential,
        client: { label: "Echo Master", surface: "server" },
      }),
    });
    if (!exchange.ok) {
      throw new Error(`Pairing exchange failed on ${endpointUrl} (${exchange.status})`);
    }
    const data = (await exchange.json()) as {
      readonly accessToken?: string;
      readonly token?: string;
      readonly environmentId?: string;
      readonly environmentName?: string;
      readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
      readonly serverVersion?: string;
      readonly capabilities?: ReadonlyArray<string>;
    };
    const sessionToken = data.accessToken ?? data.token;
    if (!sessionToken) {
      throw new Error("Worker did not return a session token during pairing exchange.");
    }
    return {
      environmentId: (data.environmentId ?? parsed.hostname) as EnvironmentId,
      endpointUrl,
      name: data.environmentName ?? parsed.hostname,
      sessionToken,
      scopes: data.scopes ?? [],
      t3Version: data.serverVersion ?? null,
      capabilities: data.capabilities ?? [],
    };
  }

  async createScopedPairingCredential(input: {
    readonly environmentId: EnvironmentId;
    readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
    readonly label: string;
  }): Promise<{ readonly pairingUrl: string; readonly sessionId: string }> {
    const { endpointUrl, token } = await this.resolveEndpoint(input.environmentId);
    const res = await this.fetchJson<{
      readonly pairingUrl?: string;
      readonly credential?: string;
      readonly id?: string;
    }>(endpointUrl, "/api/auth/pairing-links", token, {
      method: "POST",
      body: JSON.stringify({
        scopes: input.scopes,
        label: input.label,
      }),
    });
    return {
      pairingUrl: res.pairingUrl ?? `${endpointUrl}/pair?token=${encodeURIComponent(res.credential ?? "")}`,
      sessionId: res.id ?? `grant_${Date.now()}`,
    };
  }

  async revokeWorkerSession(
    environmentId: EnvironmentId,
    workerSessionId: string,
  ): Promise<boolean> {
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    await this.fetchJson(
      endpointUrl,
      `/api/auth/sessions/${encodeURIComponent(workerSessionId)}/revoke`,
      token,
      { method: "POST" },
    );
    return true;
  }

  async pollShellDelta(environmentId: EnvironmentId, cursor: number): Promise<GatewayShellDelta> {
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    const query = cursor > 0 ? `?resumeFrom=${cursor}` : "";
    const snap = await this.fetchJson<{
      readonly snapshotSequence?: number;
      readonly threads?: ReadonlyArray<Record<string, unknown>>;
    }>(endpointUrl, `/api/orchestration/shell-snapshot${query}`, token);

    const threads: Array<GatewayThreadShell> = (snap.threads ?? []).map((t) => ({
      environmentId,
      threadId: String(t.id ?? t.threadId) as ThreadId,
      projectId: (t.projectId as ProjectId | null) ?? null,
      title: String(t.title ?? "Untitled thread"),
      status: (t.status as GatewayThreadShell["status"]) ?? "idle",
      latestRunId: (t.latestRunId as RunId | null) ?? null,
      branch: (t.branch as string | null) ?? null,
      pendingRequests: Array.isArray(t.pendingRequests)
        ? (t.pendingRequests as GatewayThreadShell["pendingRequests"])
        : [],
      updatedAt: String(t.updatedAt ?? new Date().toISOString()),
    }));

    return {
      environmentId,
      cursor: snap.snapshotSequence ?? cursor,
      threads,
    };
  }

  async readThreadDigest(
    environmentId: EnvironmentId,
    threadId: ThreadId,
    maxChars: number,
  ): Promise<GatewayThreadDigest> {
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    const snap = await this.fetchJson<{
      readonly projection?: {
        readonly thread?: { readonly title?: string; readonly status?: string };
        readonly items?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>;
      };
    }>(endpointUrl, `/api/orchestration/threads/${encodeURIComponent(threadId)}/snapshot`, token);

    const items = snap.projection?.items ?? [];
    const lastAssistant = [...items]
      .reverse()
      .find((item) => item.type === "assistant_message" && typeof item.text === "string");
    const rawReply = lastAssistant?.text ?? "";
    return {
      environmentId,
      threadId,
      title: snap.projection?.thread?.title ?? threadId,
      status: snap.projection?.thread?.status ?? "idle",
      latestReply: rawReply.slice(0, maxChars),
      pendingRequests: [],
      changedFiles: [],
      pullRequests: [],
    };
  }

  async readThreadDiff(
    environmentId: EnvironmentId,
    threadId: ThreadId,
    runId?: RunId,
  ): Promise<GatewayDiffSnapshot> {
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    const suffix = runId ? `?runId=${encodeURIComponent(runId)}` : "";
    const diff = await this.fetchJson<Partial<GatewayDiffSnapshot>>(
      endpointUrl,
      `/api/orchestration/threads/${encodeURIComponent(threadId)}/diff${suffix}`,
      token,
    );
    return {
      repository: diff.repository ?? "",
      fromBranch: diff.fromBranch ?? "",
      toBranch: diff.toBranch ?? "main",
      additions: diff.additions ?? 0,
      deletions: diff.deletions ?? 0,
      files: diff.files ?? [],
      patch: diff.patch ?? "",
      truncated: diff.truncated ?? false,
    };
  }

  async readPullRequest(
    environmentId: EnvironmentId,
    projectId: ProjectId,
    pullRequestNumber: number,
  ): Promise<GatewayPullRequestState | null> {
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    try {
      return await this.fetchJson<GatewayPullRequestState>(
        endpointUrl,
        `/api/pull-requests/${encodeURIComponent(projectId)}/${pullRequestNumber}`,
        token,
      );
    } catch {
      return null;
    }
  }

  async checkFileExists(
    environmentId: EnvironmentId,
    projectId: ProjectId,
    relativePath: string,
  ): Promise<boolean> {
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    try {
      const meta = await this.fetchJson<{ readonly exists?: boolean }>(
        endpointUrl,
        `/api/projects/${encodeURIComponent(projectId)}/file-metadata?path=${encodeURIComponent(relativePath)}`,
        token,
      );
      return meta.exists === true;
    } catch {
      return false;
    }
  }

  async runApprovedCommand(
    environmentId: EnvironmentId,
    projectId: ProjectId,
    command: string,
    timeoutMs: number,
  ): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    return this.fetchJson(endpointUrl, `/api/projects/${encodeURIComponent(projectId)}/exec`, token, {
      method: "POST",
      body: JSON.stringify({ command, timeoutMs }),
    });
  }

  async executeEffect(
    effect: EffectPayload,
    t3CommandId: string,
  ): Promise<{ readonly threadId?: ThreadId; readonly detail?: string }> {
    const { endpointUrl, token } = await this.resolveEndpoint(effect.environmentId);
    return this.fetchJson(endpointUrl, "/api/orchestration/commands", token, {
      method: "POST",
      body: JSON.stringify({ commandId: t3CommandId, effect }),
    });
  }

  async askSideChat(input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly question: string;
  }): Promise<{ readonly answer: string; readonly sideChatThreadId: ThreadId | null }> {
    const digest = await this.readThreadDigest(input.environmentId, input.threadId, 4_000);
    return {
      answer: digest.latestReply
        ? `From ${digest.title} (${digest.status}): ${digest.latestReply.slice(0, 600)}`
        : `Thread ${digest.title} is currently ${digest.status} with no recent assistant text.`,
      sideChatThreadId: null,
    };
  }

  async sendMasterOrchestratorWake(input: {
    readonly orchestratorThreadId: ThreadId | null;
    readonly workspacePath: string;
    readonly provider: string;
    readonly model: string;
    readonly prompt: string;
  }): Promise<{ readonly threadId: ThreadId; readonly runId: RunId }> {
    const { endpointUrl, token } = await this.resolveEndpoint(this.host.masterEnvironmentId);
    return this.fetchJson(endpointUrl, "/api/orchestration/orchestrator-wake", token, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }
}
