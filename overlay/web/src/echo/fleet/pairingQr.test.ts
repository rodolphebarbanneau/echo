import { buildPairingAppLink } from "@t3tools/shared/remote";
import { describe, expect, it } from "vite-plus/test";
import { readPairingQr } from "./pairingQr";

describe("QR pairing", () => {
  const link = "https://office.example/pair#token=once";
  it("accepts native, hosted and app pairing links and presents the final host", () => {
    for (const rawValue of [
      link,
      buildPairingAppLink(link),
      "https://join.example/pair?host=office.example&token=once",
    ]) {
      expect(readPairingQr([{ rawValue }])).toBe(link);
    }
  });
  it("rejects ambiguous images and untrusted or credential-bearing addresses", () => {
    expect(readPairingQr([])).toBeNull();
    expect(readPairingQr([{ rawValue: link }, { rawValue: link }])).toBeNull();
    for (const rawValue of [
      "https://office.example/",
      "file:///pair#token=once",
      "https://user:pass@office.example/#token=once",
      "https://join.example/pair?host=me@office.example&token=once",
    ]) {
      expect(readPairingQr([{ rawValue }])).toBeNull();
    }
  });
});
