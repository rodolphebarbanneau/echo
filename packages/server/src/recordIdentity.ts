// oxlint-disable effecttsgo/node-builtin-import -- Record IDs and approval digests are computed in synchronous SQLite transactions.
import * as NodeCrypto from "node:crypto";

export function newId(prefix: string): string {
  return `${prefix}_${NodeCrypto.randomUUID()}`;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function sha256Hex(input: string): string {
  return NodeCrypto.createHash("sha256").update(input).digest("hex");
}
