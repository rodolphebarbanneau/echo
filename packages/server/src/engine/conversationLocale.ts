import {
  DEFAULT_ACTION_LOCALE,
  detectActionConversationLocale,
  detectConversationLocale,
  type Action,
  type ActionLocale,
  type SpaceId,
} from "@echo/contracts";
import type { OrchestrationStore } from "../persistence/OrchestrationStore.ts";

// Store a language signal, never the text from which it was inferred.
const liveConversationLocales = new WeakMap<
  OrchestrationStore,
  Map<SpaceId | null, ActionLocale>
>();

/** Record confirmed conversation language from direct user messages (orchestrator chat,
 * Ask-first questions, or written Action replies) so subsequent neutral system templates
 * in the same Space/Root stay consistent with the live conversation. */
export function recordConversationText(
  store: OrchestrationStore,
  spaceId: SpaceId | null,
  ...texts: ReadonlyArray<string | null | undefined>
): ActionLocale | null {
  const detected = detectConversationLocale(texts);
  if (!detected) return null;
  return recordConversationLocale(store, spaceId, detected);
}

export function recordConversationLocale(
  store: OrchestrationStore,
  spaceId: SpaceId | null,
  detected: ActionLocale,
) {
  let byScope = liveConversationLocales.get(store);
  if (!byScope) {
    byScope = new Map();
    liveConversationLocales.set(store, byScope);
  }
  if (store.database.db.isOpen && byScope.get(spaceId) !== detected) {
    store.database.db
      .prepare("INSERT OR REPLACE INTO conversation_language(scope, locale) VALUES (?,?)")
      .run(spaceId ?? "", detected);
  }
  byScope.set(spaceId, detected);
  return detected;
}

function readLiveConversationLocale(
  store: OrchestrationStore,
  spaceId: SpaceId | null,
): ActionLocale | null {
  return liveConversationLocales.get(store)?.get(spaceId) ?? null;
}

export function confirmedConversationLocale(
  store: OrchestrationStore,
  spaceId: SpaceId | null,
): ActionLocale | null {
  const live = readLiveConversationLocale(store, spaceId);
  if (live) return live;
  const stored = store.database.db
    .prepare("SELECT locale FROM conversation_language WHERE scope=?")
    .get(spaceId ?? "")?.locale;
  return stored === "fr" || stored === "en"
    ? stored
    : readDurableConversationLocale(store, spaceId);
}

function readDurableConversationLocale(
  store: OrchestrationStore,
  spaceId: SpaceId | null,
): ActionLocale | null {
  const db = store.database.db;
  if (!db.isOpen) return null;

  if (spaceId === null) {
    // Root scope: check recent Root routes and Root Actions.
    const routes = db
      .prepare("SELECT message, outcome FROM root_route ORDER BY rowid DESC LIMIT 8")
      .all() as Array<{ message?: unknown; outcome?: unknown }>;
    for (const row of routes) {
      const detected = detectConversationLocale([
        typeof row.message === "string" ? row.message : null,
        typeof row.outcome === "string" ? row.outcome : null,
      ]);
      if (detected) return detected;
    }
    return readRecentActionLocale(store, null);
  }

  // 1. Recent user/orchestrator interactions in Actions (questions, written answers, authored Actions, preferences).
  const fromActions = readRecentActionLocale(store, spaceId);
  if (fromActions) return fromActions;

  // 2. Recent orchestrator notes recorded in activity log.
  const notes = db
    .prepare(
      "SELECT detail_json FROM activity WHERE subject_type = 'space' AND subject_id = ? AND verb = 'orchestrator.note' ORDER BY rowid DESC LIMIT 6",
    )
    .all(spaceId) as Array<{ detail_json?: unknown }>;
  for (const row of notes) {
    if (typeof row.detail_json !== "string") continue;
    try {
      const detail = JSON.parse(row.detail_json) as { text?: unknown };
      const detected = detectConversationLocale([
        typeof detail.text === "string" ? detail.text : null,
      ]);
      if (detected) return detected;
    } catch {
      // Ignore malformed historical entries.
    }
  }

  // 3. Learned Space preferences (direct user/conversation wording).
  const rules = db
    .prepare("SELECT text FROM learned_rule WHERE space_id = ? ORDER BY rowid DESC LIMIT 6")
    .all(spaceId) as Array<{ text?: unknown }>;
  for (const row of rules) {
    const detected = detectConversationLocale([typeof row.text === "string" ? row.text : null]);
    if (detected) return detected;
  }

  // 4. Goals and checks authored for this Space.
  const goals = db
    .prepare("SELECT title FROM goal WHERE space_id = ? ORDER BY rowid DESC LIMIT 6")
    .all(spaceId) as Array<{ title?: unknown }>;
  for (const row of goals) {
    const detected = detectConversationLocale([typeof row.title === "string" ? row.title : null]);
    if (detected) return detected;
  }
  const checks = db
    .prepare(
      `SELECT c.text, c.expected_proof FROM goal_check c
       JOIN goal g ON g.id = c.goal_id
       WHERE g.space_id = ? ORDER BY c.rowid DESC LIMIT 8`,
    )
    .all(spaceId) as Array<{ text?: unknown; expected_proof?: unknown }>;
  for (const row of checks) {
    const detected = detectConversationLocale([
      typeof row.text === "string" ? row.text : null,
      typeof row.expected_proof === "string" ? row.expected_proof : null,
    ]);
    if (detected) return detected;
  }

  // 5. Space description (explicit user-provided prose).
  const space = store.getSpace(spaceId);
  if (space) {
    const fromSpace = detectConversationLocale([space.description, space.name]);
    if (fromSpace) return fromSpace;
  }

  return null;
}

function readRecentActionLocale(
  store: OrchestrationStore,
  spaceId: SpaceId | null,
): ActionLocale | null {
  const db = store.database.db;
  const rows = (
    spaceId === null
      ? db
          .prepare(
            "SELECT id, source, dedupe_key, ask, summary, proposal_json, resolution_json, ask_history_json FROM action WHERE space_id IS NULL ORDER BY rowid DESC LIMIT 12",
          )
          .all()
      : db
          .prepare(
            "SELECT id, source, dedupe_key, ask, summary, proposal_json, resolution_json, ask_history_json FROM action WHERE space_id = ? ORDER BY rowid DESC LIMIT 12",
          )
          .all(spaceId)
  ) as Array<Record<string, unknown>>;

  for (const row of rows) {
    if (String(row.dedupe_key).startsWith("issue-draft:")) continue;
    // Direct user questions in side-chat carry the strongest live user-language signal.
    if (typeof row.ask_history_json === "string") {
      try {
        const history = JSON.parse(row.ask_history_json) as Array<{ question?: unknown }>;
        for (let i = history.length - 1; i >= 0; i--) {
          const question = history[i]?.question;
          const detected = detectConversationLocale([
            typeof question === "string" ? question : null,
          ]);
          if (detected) return detected;
        }
      } catch {
        // Ignore malformed JSON.
      }
    }
    if (typeof row.resolution_json === "string") {
      try {
        const res = JSON.parse(row.resolution_json) as {
          note?: unknown;
          savedRule?: unknown;
          rationale?: unknown;
        };
        const detected = detectConversationLocale([
          typeof res.note === "string" ? res.note : null,
          typeof res.savedRule === "string" ? res.savedRule : null,
          typeof res.rationale === "string" ? res.rationale : null,
        ]);
        if (detected) return detected;
      } catch {
        // Ignore malformed JSON.
      }
    }
    if (typeof row.proposal_json === "string") {
      try {
        const proposal = JSON.parse(row.proposal_json) as { kind?: unknown; text?: unknown };
        if (proposal.kind === "preference" && typeof proposal.text === "string") {
          const detected = detectConversationLocale([proposal.text]);
          if (detected) return detected;
        }
      } catch {
        // Ignore malformed JSON.
      }
    }
    const source = String(row.source ?? "");
    const dedupeKey = String(row.dedupe_key ?? "");
    if (
      source === "orchestrator" &&
      !dedupeKey.startsWith("goal_proposal:") &&
      !dedupeKey.startsWith("effect:")
    ) {
      const detected = detectConversationLocale([
        typeof row.ask === "string" ? row.ask : null,
        typeof row.summary === "string" ? row.summary : null,
      ]);
      if (detected) return detected;
    }
  }
  return null;
}

/** Resolve the server-side locale for an Echo-generated system Action.
 * Priority:
 * 1. Confirmed language of the direct texts authored for this Action
 * 2. Confirmed language of an associated parent Action (for derived handoff/delivery notices)
 * 3. Confirmed language of secondary texts (e.g. related goal/report text)
 * 4. Latest confirmed live conversation language for the Space / Root
 * 5. Recent durable conversation evidence stored in SQLite for the Space / Root
 * 6. Default locale ("en") — recognized by clients as default fallback when conversation locale is unavailable. */
export function resolveServerActionLocale(
  store: OrchestrationStore,
  input: {
    readonly spaceId: SpaceId | null;
    readonly primaryTexts?: ReadonlyArray<string | null | undefined>;
    readonly secondaryTexts?: ReadonlyArray<string | null | undefined>;
    readonly fallbackAction?: Action | null | undefined;
    readonly preferLiveConversation?: boolean;
  },
): ActionLocale {
  const live = readLiveConversationLocale(store, input.spaceId);
  if (input.preferLiveConversation && live) return live;
  if (input.primaryTexts?.length) {
    const primary = detectConversationLocale(input.primaryTexts);
    if (primary) return primary;
  }
  if (input.fallbackAction) {
    const fromParent = detectActionConversationLocale(input.fallbackAction);
    if (fromParent) return fromParent;
  }
  if (input.secondaryTexts?.length) {
    const secondary = detectConversationLocale(input.secondaryTexts);
    if (secondary) return secondary;
  }
  if (live) return live;
  const durable = readDurableConversationLocale(store, input.spaceId);
  if (durable) return durable;
  return DEFAULT_ACTION_LOCALE;
}
