import * as Crypto from "node:crypto";
import { execFile } from "node:child_process";
import * as Fs from "node:fs";
import * as Path from "node:path";
import { promisify } from "node:util";
import {
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  AuthTokenExchangeGrantType,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  ORCHESTRATION_V2_WS_METHODS,
  WS_METHODS,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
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
  GatewayPendingRequest,
  GatewayPullRequestState,
  GatewayShellDelta,
  GatewayThreadDigest,
  GatewayThreadShell,
  T3Gateway,
} from "./T3Gateway.ts";

const execFileAsync = promisify(execFile);

const HTTP_FETCH_TIMEOUT_MS = 15_000;
const WS_RPC_TIMEOUT_MS = 30_000;

export function mapT3ShellStatus(status: string | undefined | null): GatewayThreadShell["status"] {
  switch (status) {
    case "queued":
    case "preparing":
    case "starting":
    case "running":
      return "working";
    case "waiting":
      return "waiting";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
    case "rolled_back":
      return "cancelled";
    default:
      return "idle";
  }
}

export function normalizeCapabilities(raw: unknown): ReadonlyArray<string> {
  if (Array.isArray(raw)) {
    return raw.filter((v): v is string => typeof v === "string");
  }
  if (raw && typeof raw === "object") {
    return Object.entries(raw as Record<string, unknown>)
      .filter(([, value]) => Boolean(value))
      .map(([key]) => key);
  }
  return [];
}

function extractUnifiedDiffPath(line: string): string | null {
  // Quoted git path form: diff --git "a/path with spaces" "b/path with spaces"
  const quoted = /^diff --git "(?:a\/)?(?:\\.|[^"\\])*" "b\/((?:\\.|[^"\\])*)"$/u.exec(line);
  if (quoted?.[1]) {
    return quoted[1].replace(/\\(["\\])/gu, "$1");
  }
  const plain = /^diff --git a\/.+ b\/(.+)$/u.exec(line);
  return plain?.[1] ?? null;
}

export function parseUnifiedDiffStats(diffText: string): {
  readonly files: ReadonlyArray<{ readonly path: string; readonly additions: number; readonly deletions: number }>;
  readonly additions: number;
  readonly deletions: number;
} {
  const files: Array<{ path: string; additions: number; deletions: number }> = [];
  let current: { path: string; additions: number; deletions: number } | null = null;
  let inHunk = false;
  let totalAdditions = 0;
  let totalDeletions = 0;

  for (const line of diffText.split(/\r?\n/u)) {
    const extractedPath = extractUnifiedDiffPath(line);
    if (extractedPath !== null) {
      current = { path: extractedPath, additions: 0, deletions: 0 };
      files.push(current);
      inHunk = false;
      continue;
    }
    if (!current) continue;
    if (line.startsWith("@@ ")) {
      inHunk = true;
      continue;
    }
    if (!inHunk) {
      // Skip diff metadata headers (index, --- a/..., +++ b/..., etc.) before hunks start
      if (
        line.startsWith("+++") ||
        line.startsWith("---") ||
        line.startsWith("index ") ||
        line.startsWith("old mode ") ||
        line.startsWith("new mode ") ||
        line.startsWith("new file ") ||
        line.startsWith("deleted file ") ||
        line.startsWith("similarity ") ||
        line.startsWith("rename ") ||
        line.startsWith("Binary files ")
      ) {
        continue;
      }
    }
    if (line.startsWith("+")) {
      current.additions += 1;
      totalAdditions += 1;
    } else if (line.startsWith("-")) {
      current.deletions += 1;
      totalDeletions += 1;
    }
  }

  return { files, additions: totalAdditions, deletions: totalDeletions };
}

function collectTurnItems(projection: Record<string, unknown> | undefined): ReadonlyArray<Record<string, unknown>> {
  if (!projection) return [];
  const items: Array<Record<string, unknown>> = [];
  const seenIds = new Set<string>();
  const pushItem = (raw: unknown) => {
    if (!raw || typeof raw !== "object") return;
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id : "";
    if (id && seenIds.has(id)) return;
    if (id) seenIds.add(id);
    items.push(item);
  };
  if (Array.isArray(projection.turnItems)) {
    for (const item of projection.turnItems) pushItem(item);
  }
  if (Array.isArray(projection.visibleTurnItems)) {
    for (const row of projection.visibleTurnItems) {
      if (row && typeof row === "object" && "item" in (row as Record<string, unknown>)) {
        pushItem((row as Record<string, unknown>).item);
      }
    }
  }
  return items;
}

export function extractPendingRequestDetail(
  threadTitle: string,
  isWorkflow: boolean,
  pendingSummary: Record<string, unknown>,
  projection?: Record<string, unknown>,
  fallbackMessageText?: string,
): GatewayPendingRequest {
  const requestId = String(pendingSummary.id ?? pendingSummary.requestId ?? "");
  const rawKind = String(pendingSummary.kind ?? "");
  const isApproval =
    rawKind === "command" ||
    rawKind === "file-change" ||
    rawKind === "file-read" ||
    rawKind === "permission" ||
    rawKind === "approval";
  const kind: GatewayPendingRequest["kind"] = isApproval ? "approval" : "input";
  const source: GatewayPendingRequest["source"] = isWorkflow ? "t3_workflow" : "t3_request";

  const items = collectTurnItems(projection);
  const matchingItem = items.find((item) => {
    const type = item.type;
    if (type !== "approval_request" && type !== "user_input_request") return false;
    return String(item.requestId ?? "") === requestId;
  });

  if (matchingItem?.type === "approval_request") {
    const prompt = typeof matchingItem.prompt === "string" ? matchingItem.prompt : "";
    const reason = typeof matchingItem.reason === "string" ? matchingItem.reason : "";
    const itemTitle = typeof matchingItem.title === "string" && matchingItem.title.trim().length > 0
      ? matchingItem.title.trim()
      : prompt.slice(0, 140) || `Approval needed in ${threadTitle}`;
    const detail = [prompt, reason].filter((s) => s.trim().length > 0).join("\n\n") || fallbackMessageText || "";
    const rawOptions = Array.isArray(matchingItem.options) ? matchingItem.options : [];
    const options = rawOptions
      .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === "object"))
      .map((o) => ({
        id: String(o.decision ?? o.id ?? "accept"),
        label: String(o.label ?? o.decision ?? "Approve"),
        ...(typeof o.warning === "string" ? { hint: o.warning } : {}),
      }));
    const reqKind = String(matchingItem.requestKind ?? rawKind);
    const command =
      typeof matchingItem.command === "string" && matchingItem.command.trim().length > 0
        ? matchingItem.command
        : reqKind === "command" && prompt.trim().length > 0
          ? prompt.trim()
          : undefined;

    return {
      requestId,
      source,
      kind: "approval",
      title: itemTitle,
      detail,
      ...(command !== undefined ? { command } : {}),
      ...(options.length > 0 ? { options } : {}),
    };
  }

  if (matchingItem?.type === "user_input_request") {
    const questions = Array.isArray(matchingItem.questions)
      ? matchingItem.questions.filter((q): q is Record<string, unknown> => Boolean(q && typeof q === "object"))
      : [];
    const first = questions[0];
    const title =
      (typeof first?.header === "string" && first.header.trim()) ||
      (typeof first?.question === "string" && first.question.trim()) ||
      `Input needed in ${threadTitle}`;
    const detail = questions
      .map((q) => {
        const header = typeof q.header === "string" && q.header.trim() ? `[${q.header.trim()}] ` : "";
        return `${header}${String(q.question ?? "")}`;
      })
      .filter((s) => s.trim().length > 0)
      .join("\n") || fallbackMessageText || "";
    const rawOpts = Array.isArray(first?.options) ? first.options : [];
    const options = rawOpts
      .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === "object"))
      .map((o) => ({
        id: String(o.value ?? o.label ?? ""),
        label: String(o.label ?? ""),
        ...(typeof o.description === "string" && o.description.trim()
          ? { hint: o.description.trim() }
          : {}),
      }))
      .filter((o) => o.label.length > 0);

    return {
      requestId,
      source,
      kind: "input",
      title,
      detail,
      ...(options.length > 0 ? { options } : {}),
    };
  }

  return {
    requestId,
    source,
    kind,
    title:
      typeof pendingSummary.title === "string" && pendingSummary.title.trim().length > 0
        ? pendingSummary.title
        : kind === "approval"
          ? `Approval needed in ${threadTitle}`
          : `Input needed in ${threadTitle}`,
    detail:
      typeof pendingSummary.detail === "string" && pendingSummary.detail.trim().length > 0
        ? pendingSummary.detail
        : fallbackMessageText ?? "",
    ...(typeof pendingSummary.command === "string" ? { command: pendingSummary.command } : {}),
  };
}

function extractErrorMessageFromCause(cause: unknown): string {
  if (typeof cause === "string") return cause;
  if (Array.isArray(cause)) {
    for (const entry of cause) {
      const msg = extractErrorMessageFromCause(entry);
      if (msg) return msg;
    }
    return "Remote T3 RPC failed.";
  }
  if (cause && typeof cause === "object") {
    const obj = cause as Record<string, unknown>;
    if (typeof obj.message === "string" && obj.message.length > 0) return obj.message;
    if (obj.error !== undefined) return extractErrorMessageFromCause(obj.error);
    if (obj.defect !== undefined) return extractErrorMessageFromCause(obj.defect);
    if (typeof obj._tag === "string") return obj._tag;
  }
  return "Remote T3 RPC failed.";
}

function mapPullRequestCheckStatus(status: string): "ok" | "warn" | "fail" | "pending" {
  switch (status) {
    case "success":
    case "skipped":
    case "neutral":
      return "ok";
    case "failure":
    case "cancelled":
      return "fail";
    case "action-required":
      return "warn";
    default:
      return "pending";
  }
}

/**
 * Live gateway talking to stock worker T3 Code servers (v0.1.14 HTTP + WebSocket RPC)
 * and the Master T3 Code server (in-process via EchoHost).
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
        endpointUrl: this.host.masterLoopbackUrl.replace(/\/$/u, ""),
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
    token: string | null,
    init?: RequestInit,
  ): Promise<T> {
    const headers: Record<string, string> = {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init?.body !== undefined && !(init.body instanceof URLSearchParams)
        ? { "content-type": "application/json" }
        : {}),
      ...(init?.headers ? Object.fromEntries(new Headers(init.headers).entries()) : {}),
    };
    const response = await fetch(`${endpointUrl}${path}`, {
      ...init,
      headers,
      signal: init?.signal ?? AbortSignal.timeout(HTTP_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => response.statusText);
      throw new Error(`T3 server ${path} returned ${response.status}: ${body}`);
    }
    return (await response.json()) as T;
  }

  /**
   * Calls a stock T3 Code WebSocket RPC method by minting a one-time WS ticket via
   * `POST /api/auth/websocket-ticket` and speaking Effect RPC JSON frames over `/ws`.
   */
  async callWorkerWsRpc<T>(
    endpointUrl: string,
    token: string,
    tag: string,
    payload: unknown,
    options?: {
      readonly stream?: boolean;
      readonly firstChunkOnly?: boolean;
      readonly timeoutMs?: number;
    },
  ): Promise<T> {
    const ticketRes = await this.fetchJson<{ readonly ticket: string }>(
      endpointUrl,
      "/api/auth/websocket-ticket",
      token,
      { method: "POST", body: JSON.stringify({}) },
    );
    if (!ticketRes.ticket) {
      throw new Error(`T3 server at ${endpointUrl} did not return a WebSocket ticket.`);
    }

    const baseWs = endpointUrl.replace(/^http:\/\//iu, "ws://").replace(/^https:\/\//iu, "wss://");
    const wsUrl = `${baseWs}/ws?wsTicket=${encodeURIComponent(ticketRes.ticket)}&orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION_TEXT}`;

    const WebSocketCtor = globalThis.WebSocket;
    if (typeof WebSocketCtor !== "function") {
      throw new Error("Node global WebSocket is unavailable in this runtime.");
    }

    const requestId = `echo_${Crypto.randomUUID()}`;
    const timeoutMs = options?.timeoutMs ?? WS_RPC_TIMEOUT_MS;

    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const chunks: Array<unknown> = [];
      const ws = new WebSocketCtor(wsUrl);

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          ws.close();
        } catch {
          // ignore close errors
        }
        fn();
      };

      const timer = setTimeout(() => {
        finish(() => reject(new Error(`WebSocket RPC "${tag}" timed out after ${timeoutMs}ms`)));
      }, timeoutMs);

      ws.addEventListener("open", () => {
        ws.send(
          JSON.stringify({
            _tag: "Request",
            id: requestId,
            tag,
            payload,
            headers: [],
          }),
        );
      });

      ws.addEventListener("message", (event) => {
        const raw = typeof event.data === "string" ? event.data : String(event.data);
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          return;
        }
        const frames = Array.isArray(parsed) ? parsed : [parsed];
        for (const frame of frames) {
          if (!frame || typeof frame !== "object") continue;
          const msg = frame as Record<string, unknown>;
          if (msg._tag === "Ping") {
            try {
              ws.send(JSON.stringify({ _tag: "Pong" }));
            } catch {
              // ignore
            }
            continue;
          }
          if (msg._tag === "Defect") {
            finish(() => reject(new Error(extractErrorMessageFromCause(msg.defect))));
            return;
          }
          if (String(msg.requestId ?? "") !== requestId) continue;

          if (msg._tag === "Chunk") {
            if (Array.isArray(msg.values)) {
              chunks.push(...msg.values);
              if (options?.firstChunkOnly && chunks.length > 0) {
                finish(() => resolve(chunks[0] as T));
                return;
              }
            }
            try {
              ws.send(JSON.stringify({ _tag: "Ack", requestId }));
            } catch {
              // ignore
            }
            continue;
          }
          if (msg._tag === "Exit") {
            const exit = msg.exit as Record<string, unknown> | undefined;
            if (exit?._tag === "Success") {
              finish(() => resolve((options?.stream ? chunks : exit.value) as T));
            } else {
              finish(() => reject(new Error(extractErrorMessageFromCause(exit?.cause))));
            }
            return;
          }
        }
      });

      ws.addEventListener("error", () => {
        finish(() => reject(new Error(`WebSocket RPC "${tag}" connection error on ${endpointUrl}`)));
      });

      ws.addEventListener("close", (ev) => {
        if (!settled) {
          finish(() =>
            reject(
              new Error(
                `WebSocket RPC "${tag}" closed prematurely (code ${ev.code}${ev.reason ? `: ${ev.reason}` : ""})`,
              ),
            ),
          );
        }
      });
    });
  }

  private async listRemoteProjects(
    endpointUrl: string,
    token: string,
  ): Promise<ReadonlyArray<Record<string, unknown>>> {
    const snap = await this.fetchJson<{ readonly projects?: ReadonlyArray<Record<string, unknown>> }>(
      endpointUrl,
      "/api/projects",
      token,
    );
    return snap.projects ?? [];
  }

  private resolveRepositoryFromProject(project: Record<string, unknown> | undefined): string | null {
    if (!project) return null;
    const identity = project.repositoryIdentity as Record<string, unknown> | null | undefined;
    if (!identity) return null;
    if (typeof identity.displayName === "string" && identity.displayName.trim().length > 0) {
      return identity.displayName.trim();
    }
    if (typeof identity.owner === "string" && typeof identity.name === "string") {
      return `${identity.owner}/${identity.name}`;
    }
    return null;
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
    if (!credential) {
      throw new Error("Pairing URL does not contain a pairing token.");
    }
    const endpointUrl = parsed.origin;

    // 1. Real RFC 8693 OAuth token exchange (`POST /oauth/token`, application/x-www-form-urlencoded)
    const form = new URLSearchParams({
      grant_type: AuthTokenExchangeGrantType,
      subject_token: credential,
      subject_token_type: AuthEnvironmentBootstrapTokenType,
      requested_token_type: AuthAccessTokenType,
      client_label: "Echo Master",
      client_device_type: "bot",
    });

    const exchange = await fetch(`${endpointUrl}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: AbortSignal.timeout(HTTP_FETCH_TIMEOUT_MS),
    });
    if (!exchange.ok) {
      const body = await exchange.text().catch(() => exchange.statusText);
      throw new Error(`Pairing exchange failed on ${endpointUrl} (${exchange.status}): ${body}`);
    }
    const tokenResult = (await exchange.json()) as {
      readonly access_token?: string;
      readonly scope?: string;
    };
    const sessionToken = tokenResult.access_token;
    if (!sessionToken) {
      throw new Error("Worker did not return an access_token during OAuth pairing exchange.");
    }
    const scopes = (tokenResult.scope ?? "")
      .split(/\s+/u)
      .map((s) => s.trim())
      .filter((s): s is AuthEnvironmentScope => s.length > 0);

    // 2. Real environment descriptor (`GET /.well-known/t3/environment`)
    const descriptor = await this.fetchJson<{
      readonly environmentId?: string;
      readonly label?: string;
      readonly serverVersion?: string;
      readonly capabilities?: unknown;
    }>(endpointUrl, "/.well-known/t3/environment", null);

    return {
      environmentId: (descriptor.environmentId ?? parsed.hostname) as EnvironmentId,
      endpointUrl,
      name: descriptor.label?.trim() || parsed.hostname,
      sessionToken,
      scopes,
      t3Version: descriptor.serverVersion ?? null,
      capabilities: normalizeCapabilities(descriptor.capabilities),
    };
  }

  async createScopedPairingCredential(input: {
    readonly environmentId: EnvironmentId;
    readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
    readonly label: string;
  }): Promise<{ readonly pairingUrl: string; readonly sessionId: string }> {
    if (
      input.environmentId === this.host.masterEnvironmentId &&
      this.host.issueMasterPairingCredential
    ) {
      return this.host.issueMasterPairingCredential({
        label: input.label,
        scopes: input.scopes,
      });
    }
    const { endpointUrl, token } = await this.resolveEndpoint(input.environmentId);
    const res = await this.fetchJson<{
      readonly id: string;
      readonly credential: string;
      readonly expiresAt?: string;
    }>(endpointUrl, "/api/auth/pairing-token", token, {
      method: "POST",
      body: JSON.stringify({
        label: input.label,
        scopes: input.scopes,
      }),
    });
    return {
      pairingUrl: `${endpointUrl}/pair?token=${encodeURIComponent(res.credential)}`,
      sessionId: res.id,
    };
  }

  private async listWorkerClientSessions(
    endpointUrl: string,
    token: string,
  ): Promise<
    ReadonlyArray<{
      readonly sessionId: string;
      readonly current?: boolean;
      readonly client?: { readonly label?: string };
    }> | null
  > {
    // 1. Primary path: stock T3 Code WS RPC `subscribeAuthAccess` first snapshot chunk
    try {
      const event = await this.callWorkerWsRpc<{
        readonly type?: string;
        readonly payload?: {
          readonly clientSessions?: ReadonlyArray<{
            readonly sessionId: string;
            readonly current?: boolean;
            readonly client?: { readonly label?: string };
          }>;
        };
      }>(endpointUrl, token, WS_METHODS.subscribeAuthAccess, {}, {
        firstChunkOnly: true,
        timeoutMs: 8_000,
      });
      if (Array.isArray(event?.payload?.clientSessions)) {
        return event.payload.clientSessions;
      }
    } catch {
      // Fall through to HTTP fallback
    }

    // 2. Fallback path: HTTP `GET /api/auth/clients` (if supported by worker / mock)
    try {
      const res = await this.fetchJson<
        | ReadonlyArray<{
            readonly sessionId: string;
            readonly current?: boolean;
            readonly client?: { readonly label?: string };
          }>
        | {
            readonly clientSessions?: ReadonlyArray<{
              readonly sessionId: string;
              readonly current?: boolean;
              readonly client?: { readonly label?: string };
            }>;
            readonly clients?: ReadonlyArray<{
              readonly sessionId: string;
              readonly current?: boolean;
              readonly client?: { readonly label?: string };
            }>;
          }
      >(endpointUrl, "/api/auth/clients", token);
      if (Array.isArray(res)) return res;
      if (res && typeof res === "object") {
        const record = res as {
          readonly clientSessions?: ReadonlyArray<{
            readonly sessionId: string;
            readonly current?: boolean;
            readonly client?: { readonly label?: string };
          }>;
          readonly clients?: ReadonlyArray<{
            readonly sessionId: string;
            readonly current?: boolean;
            readonly client?: { readonly label?: string };
          }>;
        };
        if (Array.isArray(record.clientSessions)) return record.clientSessions;
        if (Array.isArray(record.clients)) return record.clients;
      }
    } catch {
      // Not available on this worker
    }
    return null;
  }

  async revokeWorkerSession(
    environmentId: EnvironmentId,
    workerSessionId: string,
    options?: { readonly matchLabels?: ReadonlyArray<string> },
  ): Promise<boolean> {
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    let revokedAny = false;

    const sessionRes = await this.fetchJson<{ readonly revoked?: boolean }>(
      endpointUrl,
      "/api/auth/clients/revoke",
      token,
      {
        method: "POST",
        body: JSON.stringify({ sessionId: workerSessionId }),
      },
    );
    if (sessionRes.revoked === true) {
      revokedAny = true;
    }

    // Always also attempt revoking the unredeemed pairing link (if still active)
    try {
      const linkRes = await this.fetchJson<{ readonly revoked?: boolean }>(
        endpointUrl,
        "/api/auth/pairing-links/revoke",
        token,
        {
          method: "POST",
          body: JSON.stringify({ id: workerSessionId }),
        },
      );
      if (linkRes.revoked === true) {
        revokedAny = true;
      }
    } catch {
      // ignore if pairing-links/revoke fails when direct session revoke succeeded
    }

    // Revoke any active redeemed sessions matching the enrolled device's label(s) (never current!)
    if (options?.matchLabels && options.matchLabels.length > 0) {
      const labelSet = new Set(options.matchLabels);
      const sessions = await this.listWorkerClientSessions(endpointUrl, token);
      if (sessions !== null) {
        for (const s of sessions) {
          if (s.current === true) continue;
          const label = s.client?.label;
          if (typeof label === "string" && labelSet.has(label)) {
            const res = await this.fetchJson<{ readonly revoked?: boolean }>(
              endpointUrl,
              "/api/auth/clients/revoke",
              token,
              {
                method: "POST",
                body: JSON.stringify({ sessionId: s.sessionId }),
              },
            );
            if (res.revoked === true) {
              revokedAny = true;
            }
          }
        }
      }
    }

    return revokedAny;
  }

  async revokeCurrentWorkerSession(environmentId: EnvironmentId): Promise<boolean> {
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    const sessions = await this.listWorkerClientSessions(endpointUrl, token);
    const current = sessions?.find((s) => s.current === true);
    if (!current) return false;
    try {
      const res = await this.fetchJson<{ readonly revoked?: boolean }>(
        endpointUrl,
        "/api/auth/clients/revoke",
        token,
        {
          method: "POST",
          body: JSON.stringify({ sessionId: current.sessionId }),
        },
      );
      return res.revoked === true;
    } catch {
      return false;
    }
  }

  async pollShellDelta(environmentId: EnvironmentId, cursor: number): Promise<GatewayShellDelta> {
    if (environmentId === this.host.masterEnvironmentId && this.host.pollMasterShellDelta) {
      return this.host.pollMasterShellDelta(cursor);
    }
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    const snap = await this.fetchJson<{
      readonly snapshotSequence?: number;
      readonly threads?: ReadonlyArray<Record<string, unknown>>;
    }>(endpointUrl, "/api/orchestration/shell", token, {
      headers: {
        [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT,
      },
    });

    const threads: Array<GatewayThreadShell> = [];
    for (const t of snap.threads ?? []) {
      if (t.deletedAt !== null && t.deletedAt !== undefined) continue;
      const threadId = String(t.id ?? t.threadId) as ThreadId;
      const title = String(t.title ?? "Untitled thread");
      const latestVisible = t.latestVisibleMessage as { readonly text?: string } | null | undefined;
      const isWorkflow = Boolean(t.workflowRun);
      const pendingRequests: Array<GatewayPendingRequest> = [];

      const singularPending = t.pendingRuntimeRequest as Record<string, unknown> | null | undefined;
      if (singularPending && typeof singularPending === "object") {
        let boundedProjection: Record<string, unknown> | undefined;
        try {
          const bounded = await this.fetchJson<{ readonly projection?: Record<string, unknown> }>(
            endpointUrl,
            `/api/orchestration/threads/${encodeURIComponent(threadId)}/bounded`,
            token,
            {
              headers: {
                [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT,
              },
            },
          );
          boundedProjection = bounded.projection;
        } catch {
          // Fall back to summary fields if bounded fetch fails transiently
        }
        pendingRequests.push(
          extractPendingRequestDetail(
            title,
            isWorkflow,
            singularPending,
            boundedProjection,
            latestVisible?.text,
          ),
        );
      }

      threads.push({
        environmentId,
        threadId,
        projectId: (t.projectId as ProjectId | null) ?? null,
        title,
        status: mapT3ShellStatus(typeof t.status === "string" ? t.status : undefined),
        latestRunId: (t.latestRunId as RunId | null) ?? null,
        branch: (t.branch as string | null) ?? null,
        pendingRequests,
        updatedAt: String(t.updatedAt ?? new Date().toISOString()),
      });
    }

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
    if (environmentId === this.host.masterEnvironmentId && this.host.readMasterThreadDigest) {
      return this.host.readMasterThreadDigest(threadId, maxChars);
    }
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    const snap = await this.fetchJson<{
      readonly projection?: Record<string, unknown>;
    }>(endpointUrl, `/api/orchestration/threads/${encodeURIComponent(threadId)}/bounded`, token, {
      headers: {
        [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT,
      },
    });

    const projection = snap.projection ?? {};
    const thread = (projection.thread as Record<string, unknown> | undefined) ?? {};
    const title = typeof thread.title === "string" && thread.title.trim() ? thread.title : threadId;
    const isWorkflow = Boolean(thread.workflowRun);

    const runs = Array.isArray(projection.runs) ? (projection.runs as Array<Record<string, unknown>>) : [];
    const latestRun = runs[runs.length - 1];
    const status = mapT3ShellStatus(
      typeof latestRun?.status === "string" ? latestRun.status : undefined,
    );

    const items = collectTurnItems(projection);
    const lastAssistantItem = [...items]
      .reverse()
      .find((item) => item.type === "assistant_message" && typeof item.text === "string");
    const messages = Array.isArray(projection.messages)
      ? (projection.messages as Array<Record<string, unknown>>)
      : [];
    const lastAssistantMessage = [...messages]
      .reverse()
      .find((m) => m.role === "assistant" && typeof m.text === "string");
    const rawReply =
      (typeof lastAssistantItem?.text === "string" ? lastAssistantItem.text : undefined) ??
      (typeof lastAssistantMessage?.text === "string" ? lastAssistantMessage.text : undefined) ??
      "";

    const boundedFallbackReply =
      rawReply.length > 1_500 ? `${rawReply.slice(0, 1_500)}…` : rawReply;
    const runtimeRequests = Array.isArray(projection.runtimeRequests)
      ? (projection.runtimeRequests as Array<Record<string, unknown>>)
      : [];
    const pendingRequests = runtimeRequests
      .filter((r) => r.status === "pending")
      .map((r) => extractPendingRequestDetail(title, isWorkflow, r, projection, boundedFallbackReply));

    // Aggregate changed files from checkpoints or file_change turn items
    const fileMap = new Map<string, { path: string; additions: number; deletions: number }>();
    const checkpoints = Array.isArray(projection.checkpoints)
      ? (projection.checkpoints as Array<Record<string, unknown>>)
      : [];
    for (const cp of checkpoints) {
      if (!Array.isArray(cp.files)) continue;
      for (const f of cp.files as Array<Record<string, unknown>>) {
        if (typeof f.path !== "string") continue;
        fileMap.set(f.path, {
          path: f.path,
          additions: Number(f.additions ?? 0),
          deletions: Number(f.deletions ?? 0),
        });
      }
    }
    for (const item of items) {
      if (item.type === "file_change" && typeof item.fileName === "string") {
        if (!fileMap.has(item.fileName)) {
          fileMap.set(item.fileName, {
            path: item.fileName,
            additions: Number(item.additions ?? 0),
            deletions: Number(item.deletions ?? 0),
          });
        }
      }
    }

    const pullRequests: Array<{ number: number; title: string; state: string; url: string }> = [];
    const seenPr = new Set<number>();
    const addPr = (pr: Record<string, unknown> | null | undefined) => {
      if (!pr || typeof pr !== "object") return;
      const num = Number(pr.number);
      if (!Number.isFinite(num) || num <= 0 || seenPr.has(num)) return;
      seenPr.add(num);
      const snapshot = (pr.snapshot as Record<string, unknown> | undefined) ?? pr;
      pullRequests.push({
        number: num,
        title: String(snapshot.title ?? `PR #${num}`),
        state: String(snapshot.state ?? "open"),
        url: String(pr.url ?? snapshot.url ?? ""),
      });
    };
    if (Array.isArray(thread.pullRequests)) {
      for (const pr of thread.pullRequests) addPr(pr as Record<string, unknown>);
    }
    addPr(thread.linkedPullRequest as Record<string, unknown> | undefined);
    addPr(thread.branchPullRequest as Record<string, unknown> | undefined);

    return {
      environmentId,
      threadId,
      title,
      status,
      latestReply: rawReply.slice(0, maxChars),
      pendingRequests,
      changedFiles: [...fileMap.values()],
      pullRequests,
    };
  }

  async readThreadDiff(
    environmentId: EnvironmentId,
    threadId: ThreadId,
    runId?: RunId,
  ): Promise<GatewayDiffSnapshot> {
    if (environmentId === this.host.masterEnvironmentId && this.host.readMasterThreadDiff) {
      return this.host.readMasterThreadDiff(threadId, runId);
    }
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    const bounded = await this.fetchJson<{ readonly projection?: Record<string, unknown> }>(
      endpointUrl,
      `/api/orchestration/threads/${encodeURIComponent(threadId)}/bounded`,
      token,
      {
        headers: {
          [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT,
        },
      },
    );
    const projection = bounded.projection ?? {};
    const thread = (projection.thread as Record<string, unknown> | undefined) ?? {};
    const runs = Array.isArray(projection.runs) ? (projection.runs as Array<Record<string, unknown>>) : [];
    const targetRun = runId ? runs.find((r) => String(r.id) === runId) : undefined;
    if (runs.length === 0 && !targetRun) {
      return {
        repository: "",
        fromBranch: typeof thread.branch === "string" ? thread.branch : "",
        toBranch: "main",
        additions: 0,
        deletions: 0,
        files: [],
        patch: "",
        truncated: false,
      };
    }
    const toTurnCount = Math.max(
      1,
      targetRun ? Number(targetRun.ordinal ?? runs.length) : runs.length,
    );

    const diffRes = await this.callWorkerWsRpc<{
      readonly diff?: string;
    }>(endpointUrl, token, ORCHESTRATION_V2_WS_METHODS.getFullThreadDiff, {
      threadId,
      toTurnCount,
    });

    const patch = diffRes?.diff ?? "";
    const stats = parseUnifiedDiffStats(patch);
    return {
      repository: "",
      fromBranch: typeof thread.branch === "string" ? thread.branch : "",
      toBranch: "main",
      additions: stats.additions,
      deletions: stats.deletions,
      files: stats.files,
      patch,
      truncated: false,
    };
  }

  async readPullRequest(
    environmentId: EnvironmentId,
    projectId: ProjectId,
    pullRequestNumber: number,
  ): Promise<GatewayPullRequestState | null> {
    if (environmentId === this.host.masterEnvironmentId && this.host.readMasterPullRequest) {
      return this.host.readMasterPullRequest(projectId, pullRequestNumber);
    }
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    try {
      const projects = await this.listRemoteProjects(endpointUrl, token);
      const project = projects.find((p) => String(p.id) === projectId);
      const repository = this.resolveRepositoryFromProject(project);
      if (!repository) return null;

      const detail = await this.callWorkerWsRpc<{
        readonly number: number;
        readonly repository: string;
        readonly title: string;
        readonly state: "open" | "closed" | "merged";
        readonly headSha?: string;
        readonly baseBranch: string;
        readonly url: string;
        readonly checks?: ReadonlyArray<{
          readonly name: string;
          readonly status: string;
          readonly description?: string | null;
          readonly url?: string | null;
          readonly placeholder?: boolean;
        }>;
      }>(endpointUrl, token, WS_METHODS.pullRequestsDetail, {
        projectId,
        repository,
        number: pullRequestNumber,
      });

      const realChecks = (detail.checks ?? []).filter((c) => !c.placeholder);
      const mappedChecks = realChecks.map((c) => ({
        name: c.name,
        status: mapPullRequestCheckStatus(c.status),
        detail: c.description ?? c.status,
        ...(c.url ? { url: c.url } : {}),
      }));
      const allChecksGreen =
        mappedChecks.length > 0 && mappedChecks.every((c) => c.status === "ok");

      return {
        number: detail.number,
        repository: detail.repository,
        title: detail.title,
        state: detail.state,
        headSha: detail.headSha ?? "",
        baseBranch: detail.baseBranch,
        url: detail.url,
        checks: mappedChecks,
        allChecksGreen,
      };
    } catch {
      return null;
    }
  }

  async checkFileExists(
    environmentId: EnvironmentId,
    projectId: ProjectId,
    relativePath: string,
  ): Promise<boolean> {
    if (environmentId === this.host.masterEnvironmentId && this.host.checkMasterFileExists) {
      return this.host.checkMasterFileExists(projectId, relativePath);
    }
    const { endpointUrl, token } = await this.resolveEndpoint(environmentId);
    try {
      const projects = await this.listRemoteProjects(endpointUrl, token);
      const project = projects.find((p) => String(p.id) === projectId);
      const cwd = typeof project?.workspaceRoot === "string" ? project.workspaceRoot : null;
      if (!cwd) return false;

      const res = await this.callWorkerWsRpc<{ readonly exists?: boolean }>(
        endpointUrl,
        token,
        WS_METHODS.projectsReadFile,
        { cwd, relativePath, allowMissing: true },
      );
      return res?.exists !== false;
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
    const projects = await this.listRemoteProjects(endpointUrl, token);
    const project = projects.find((p) => String(p.id) === projectId);
    const cwd = typeof project?.workspaceRoot === "string" ? project.workspaceRoot : null;
    if (environmentId !== this.host.masterEnvironmentId) {
      throw new Error(
        `Remote command verifier execution on worker ${environmentId} is not supported by stock T3 HTTP APIs. Run command checks on Master or use pr_merged / ci_green / file_exists checks.`,
      );
    }
    if (!cwd || !Fs.existsSync(cwd)) {
      throw new Error(`Project workspace not found on Master for ${projectId}.`);
    }
    const shell = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
    const shellArgs = process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-lc", command];
    try {
      const { stdout, stderr } = await execFileAsync(shell, shellArgs, {
        cwd: Path.resolve(cwd),
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      });
      return { exitCode: 0, stdout, stderr };
    } catch (err) {
      const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
      return {
        exitCode: typeof e.code === "number" ? e.code : 1,
        stdout: typeof e.stdout === "string" ? e.stdout : "",
        stderr: typeof e.stderr === "string" ? e.stderr : (e.message ?? String(err)),
      };
    }
  }

  async executeEffect(
    effect: EffectPayload,
    t3CommandId: string,
  ): Promise<{ readonly threadId?: ThreadId; readonly detail?: string }> {
    if (effect.environmentId === this.host.masterEnvironmentId && this.host.executeMasterEffect) {
      return this.host.executeMasterEffect(effect, t3CommandId);
    }

    const { endpointUrl, token } = await this.resolveEndpoint(effect.environmentId);

    switch (effect.kind) {
      case "answer_request": {
        let answers: Record<string, string> | undefined;
        let isUserInput = false;
        const providedAnswers: Record<string, string> = {};
        if (effect.answers && typeof effect.answers === "object") {
          for (const [k, v] of Object.entries(effect.answers)) {
            if (typeof v === "string") {
              providedAnswers[k] = v;
            } else if (v !== undefined && v !== null) {
              providedAnswers[k] = JSON.stringify(v);
            }
          }
        }
        const hasProvidedAnswers = Object.keys(providedAnswers).length > 0;

        if (effect.text !== undefined || hasProvidedAnswers) {
          try {
            const bounded = await this.fetchJson<{ readonly projection?: Record<string, unknown> }>(
              endpointUrl,
              `/api/orchestration/threads/${encodeURIComponent(effect.threadId)}/bounded`,
              token,
              {
                headers: {
                  [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT,
                },
              },
            );
            const items = collectTurnItems(bounded.projection);
            const inputItem = items.find(
              (item) =>
                item.type === "user_input_request" &&
                String(item.requestId ?? "") === effect.requestId,
            );
            if (inputItem && Array.isArray(inputItem.questions)) {
              isUserInput = true;
              answers = {};
              for (const q of inputItem.questions as Array<Record<string, unknown>>) {
                if (typeof q.id === "string" && q.id.length > 0) {
                  if (Object.prototype.hasOwnProperty.call(providedAnswers, q.id)) {
                    answers[q.id] = providedAnswers[q.id]!;
                  } else if (effect.text !== undefined) {
                    answers[q.id] = effect.text;
                  }
                }
              }
              for (const [k, v] of Object.entries(providedAnswers)) {
                if (!Object.prototype.hasOwnProperty.call(answers, k)) {
                  answers[k] = v;
                }
              }
            } else if (hasProvidedAnswers) {
              isUserInput = true;
              answers = providedAnswers;
            }
          } catch {
            if (hasProvidedAnswers) {
              isUserInput = true;
              answers = providedAnswers;
            }
          }
        }
        const mappedDecision =
          effect.decision === "approve"
            ? "accept"
            : effect.decision === "reject"
              ? "decline"
              : undefined;
        await this.callWorkerWsRpc(endpointUrl, token, ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
          type: "runtime-request.respond",
          commandId: t3CommandId,
          threadId: effect.threadId,
          requestId: effect.requestId,
          ...(mappedDecision ? { decision: mappedDecision } : {}),
          ...(effect.text !== undefined && !isUserInput ? { feedback: effect.text } : {}),
          ...(answers ? { answers } : {}),
        });
        return { threadId: effect.threadId };
      }

      case "send_message": {
        let hasActiveRun = false;
        try {
          const bounded = await this.fetchJson<{ readonly projection?: Record<string, unknown> }>(
            endpointUrl,
            `/api/orchestration/threads/${encodeURIComponent(effect.threadId)}/bounded`,
            token,
            {
              headers: {
                [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT,
              },
            },
          );
          const runs = Array.isArray(bounded.projection?.runs)
            ? (bounded.projection.runs as Array<Record<string, unknown>>)
            : [];
          hasActiveRun = runs.some(
            (r) =>
              r.status === "preparing" ||
              r.status === "queued" ||
              r.status === "starting" ||
              r.status === "running" ||
              r.status === "waiting",
          );
        } catch {
          // default to start_immediately
        }
        await this.callWorkerWsRpc(endpointUrl, token, ORCHESTRATION_V2_WS_METHODS.dispatchCommand, {
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "server",
          commandId: t3CommandId,
          threadId: effect.threadId,
          messageId: `msg_${t3CommandId}`,
          text: effect.message,
          attachments: [],
          deliveryIntent: "auto",
          dispatchMode: hasActiveRun ? { type: "queue_after_active" } : { type: "start_immediately" },
        });
        return { threadId: effect.threadId };
      }

      case "launch_thread": {
        const projects = await this.listRemoteProjects(endpointUrl, token);
        const project = projects.find((p) => String(p.id) === effect.projectId);
        let modelSelection = (
          effect.provider || effect.model
            ? null
            : (project?.defaultModelSelection as
                | { readonly instanceId: string; readonly model: string }
                | null
                | undefined)
        );

        if (!modelSelection) {
          const cfg = await this.callWorkerWsRpc<{
            readonly providers?: ReadonlyArray<{
              readonly instanceId?: string;
              readonly driver?: string;
              readonly provider?: string;
              readonly enabled?: boolean;
              readonly status?: string;
              readonly models?: ReadonlyArray<{ readonly slug?: string }>;
            }>;
          }>(endpointUrl, token, WS_METHODS.serverGetConfig, {});
          const providers = cfg?.providers ?? [];
          const normalizedPref = effect.provider === "claude" ? "claudeAgent" : effect.provider;
          const matchesPref = (p: (typeof providers)[number]) =>
            Boolean(
              normalizedPref &&
                (p.instanceId === normalizedPref ||
                  p.driver === normalizedPref ||
                  p.provider === normalizedPref),
            );
          const picked =
            (normalizedPref
              ? providers.find(
                  (p) =>
                    matchesPref(p) &&
                    p.enabled !== false &&
                    p.status === "ready" &&
                    (p.models?.length ?? 0) > 0,
                )
              : undefined) ??
            providers.find(
              (p) => p.enabled !== false && p.status === "ready" && (p.models?.length ?? 0) > 0,
            ) ??
            (normalizedPref
              ? providers.find(
                  (p) => matchesPref(p) && p.enabled !== false && (p.models?.length ?? 0) > 0,
                )
              : undefined) ??
            providers.find((p) => p.enabled !== false && (p.models?.length ?? 0) > 0) ??
            providers[0];
          const matchedModel = effect.model
            ? picked?.models?.find((m) => m.slug === effect.model)?.slug
            : undefined;
          modelSelection = {
            instanceId:
              picked?.instanceId ??
              picked?.driver ??
              picked?.provider ??
              normalizedPref ??
              "claudeAgent",
            model: matchedModel ?? picked?.models?.[0]?.slug ?? effect.model ?? "claude-sonnet-4-6",
          };
        }

        const workspaceStrategy =
          effect.useWorktree === false
            ? { type: "root" as const }
            : effect.useWorktree === true ||
                (effect.baseBranch && effect.baseBranch.trim().length > 0)
              ? { type: "worktree" as const, baseRef: effect.baseBranch?.trim() || "HEAD" }
              : { type: "root" as const };

        const launched = await this.callWorkerWsRpc<{ readonly threadId: ThreadId }>(
          endpointUrl,
          token,
          ORCHESTRATION_V2_WS_METHODS.launchThread,
          {
            commandId: t3CommandId,
            creationSource: "server",
            projectId: effect.projectId,
            title: (effect.title?.trim() || effect.prompt.slice(0, 72).trim() || "Echo thread"),
            modelSelection,
            runtimeMode: effect.runtimeMode ?? "auto-accept-edits",
            interactionMode: "default",
            workspaceStrategy,
            initialMessage: {
              text: effect.prompt,
              attachments: [],
            },
          },
        );
        return { threadId: launched.threadId };
      }

      case "publish_branch": {
        const cwd = await this.resolveRemoteCwdForEffect(
          endpointUrl,
          token,
          effect.projectId,
          effect.threadId,
        );
        await this.callWorkerWsRpc(
          endpointUrl,
          token,
          WS_METHODS.gitRunStackedAction,
          {
            actionId: t3CommandId,
            cwd,
            action: "push",
            expectedBranch: effect.branch,
            threadId: effect.threadId,
            projectId: effect.projectId,
          },
          { stream: true },
        );
        return { threadId: effect.threadId, detail: `Pushed branch ${effect.branch}` };
      }

      case "open_pr": {
        const cwd = await this.resolveRemoteCwdForEffect(
          endpointUrl,
          token,
          effect.projectId,
          effect.threadId,
        );
        await this.callWorkerWsRpc(
          endpointUrl,
          token,
          WS_METHODS.gitRunStackedAction,
          {
            actionId: t3CommandId,
            cwd,
            action: "create_pr",
            expectedBranch: effect.branch,
            threadId: effect.threadId,
            projectId: effect.projectId,
          },
          { stream: true },
        );
        return { threadId: effect.threadId, detail: `Opened PR from ${effect.branch}` };
      }

      case "merge_pr": {
        const projects = await this.listRemoteProjects(endpointUrl, token);
        const project = projects.find((p) => String(p.id) === effect.projectId);
        const repository = this.resolveRepositoryFromProject(project);
        if (!repository) {
          throw new Error(`Repository identity unavailable on worker for project ${effect.projectId}`);
        }
        const expectedHeadSha =
          effect.expectedHeadSha ||
          (
            await this.readPullRequest(
              effect.environmentId,
              effect.projectId,
              effect.pullRequestNumber,
            )
          )?.headSha;
        await this.callWorkerWsRpc(endpointUrl, token, WS_METHODS.pullRequestsRunAction, {
          projectId: effect.projectId,
          repository,
          number: effect.pullRequestNumber,
          action: "merge",
          mergeMethod: effect.method,
          ...(expectedHeadSha ? { expectedHeadSha } : {}),
          replyWithSummary: true,
        });
        return { detail: `Merged PR #${effect.pullRequestNumber} via ${effect.method}` };
      }
    }
  }

  private async resolveRemoteCwdForEffect(
    endpointUrl: string,
    token: string,
    projectId: ProjectId,
    threadId?: ThreadId,
  ): Promise<string> {
    if (threadId) {
      try {
        const bounded = await this.fetchJson<{ readonly projection?: Record<string, unknown> }>(
          endpointUrl,
          `/api/orchestration/threads/${encodeURIComponent(threadId)}/bounded`,
          token,
          {
            headers: {
              [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT,
            },
          },
        );
        const thread = bounded.projection?.thread as Record<string, unknown> | undefined;
        if (typeof thread?.worktreePath === "string" && thread.worktreePath.trim().length > 0) {
          return thread.worktreePath;
        }
      } catch {
        // Fall through to project workspaceRoot
      }
    }
    const projects = await this.listRemoteProjects(endpointUrl, token);
    const project = projects.find((p) => String(p.id) === projectId);
    const cwd = typeof project?.workspaceRoot === "string" ? project.workspaceRoot : null;
    if (!cwd) {
      throw new Error(`Project workspace not found on worker for ${projectId}`);
    }
    return cwd;
  }

  async ensureMasterOrchestratorThread(input: {
    readonly existingThreadId: ThreadId | null;
    readonly workspacePath: string;
    readonly title: string;
    readonly provider?: string;
    readonly model?: string;
    readonly effort?: string;
  }): Promise<{ readonly threadId: ThreadId; readonly projectId: ProjectId }> {
    if (!this.host.ensureMasterOrchestratorThread) {
      throw new Error("Master host does not implement ensureMasterOrchestratorThread.");
    }
    return this.host.ensureMasterOrchestratorThread(input);
  }

  async sendMasterOrchestratorWake(input: {
    readonly orchestratorThreadId: ThreadId | null;
    readonly workspacePath: string;
    readonly title?: string;
    readonly provider: string;
    readonly model: string;
    readonly effort?: string;
    readonly prompt: string;
    readonly notification?: import("./T3Gateway.ts").OrchestratorWakeNotification;
  }): Promise<{ readonly threadId: ThreadId; readonly runId: RunId }> {
    if (!this.host.sendMasterOrchestratorMessage) {
      throw new Error(
        "Master host does not implement sendMasterOrchestratorMessage; cannot dispatch orchestrator turn.",
      );
    }
    const res = await this.host.sendMasterOrchestratorMessage({
      threadId: input.orchestratorThreadId,
      workspacePath: input.workspacePath,
      title: input.title ?? "Echo Orchestrator",
      provider: input.provider,
      model: input.model,
      ...(input.effort === undefined ? {} : { effort: input.effort }),
      prompt: input.prompt,
      ...(input.notification === undefined ? {} : { notification: input.notification }),
    });
    return {
      threadId: res.threadId,
      runId: (res.runId ?? `run_${Crypto.randomUUID()}`) as RunId,
    };
  }

  async askSideChat(input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly question: string;
  }): Promise<{ readonly answer: string; readonly sideChatThreadId: ThreadId | null }> {
    let digest: GatewayThreadDigest;
    try {
      digest = await this.readThreadDigest(input.environmentId, input.threadId, 6_000);
    } catch (err) {
      return {
        answer: `Could not read thread ${input.threadId} to answer "${input.question}": ${err instanceof Error ? err.message : String(err)}`,
        sideChatThreadId: null,
      };
    }

    const q = input.question.trim();
    const parts: Array<string> = [
      `Re: "${q}": Thread "${digest.title}" is currently ${digest.status}.`,
    ];

    if (digest.pendingRequests.length > 0) {
      const req = digest.pendingRequests[0]!;
      const reqDetail = req.command
        ? `Pending ${req.kind}: ${req.title} (command: \`${req.command}\`).`
        : `Pending ${req.kind}: ${req.title}${req.detail ? `: ${req.detail.slice(0, 300)}` : ""}.`;
      parts.push(reqDetail);
    }

    if (digest.changedFiles.length > 0) {
      const summary = digest.changedFiles
        .slice(0, 5)
        .map((f) => `${f.path} (+${f.additions}/-${f.deletions})`)
        .join(", ");
      const more = digest.changedFiles.length > 5 ? ` (+${digest.changedFiles.length - 5} more)` : "";
      parts.push(`Changed files: ${summary}${more}.`);
    }

    if (digest.pullRequests.length > 0) {
      const prs = digest.pullRequests.map((p) => `#${p.number} (${p.state}): ${p.title}`).join("; ");
      parts.push(`Linked PRs: ${prs}.`);
    }

    if (digest.latestReply.trim().length > 0) {
      parts.push(`Latest assistant summary: ${digest.latestReply.trim().slice(0, 700)}`);
    } else {
      parts.push("No assistant summary has been recorded yet on this thread.");
    }

    return {
      answer: parts.join("\n\n"),
      sideChatThreadId: null,
    };
  }
}
