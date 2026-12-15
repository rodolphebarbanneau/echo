/** Stop waiting in the UI only. The host can still save a late answer to the Action.
 * The deadline protects against a dropped response, not a budget for provider work. */
export async function waitForClarification<T>(
  response: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  const interrupted = Promise.withResolvers<never>();
  const stop = () =>
    interrupted.reject(new Error("Stopped waiting. The answer may still arrive here."));
  const deadline = setTimeout(
    () =>
      interrupted.reject(
        new Error("No reply yet. Check the side chat before sending your question again."),
      ),
    60_000,
  );
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([interrupted.promise, response]);
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener("abort", stop);
  }
}
