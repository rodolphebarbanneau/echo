// oxlint-disable effecttsgo/node-builtin-import -- Native HTTP/WS sessions and an isolated on-disk home for restart scenarios.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, onTestFinished } from "vite-plus/test";

/** Reopen the same test database and ephemeral keychain without re-pairing the workers. */
export function temporaryLoopbackHome() {
  const echoHome = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "echo-loopback-"));
  onTestFinished(() => NodeFS.rmSync(echoHome, { recursive: true, force: true, maxRetries: 5 }));
  return {
    echoHome,
    databasePath: NodePath.join(echoHome, "orchestration.db"),
    secrets: new Map<string, string>(),
  };
}

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: NodeHttp.IncomingHttpHeaders;
  readonly body: string;
}
export const dropReply = Symbol("close after request");
/** Answer a request with a typed RPC failure, as a stock server encodes one. */
export class RpcFailure {
  readonly cause: unknown;
  constructor(error: unknown) {
    this.cause = [{ _tag: "Fail", error }];
  }
}

const serversToClose: Array<NodeHttp.Server> = [];
afterEach(async () => {
  while (serversToClose.length > 0) {
    const srv = serversToClose.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

export async function startMockT3Server(
  handler: (req: RecordedRequest, res: NodeHttp.ServerResponse) => void,
  onWsRpc?: (tag: string, payload: Record<string, unknown>, reqUrl: string) => unknown,
  dropBeforeOpen?: () => boolean,
): Promise<{ readonly baseUrl: string; readonly requests: Array<RecordedRequest> }> {
  const requests: Array<RecordedRequest> = [];
  const server = NodeHttp.createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const rec: RecordedRequest = {
        method: req.method ?? "GET",
        url: req.url ?? "/",
        headers: req.headers,
        body,
      };
      requests.push(rec);
      handler(rec, res);
    });
  });

  if (onWsRpc) {
    server.on("upgrade", (req, socket: NodeNet.Socket) => {
      const key = req.headers["sec-websocket-key"];
      if (!key || dropBeforeOpen?.()) {
        socket.destroy();
        return;
      }
      const accept = NodeCrypto.createHash("sha1")
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64");
      socket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${accept}`,
          "",
          "",
        ].join("\r\n"),
      );

      let buf = Buffer.alloc(0);
      socket.on("data", async (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 2) {
          const opcode = buf[0]! & 0x0f;
          const masked = (buf[1]! & 0x80) !== 0;
          let len = buf[1]! & 0x7f;
          let offset = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            offset = 4;
          } else if (len === 127) {
            if (buf.length < 10) return;
            len = Number(buf.readBigUInt64BE(2));
            offset = 10;
          }
          const maskLen = masked ? 4 : 0;
          if (buf.length < offset + maskLen + len) return;
          const mask = masked ? buf.subarray(offset, offset + 4) : null;
          offset += maskLen;
          const payloadBuf = Buffer.from(buf.subarray(offset, offset + len));
          buf = buf.subarray(offset + len);

          if (mask) {
            for (let i = 0; i < payloadBuf.length; i++) {
              payloadBuf[i] = payloadBuf[i]! ^ mask[i % 4]!;
            }
          }
          if (opcode === 0x8) {
            socket.end();
            return;
          }
          if (opcode !== 0x1) continue;

          const frame = JSON.parse(payloadBuf.toString("utf8")) as {
            _tag: string;
            id: string;
            tag: string;
            payload: Record<string, unknown>;
          };
          if (frame._tag === "Request") {
            const value = await onWsRpc(frame.tag, frame.payload, req.url ?? "");
            if (value === dropReply) {
              socket.destroy();
              return;
            }
            const replyText = JSON.stringify({
              _tag: "Exit",
              requestId: frame.id,
              exit:
                value instanceof RpcFailure
                  ? { _tag: "Failure", cause: value.cause }
                  : { _tag: "Success", value },
            });
            const replyBuf = Buffer.from(replyText, "utf8");
            let header: Buffer;
            if (replyBuf.length < 126) {
              header = Buffer.from([0x81, replyBuf.length]);
            } else {
              header = Buffer.alloc(4);
              header[0] = 0x81;
              header[1] = 126;
              header.writeUInt16BE(replyBuf.length, 2);
            }
            socket.write(Buffer.concat([header, replyBuf]));
          }
        }
      });
    });
  }

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  serversToClose.push(server);
  const port = (server.address() as NodeNet.AddressInfo).port;
  return { baseUrl: `http://127.0.0.1:${port}`, requests };
}
