import * as Context from "effect/Context";

// Scope the index policy to the first, local-only metadata snapshot.
// The native refresh loop and interactive Git operations keep their usual behavior.
export const PassiveGitRead = Context.Reference<boolean>("echo/PassiveGitRead", {
  defaultValue: () => false,
});

// The driver discards stderr before the RPC boundary. Classify just these known
// Git failures here without carrying paths, URLs or other process output across it.
export function safeStatusFailure(stderr: string) {
  if (
    /index file (?:corrupt|smaller than expected)|bad index file|index checksum mismatch/i.test(
      stderr,
    )
  )
    return "Git index unreadable.";
  if (/detected dubious ownership/i.test(stderr)) return "Git ownership check failed.";
  if (/permission denied|access is denied|operation not permitted/i.test(stderr))
    return "Git file access denied.";
  return "Git status failed.";
}
