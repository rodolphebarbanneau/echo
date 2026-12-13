import * as Schema from "effect/Schema";
import { IsoDateTime, ThreadId } from "./ids.ts";

export const OrchestratorHistoryItem = Schema.Struct({
  threadId: ThreadId,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  preview: Schema.NullOr(Schema.String),
});
export type OrchestratorHistoryItem = typeof OrchestratorHistoryItem.Type;

export const OrchestratorHistoryPage = Schema.Struct({
  conversations: Schema.Array(OrchestratorHistoryItem),
  nextCursor: Schema.NullOr(Schema.String),
});
export type OrchestratorHistoryPage = typeof OrchestratorHistoryPage.Type;

const CONTEXT_PREFIX = "[Context]\n";
const MESSAGE_MARKER = "\n\n[User message]\n";

export function orchestratorUserPrompt(message: string, contextNote: string | null): string {
  return contextNote ? CONTEXT_PREFIX + contextNote + MESSAGE_MARKER + message : message;
}

/** Keep private context and pre-notification wake packets out of previews and transcripts. */
export function orchestratorHistoryUserText(raw: string): string | null {
  let text = raw.trim();
  if (text.startsWith("[Context]")) {
    const marker = text.lastIndexOf(MESSAGE_MARKER);
    if (marker === -1) return null;
    text = text.slice(marker + MESSAGE_MARKER.length).trim();
  }
  if (!text || /^# Wake (?:Packet|Update)\b/iu.test(text)) return null;
  return text;
}
