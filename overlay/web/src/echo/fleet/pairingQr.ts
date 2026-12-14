import {
  readPairingAppLink,
  resolveRemotePairingTarget,
  setPairingTokenOnUrl,
} from "@t3tools/shared/remote";

// Scans can contain arbitrary URLs. Only populate the existing form, so the
// user sees and confirms the resolved machine before any network request.
export function readPairingQr(codes: readonly { readonly rawValue: string }[]): string | null {
  const [code] = codes;
  if (!code || codes.length !== 1) return null;
  try {
    const pairingUrl = readPairingAppLink(code.rawValue) ?? code.rawValue;
    const source = new URL(pairingUrl);
    if (!["http:", "https:"].includes(source.protocol) || source.username || source.password)
      return null;
    const { httpBaseUrl, credential } = resolveRemotePairingTarget({ pairingUrl });
    const target = new URL(httpBaseUrl);
    if (target.username || target.password) return null;
    return setPairingTokenOnUrl(new URL("/pair", target), credential).href;
  } catch {
    return null;
  }
}
