// A small client for the demo seeders. It calls the same HTTP endpoints as the
// application: Echo RPC with the paired session, and MCP with an Orchestrator lease.

export interface DemoClient {
  readonly mut: (tag: string) => { readonly mutationId: string };
  readonly rpc: <T = unknown>(method: string, payload?: Record<string, unknown>) => Promise<T>;
  readonly mcp: <T = unknown>(
    authorization: string,
    tool: string,
    args: Record<string, unknown>,
  ) => Promise<T>;
}

export function createDemoClient(baseUrl: string, sessionCookie: string): DemoClient {
  let sequence = 0;
  const mut = (tag: string) => ({ mutationId: `demo_${tag}_${Date.now()}_${++sequence}` });

  const rpc = async <T = unknown>(method: string, payload: Record<string, unknown> = {}) => {
    const response = await fetch(`${baseUrl}/api/echo/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: sessionCookie },
      body: JSON.stringify({ method, payload }),
    });
    const text = await response.text();
    let body: { ok?: boolean; result?: T; error?: unknown };
    try {
      body = JSON.parse(text) as typeof body;
    } catch {
      throw new Error(
        `RPC ${method} returned non-JSON (${response.status}): ${text.slice(0, 300)}`,
      );
    }
    if (!response.ok || !body.ok) {
      throw new Error(
        `RPC ${method} failed (${response.status}): ${JSON.stringify(body.error ?? body)}`,
      );
    }
    return body.result as T;
  };

  const mcp = async <T = unknown>(
    authorization: string,
    tool: string,
    args: Record<string, unknown>,
  ) => {
    const response = await fetch(`${baseUrl}/api/echo/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++sequence,
        method: "tools/call",
        params: { name: tool, arguments: args },
      }),
    });
    const body = (await response.json()) as {
      error?: unknown;
      result?: {
        isError?: boolean;
        content?: Array<{ text?: string }>;
        structuredContent?: unknown;
      };
    };
    if (!response.ok || body.error || body.result?.isError) {
      throw new Error(
        `MCP ${tool} failed (${response.status}): ${JSON.stringify(body.error ?? body.result)}`,
      );
    }
    const raw = body.result?.content?.[0]?.text;
    try {
      if (raw) return JSON.parse(raw) as T;
    } catch {
      // Some tools answer in prose and put their result in structuredContent.
    }
    return (body.result?.structuredContent ?? {}) as T;
  };

  return { mut, rpc, mcp };
}
