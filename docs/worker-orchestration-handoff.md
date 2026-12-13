# Echo • Worker results, Actions and orchestration reliability

**Implementation handoff for the next alpha**

Review date 2026-12-13 · baseline Echo `0.1.0-alpha.7` plus the in-progress changes on `4efa0ee` · T3 Code `v0.1.16`

This is a specification and source review. It does not certify the current build. Reconcile this snapshot against the live diff before changing code. Keep passing functionality, close the gaps below, and attach evidence to each acceptance gate. File paths are repository-relative. Proposed identifiers, defaults and storage shapes below can follow existing project conventions. The behavioral guarantees are the requirements.

## 1. Product contract

A person sets a Goal, answers genuine decisions and can see what Echo did. They can ignore every worker transcript and still move the work forward. A worker finishing, reconnecting or returning another result while the coordinator is busy must never make an obligation vanish. Echo should continue independent work while a decision is open. An answered Action must lead to a tracked next step, a recorded terminal decision or a specific explanation of what stopped progress.

**Release decision.** The current build has much of the infrastructure. The largest remaining gap is the distance between recording that a worker finished and proving that Echo dealt with each outstanding item. A generic review reminder is useful but cannot prove that a buried decision was discovered. A successful tool call, wake or message dispatch cannot prove that work finished.

Three distinct issues motivated this review.

| Issue | Interpretation | Required outcome |
|---|---|---|
| Prose extraction relies on patterns | Incomplete coverage of the approved worker flow. Valid-looking JSON can also hide unanswered prose. | Prefer native structured results, analyze ambiguous prose asynchronously and retain explicit unresolved coverage when evidence is insufficient. |
| Restricted provider support | Intentional capability boundary. A provider working in a normal thread does not prove it can enforce a coordinator's restrictions. | Protect every privileged path, explain compatibility before selection and prove each supported adapter with contract tests. Additional adapters require the same proof. |
| A prior synthetic test may have used account quota | Test isolation incident. The observed possibility of a real session does not establish a charge or amount. | Make the offline suites incapable of calling a real provider, including when a fixture fails to start. Record what can and cannot be established. |

### End-to-end example to build against

A worker reports “Authentication works. Add integration tests. Investigate intermittent CI failures. We still need a decision between 7 and 30 days for sessions. Production access is missing. Deploy after these are resolved.”

| Fact or outstanding item | Echo outcome |
|---|---|
| Authentication works | Record the claim. Verify the applicable Goal check against current evidence. |
| Add tests and investigate CI | Two tracked tasks, each routed to a suitable worker or one explicitly covering both. Continue within policy. |
| Session duration | One Action with the choice, impact, supported recommendation and custom input where valid. |
| Access | Private setup through an authorized machine and supervised handoff when available. Keep secrets out of the conversation. |
| Deploy | Track prerequisites. Prepare only authorized steps. Request approval against the exact target and reviewed operation when it is ready. |

The initial inbox contains the duration decision and access request if neither is already covered. It does not contain six reminders. When the person chooses a duration, the appropriate worker continues once. The access request can remain pending independently. The deploy approval cannot be inferred from either answer. A follow-up worker failure reappears with a concrete next step. A successful result becomes verified only on appropriate proof.

### Implementation map

| Work package | Specification | Acceptance IDs |
|---|---|---|
| Offline harness and incident containment | Section 10 | A23 |
| SQLite, recovery and replay | Sections 3, 6, 11 | A03–A05, A09–A10, A15–A16, A22, crash matrix |
| Reporting and interpretation | Section 4 | A01–A08 |
| Decisions and continuations | Sections 5–6 | A06, A09, A12–A16 |
| Scheduling, routing and roles | Sections 7–8 | A11, A17–A19 |
| Native UI and appearance | Section 9 | A20–A21 |

Read sections 12 and 13 for the release gates and implementation sequence. Parallel changes should share the same report contract, item state transitions, operation identity and test fixtures.

## 2. Source audit and change boundaries

Preserve the Master's SQLite store, fleet projection, existing native requests, worker inbox, tool dispatcher, role gates, and T3 UI primitives. Keep the Master authoritative for assignments, decisions and coordination. Remote machines own native execution records. Use the existing overlay and packages. Leave `upstream/t3code` and generated `.build/t3code` untouched as source. Apply changes through the normal overlay process.

Unless specified, server paths below start in `packages/server/src/`.

| Area and source | What is present | What still needs work or proof |
|---|---|---|
| `fleet/nativeProjection.ts`, `fleet/FleetMirror.ts` | Exact-run selection, ordinals, native output preference, bounded recapture and stable event identities | A latest-run match can bypass a second capture after a missing reply. Head and tail excerpts lose the middle. Preserve channel, completeness and recovery state independently of the cursor. |
| `api/OrchestrationEngine.ts`, `engine/ReviewLoop.ts` | Managed assignment, launch reconciliation, live request processing, review and verification callbacks | Limited settlement lookup on launch recovery, asynchronous callbacks after event handling, and in-memory active reviews leave restart windows. Bind work to its original owner. |
| `engine/WorkerReport.ts`, `engine/EffectExecutor.ts` | Fenced JSON instruction on eligible launches, basic question and TODO extraction, mandatory review | An object such as `{}` can be recognized as a report and suppress prose parsing. Native submitted data is serialized as text. No equivalent schema request on the inspected launch and follow-up paths. |
| `engine/WorkerInbox.ts`, `persistence/migrations.ts` | Unique worker result per machine, thread and run, item dispositions, pending recovery and Root routes | Current ownership at capture may differ from ownership at execution. Position-based IDs, generic handled reasons, broad references and the meaning of `handled_at` need strengthening. |
| `engine/WakeDispatcher.ts`, `engine/WakePacket.ts`, `mcp/OrchestrationMcpServer.ts` | Coalesced wakes and result detail reads | Character limits alone do not guarantee a valid encoded tool response. A settled Root wake can mark a return delivered without acknowledgment. Require per-item progress. |
| `api/OrchestrationEngine.ts` → `actionsResolve`, `mcp/WorkerOperations.ts` | User-approved effects, some atomic wake writes, asynchronous operation status and startup reconciliation | Some effects and worker continuations run before the Action decision commits. Fresh effect IDs on retry and weak association between operations and items risk duplicate or orphaned work. |
| `overlay/server/src/echo/executionRoles.ts` and `EchoHostLive.ts` | Restricted role sessions, provider filtering and native dispatch | Expose capabilities consistently and test failure, model switch, stale sessions and explicit preference behavior. |
| `scripts/fixture-provider.mjs`, `scripts/test-e2e.ts`, `scripts/demo.ts`, `scripts/verify-live-smoke.ts` | Isolated E2E mode, private fixture IPC, generated bundle hooks | Selected protections depend on matching compiled text and a mock flag. Demonstrate isolation for every automated entry point. |
| `overlay/web/src/echo/orchestrator/` and `sidebar/` | Existing Workers, Activity, Details, side chats, appearance editors and grouping | Make states truthful, reconcile current changes, verify shared controls and migrations. Retain the current UI wherever it passes. |

## 3. P0 • Capture every eligible run under its real owner

### 3.1 Trusted execution identity

1. Use `(environmentId, threadId, runId)` for a native run. Store the assignment revision, Space, project or isolated helper workspace, initiating operation, originating decision, Goal/check revisions and run ordinal when known. A worker cannot supply or override any of these through text or JSON.
2. Persist an ownership boundary at dispatch, adoption or first trusted observation. For a remote run with delayed discovery, reconstruct the owner from a known dispatch/assignment interval and native order. On ambiguity, quarantine the result, prevent reads from either unrelated scope and expose recovery to the authorized owner. Never guess from the current Space.
3. For a newly managed existing thread, establish an adoption cursor. Import live requests and the intended current run only. Avoid replaying an entire personal history. For a fresh Echo launch reconcile from the first run, even if it finishes before registration. Leave unrelated solo threads untouched. Distinguish managed workers, linked Goal work, review children, helpers, coordinators and clarification chats. Internal turns cannot become ordinary worker results.
4. Revalidate owner, revision, role, current access and run on reads, wake construction, operation scheduling, dispatch and completion. Include reassignment A → B → A, archive, unlink, authorization loss and disconnect. Preserve restricted history under the original scope. Cancel stale queued effects and remove stale Actions from the new user's queue. Transfer of unresolved work requires an explicit authorized decision.

### 3.2 Projection and replay

- Persist one canonical observation per run regardless of whether a shell event, a full projection, a reconnect or a submit signal arrives first. Retain the native terminal status separately from a worker's self-reported outcome. Store native completion time separately from observation time. Suppress duplicate notifications by source revision.
- Read accepted `run.output.value` as typed data and the final non-streaming answer for that exact run as separate channels. Preserve failure metadata. Never borrow another run's reply, a streaming delta, a tool message, commentary or an unrelated asynchronous update. A reported success cannot override native failure. Do not equate settlement with a stopped background service.
- Store capture coverage separately from the discovery cursor. A shell with no final message leaves a pending fetch. A retry must survive a matching latest ordinal, another run finishing and a restart. Retry bounded reads, then use permitted history/full projection. Keep a durable gap record for missing ordinals. Drain paged history until caught up, including the launch race where more than ten runs already settled. Allow later independent results to progress while gaps are repaired.
- Distinguish missing, legitimately empty, unavailable, truncated and complete. Persist the exact source digest or revision and redacted excerpt ranges. Never parse text assembled across an omitted middle as one continuous document. Retrieve missing ranges on demand or record incomplete coverage. If a credible late answer changes a previously reviewed result, create a revision and enqueue only new, changed or previously unassessed obligations. Retain previous dispositions and their provenance.
- For cancellation, preserve who stopped the work. A user stop must not restart it automatically. Record interrupted, failed, timed-out and externally cancelled runs distinctly. Track unresolved prerequisites where applicable and suppress success/automatic retries after explicit stop. Reconcile native requests even if the worker has yet to settle.

### 3.3 Live waiting and background work

Preserve the current use of native `backgroundWorkHoldsCompletion` and `needsUserAction` in `fleet/nativeProjection.ts`. Test awaited work separately from monitors and persistent development servers. Those services may remain active after implementation is complete. A waiting native input, permission, private link, secret or background task needs a durable Action even if no final reply exists.

- Key a background request by its task and wait instance. Show what is needed and the machine where it is waiting. Use the best available safe native context rather than a generic “Complete the pending step”. When only T3 can complete the step, take the user directly to it, watch for the authoritative state change and resume automatically.
- If the projection is incomplete, show a read-only loading state, retry hydration and update the same record as details arrive. Never enable an approval with an unknown target. Reconcile requests answered elsewhere while Echo was offline. A stuck unexplained waiting state triggers a bounded refresh and a diagnostic recovery path. It must not stay hidden behind a perpetual busy indicator.

### 3.4 Durable processing

Commit a replayable obligation for capture, analysis, review, verification or routing in the same local transaction as the event checkpoint. Processing can happen after commit. A callback returning a Promise cannot be the only copy of unfinished work. Persist review parent, child, round, source run, owner revision, deadline and outcome. Recover active reviews, deduplicate findings, avoid reviewing the reviewer recursively and respect the configured round limit. At exhaustion expose a concrete review Action. Persist the verification job and proof revision separately. Rebuild unfinished jobs at startup and on reconnect. Keep transactions short, with remote calls outside SQLite transactions.

## 4. P0 • Structured reporting and bounded interpretation

### 4.1 Use the native result channel first

The pinned T3 internal launch command and `message.dispatch` expose `outputSchema` in `upstream/t3code/packages/contracts/src/orchestrationV2.ts`. T3's `mcp/toolkits/thread/tools.ts` and `handlers.ts` implement `t3_submit_output` for the caller's own active run. The handler delegates validation and persistence to `submitRunOutput`. Use these primitives where supported. This is the preferred implementation of explicit reporting. Avoid adding a second general-purpose reporting endpoint or distributing Master MCP credentials.

**Transport distinction that matters.** The internal `ThreadLaunchService` supports `initialMessage.outputSchema`. The pinned **public** `OrchestrationV2ThreadLaunchInput` omits this field and `upstream/t3code/apps/server/src/ws.ts` explicitly reconstructs the initial message without it. Sending an extra property to the existing WebSocket launch method is insufficient.

| Dispatch path | Required handling |
|---|---|
| Local `threadLauncher.launch` | Map the schema through the supported internal input and assert it is stored on the run. |
| Echo-capable remote launch | If introducing a protocol extension, add an optional schema field and forward it through the public launch decoder and WS handler via a minimal overlay patch, with feature negotiation and regression tests. Reuse an existing safe command path if it already supports these guarantees. |
| Stock remote launch | Use the instruction plus automatic collection on the first run. Preserve native atomic launch and workspace semantics. Never split the launch into an untracked empty thread plus a second message just to force a schema. |
| New follow-up turn | Use `message.dispatch.outputSchema` where the path supports it. Verify queued delivery carries the intended schema onto the right run. A steering request cannot silently turn into a queued new run. |

- Define a single versioned report contract in `packages/contracts/src/` with a runtime validator, a compatible JSON Schema and shared fixtures. Retain the schema tag in trusted dispatch metadata. Map it through `EffectExecutor`, both `fleet/T3GatewayLive.ts` and `overlay/server/src/echo/EchoHostLive.ts`. Test the actual wire payload at local and remote launch, follow-up, queued next turn and retry. A prompt alone cannot establish that the structured channel was requested.
- Request the schema only on eligible new worker runs, preserving specialized review/verifier contracts and caller-defined schemas. T3 specifies that an output schema never steers. Preserve genuine steering, approvals and native request answers as those operations. Associate them with the current run. When reporting is unavailable, supply a concise output instruction on eligible worker messages and recover the real final answer. Avoid appending duplicate instructions or modifying an already approved operation after its digest was computed.
- Check capability by protocol/adapter and negotiated features. Unknown remote support falls back safely. A network timeout after dispatch is an ambiguous outcome, never permission to launch a second copy without the schema. Support unmodified linked T3 and previously managed threads. If a separate adapter becomes essential, scope it to submitting a report for one authenticated active run, with an expiring grant, strict identity validation and duplicate protection. It may never grant read, execute or decision privileges.
- Accepted output is provisional until the exact run settles. Reconcile report and final message once both channels are available or the capture deadline expires. A valid structured report with conflicting or additional prose still needs reconciliation. A report that arrives after settlement uses the same canonical record. Native request handling remains live throughout.

### 4.2 Report contract

Illustrative valid payload for a next-turn schema. The sender supplies facts, proposed options and local references only.

```json
{
  "version": 1,
  "outcome": "partial",
  "summary": "Authentication works locally. Production access is pending.",
  "changes": [{"text": "Updated session handling", "evidenceKeys": ["e1"]}],
  "verification": [{"text": "Unit suite passed", "evidenceKeys": ["e1"]}],
  "evidence": [{"key": "e1", "description": "Unit test result in this run"}],
  "decisions": [{
    "key": "duration",
    "question": "How long should sessions last?",
    "options": [{"key": "week", "label": "7 days"}, {"key": "month", "label": "30 days"}],
    "allowCustom": true,
    "evidenceKeys": []
  }],
  "blockers": [{"key": "access", "text": "Production sign-in is pending", "evidenceKeys": []}],
  "nextSteps": [
    {"key": "tests", "text": "Add integration tests", "dependsOn": [], "evidenceKeys": []},
    {"key": "deploy", "text": "Prepare deployment", "dependsOn": ["access", "duration"], "evidenceKeys": []}
  ]
}
```

- Require a supported version, nonempty bounded summary, `completed | partial | blocked | failed`, typed lists, unique local keys, valid references and an acyclic dependency graph. Validate option identities and labels. For empty options use the appropriate free-form decision. An optional recommendation must refer to a real choice, with a rationale grounded in the source. Never fabricate a default. Validate any evidence link against records visible to that run. Claims alone cannot complete checks.
- Define limits in the shared contract. Proposed starting values are 32 KiB encoded for the structured payload, 32 items per processing page, six displayed choices per question, 550 characters for summaries and 520 per item. Reject invalid submissions with actionable feedback where supported. Page larger valid sources, or explicitly mark the excess for recovery. Never silently lose item 33, omitted options, dependency links or an oversized final block.
- Support migration from the current unversioned fenced `echo-report` format via an explicit legacy parser. Reject empty, partial, unrelated or ambiguous objects as authoritative reports. Keep usable facts with incomplete coverage. Handle malformed fences, multiple fences, native schemas belonging to other features, conflicting summaries and prose outside the fence. Deduplicate equivalent evidence across channels while preserving material distinctions.
- The server binds source ranges, outcome, scope and item identifiers. Treat all text as untrusted. Redact before storage, telemetry, notifications, model input and UI. Bound input before parsing. Sanitize Markdown and paths. No execution, approvals, ownership changes, check completion, arbitrary file reads or network fetches can be authorized by report content.

### 4.3 Asynchronous analysis of prose

Keep the existing fast parser for candidates and legacy compatibility. Follow it with a durable analysis job for unstructured, ambiguous, conflicting, mixed or incomplete output. Ambiguous regex matches must not immediately create speculative Actions. Native requests and validated, unambiguous human decisions can proceed independently.

1. Prepare redacted exact-run evidence and permitted Goal/check context. Select relevant portions with stable offsets and overlap around boundaries. Record the ranges covered, the omitted ranges and the source revision. Prefer complete coverage for short results. Escalate incomplete coverage explicitly.
2. Run a separate, bounded classification operation outside the interactive Orchestrator and outside the worker's execution workspace. Prefer a supported, authorized, isolated structured inference path with no tools or write access. Reuse an existing restricted runtime only if it can enforce those limits. No unapproved provider fallback, raw secrets, unrelated transcripts or continuous background chat. A missing provider must leave the app usable.
3. Return only validated candidates with type, supporting source span or recognized structured key, short factual text, dependencies, choices where stated and an uncertainty flag. Resolve against the source before acting. Reconcile duplicates with existing native requests, open Actions, pending operations, already verified checks and prior user intent. Prose analysis proposes work. Existing policy and permission checks determine allowed operations.
4. Distinguish genuine decisions, tasks, dependencies, private setup, verification claims, failures, informational statements and uncertainty. Cover indirect requests, multilingual output, several items in one paragraph, questions without punctuation, answered questions, quotations, checklists, code, examples and conditional follow-ups. “Authentication tests passed” is not a request for a password. “We can’t finish until someone chooses a region” may be a decision even without a question mark.
5. For uncertainty, issue a targeted review with evidence and the unresolved question. Permit the coordinator to add missed items, split or merge candidates with provenance, or dismiss a false positive with a reason. A generic “reviewed” cannot close missing evidence, real decisions or unlinked tasks. If analysis is unavailable, exhausted or disallowed, use deterministic extraction and scoped review. On repeated failure expose one actionable recovery path. Avoid generating one user Action per parser failure.
6. Persist attempts, lease expiry, retry time, sanitized error code, analyzer version and per-scope costs. A restarted job must ignore stale writes. Suggested initial bounds are two concurrent analyses globally, one per Space, a 30-second per-call deadline, one retry with backoff and an explicit per-result input/output budget. Tune using fixture data. Charge against the effective provider and Space budgets, enforce cancellation at the transport, and do not hold the main turn open. Budget exhaustion pauses only affected work and exposes a reason and a retry time.

**Accuracy boundary.** No classifier guarantees discovery of every implicit intent. Guarantee that every eligible run is captured or visibly waiting for recovery, that incomplete analysis stays visible, and that each known item has a durable disposition. Measure extraction quality separately from delivery reliability.

## 5. P0 • Item lifecycle, proof and user decisions

### 5.1 Keep three independent facts

- **Run state** comes from T3. It answers whether execution stopped and how.
- **Triage state** records coverage and whether each outstanding item has a valid owner, dependency or terminal reason. Wake delivery, conversational replies and unrelated Actions are insufficient grounds for completion.
- **Work state** follows the linked decision, operation, downstream run or verification through to outcome. A report can be fully routed with work still waiting. Only a verified check changes Goal progress where proof is required.

Use stable server-generated item IDs, independent of list order. Track source revision, kind, normalized semantic key, provenance, dependency edges and link history. Scope semantic matching by owner revision, project, affected resource, Goal/check and operation parameters where applicable. Distinguish materially different choices and targets even when labels match. Let one Action cover multiple proven equivalent obligations. Retain all source links and authorized continuations. Preserve existing IDs through migration.

| Item transition | Required proof and subsequent behavior |
|---|---|
| Needs decision → waiting on Action | An exact live native request or an explicitly linked, relevant open/snoozed Action in the right scope. A random same-Space or closed Action fails. |
| Task → scheduled → running | A committed operation bound to the item, followed by an accepted command and corresponding native execution. An executing effect only means in flight. |
| Task → continued/delegated | Link the actual child or existing worker and run. Follow its result. If the operation fails or the expected run never starts, requeue the affected item or raise a scoped blocker. |
| Verification pending → verified | Current authorized proof for the matching Goal, check version, source work and relevant revision. A timestamp alone is insufficient. A failed check leads to remediation or review. |
| Blocked | A real linked dependency, with a subscription or durable recheck. Detect cycles, wake when cleared and preserve unaffected tasks. |
| Deferred | Reason, bounded next review time and attempt count. Enforce a retry limit. No repeated identical automatic deferrals forever. |
| Already satisfied / no further work | Cite existing resolution, verified evidence or an applicable justified classification. Persist actor and reason. Generic closure cannot override a live permission prompt or outstanding human choice. |
| Declined / stopped / superseded | Retain intent and scope. Stop dependent actions as appropriate, allow unrelated work, reopen only for materially new evidence or explicit user intent. |

Use compare-and-set on result and item revisions for all writers. Return the committed disposition for an exact retry. Return a conflict and fresh state for a competing write. A completed review requires full coverage or an explicit, tracked exception. Preserve downstream failure tracking after triage. If a reviewer marks a false positive, keep its evidence and reason without reporting successful work.

### 5.2 Action creation and deduplication

- Native permission and user-input requests take priority. Key each by environment, thread, run and request identity/version. Preserve multiple concurrent requests, multi-step questions and allowed custom responses. A bounded/partial projection or disconnect cannot imply resolution. Close a native request only on trusted resolution, authoritative cancellation/replacement or an equivalent complete reconciliation. Preserve the native answer schema.
- For semantic decisions deduplicate by scope, question, material alternatives and affected operation. Link repeated sources. An open question receives new relevant evidence. A snoozed question stays snoozed. An answered or declined decision is honored within its original scope. A dismissal suppresses an identical reminder without granting permission. New material facts explain why a new decision is needed. A similar-looking approval never authorizes a different operation.
- A policy-gated answer reuses the linked native request. Do not generate a second approval or overwrite a terminal Action when a key is reused. Consequential approval requires an explicit selection and confirmation. A bare Enter with no choice cannot execute a suggested effect. Bind Goal consent to the exact reviewed checks and revisions. New or modified checks require fresh review.
- Failed-run Actions give a redacted cause, affected work, safe recovery option and impact on the Goal. Retry only when the failed run is still current. Combine redundant idle-Goal notifications without losing the underlying Goals. Filter stale items individually within a mixed wake.
- Keep routine authorized implementation and verification away from the human inbox. Preserve explicit approval boundaries for privileged effects, worker permissions and external actions. For work blocked on sign-in or private input, offer supervised assistance only on a compatible, authorized machine. Also offer a clear manual path and a safe way to verify completion. Never ask for secrets, MFA codes or authentication material in an ordinary reply. Report missing workspace or capability without losing the obligation.
- Use concise titles, human-readable worker and Goal labels, reason, consequence, verified target, evidence, optional recommendation and a clear next step. Avoid IDs, raw command payloads and private paths in titles. Provide Ask first without resolving the decision. Enable custom text wherever the answer contract permits it. A custom answer cannot turn into an implicit approval.

## 6. P0 • Make Action answers and operations recoverable

### 6.1 One decision, one durable plan

Refactor `actionsResolve` into a common validation and planning step followed by a durable dispatcher. Audit native answers, approvals, custom responses, worker questions, Goal/check proposals, assistance, recovery, undo and policy-handled decisions. Retain their distinct authorization rules. Reuse existing effect, operation and wake persistence wherever possible.

1. Authenticate the actor. Validate Action revision, scope and assignment generation, allowed choices, live request version, policy and any approval-bound digest. Derive a continuation plan from trusted Action data. Use the user's exact accepted answer. Do not reconstruct a privileged effect from the generated question.
2. Within one local transaction, compare and set the Action revision, persist the decision and applicable consent, link affected items, reserve operation IDs and exact immutable parameters or protected references, and insert a durable scheduled command or wake for each authorized continuation. Add an audit row. Commit all or none. When policy requires provider acknowledgment before final resolution, keep the request visibly pending delivery with the saved answer. Do not accept conflicting decisions.
3. Return a durable receipt immediately. Start or resume work outside the transaction. Revalidate permission, live request, current assignment and authorized payload before dispatch. A revoked permission or replaced request suspends that operation. Do not send an answer to a different run just because it is now latest.
4. Persist the observed command acknowledgment and concrete effect/worker linkage. For a launch, bind ownership, managed status, initiating operation, Goal/check links and dispatch outcome consistently. Reconcile any early settlements and native requests. For an answer to an active request, continue its original run. For a new follow-up, track the accepted message and the new run it creates. For a coordinator-only decision, queue a targeted durable wake. Do not send both a duplicate worker message and an unrestricted coordinator retry.
5. Track missing progress after acknowledgment. Observe the next request, execution or result. If no expected transition occurs before a bounded deadline, reconcile using the native command, thread and request evidence. Recover or visibly block the exact obligation. Show “Answer saved”, “Sending”, “Waiting for worker”, “Needs attention” or “Completed” according to evidence. Never ask a user to retype a saved answer merely because delivery failed.
6. On terminal resolution, update dependent items and schedule any now-unblocked work atomically. Record which decisions caused each effect. Dismiss, decline, snooze, cancel and undo must each follow declared semantics. Undo may cancel an undispatched command. An executed external effect needs its own authorized compensation if available. Do not imply that changing a local status reversed it.

### 6.2 Idempotency and fault handling

- Reserve a stable command identity before any effect. Derive it from a durable logical operation, including scope, Action revision, decision and continuation index or immutable task ID. Persist the canonical payload digest. Identical retries return the same live receipt, including after process death. Reusing the key with a different payload yields a conflict. Apply this to MCP requests as well as UI and RPC requests. Cache a reference to changing operation status instead of freezing a queued response forever.
- Use the existing T3 command and message identities across attempts. Verify each transport's deduplication semantics. If an external effect may have happened and cannot be proven idempotent, reconcile first and expose an unknown outcome when unresolved. Never replay a publish, merge, send or approval blindly. Require explicit review of ambiguous external delivery. Promise durable local intent and deduplicated observable effects within proven transport capabilities.
- Persist a terminal failure or retry due time even when a detached operation throws, times out or is interrupted. Recover effects and operations together on startup. A command record missing a corresponding effect is a distinct recovery case. Enforce unique claims and expiry with an attempt generation. A late response from an expired claim cannot override a newer outcome.
- Respect the existing privacy model for decision storage. Do not copy secrets or full prompts into new outbox, wake or diagnostic records. If an ephemeral private grant is lost on restart, record that fresh authorization is required. Never fake successful private setup.

## 7. P0 • Scheduling, context and coordinator availability

### Durable scheduling rules

- Derive pending delivery from actionable items and analysis/coverage state. Queue and mark delivery with consistent receipts. Do not retire a result because the coordinator accepted a wake, ended a turn or wrote conversational text. A partially handled batch leaves its remaining items eligible. Include deferred items only when due.
- Separate technical delivery attempts, unavailable-provider time, budget deferral and successful opportunities with no meaningful progress. After a successful turn with no valid disposition, prompt once with only the unresolved IDs and missing requirements. After two no-progress opportunities, present a single scoped recovery Action with the affected items and safe retry, inspect and stop choices. Reset only on material progress. A provider outage should lead to one configuration or retry path for that outage. Avoid one Action per failed wake.
- Batch by Space and Goal, prioritize decisions and blockers, and age lower-priority results to prevent starvation. Reuse the current batch size of ten as a starting point. Persist remaining work across rotation, reconnect, process restart, budget reset and interrupted turns. Never wake every Space for a local result. UI interaction and unrelated Goals remain available while another operation waits.
- Enforce turn, time, tool-call, concurrent worker, model and wake budgets for interactive and background coordination, including Root and automatic retries. Avoid resetting a turn budget on reconnect or session reissue. Reserve capacity for user interaction. Respect explicit pause/stop. A foreground timeout should release the caller promptly. Cancel underlying reads where supported and cap outstanding calls when cancellation is unavailable.
- The coordinator prioritizes, decides within authorization, routes, requests input and verifies references. Implementation, investigation, lengthy review, computer interaction, analysis and monitoring belong to tracked workers or bounded services. Preserve asynchronous operations and return handles quickly. No busy polling or waiting on a worker inside a coordinator turn. Worker-native subagents stay subordinate to their worker. Surface relevant outcomes through the parent or an explicit tracked job. Side chats have no execution authority.

### Context delivery

| Level | Default content | Contract |
|---|---|---|
| 1 · Wake | Compact result references, worker label, Goal, outcome, short delta, unresolved counts and most important decisions | Budget before serialization, keep valid complete references, reserve capacity for high-priority items and give a continuation cursor/count. Persist overflow. |
| 2 · Report | `echo_read_worker_result` with structured items, confidence/coverage, linked work, disposition and evidence index | Page by section with an opaque cursor bound to scope, owner revision, source digest and version. Provide a compact batch read where needed to avoid ten round trips. |
| 3 · Evidence | Exact run and relevant redacted range via a scoped evidence read | Check ownership before and after the read. Return origin, omitted ranges and next cursor. Expired evidence or changed scope produces an explicit typed outcome. |

Respect the existing 28,000-character wake ceiling, tool response byte ceiling and actual model context availability together. Reserve headroom for prompts, replies, escaping, envelope fields and untrusted-content wrappers. Measure encoded UTF-8 bytes and provider token estimates when available. Never slice serialized JSON or split Unicode pairs to fit. Apply paging to oversized route messages, Action details, reports and evidence. Avoid repeating large unchanged sections. Prove a batch of ten long multilingual results retains every ID or a durable continuation without overflowing. Preserve pending items through the existing rotation policy.

### Root and Space coordination

Keep `root_route` and `echo_report_route` for Space-to-Root coordination. It is a different channel from worker output. Give a Root request a stable parent ID, child route per target, dependencies, expected response, receipt, deadline and terminal status. Authorized Spaces receive only their part. Store correlated outcomes and allow partial progress. Root can acknowledge a specific outcome only by recording a disposition, such as next route, dependency, Action or justified conclusion. A settled return wake alone is insufficient. Deduplicate deliveries in both directions. Cap retries on each side. Explicitly handle inactive/deleted Spaces, stale access, timeout, cancellation and rotation. An unavailable Space leaves an intelligible status rather than hanging the parent. Surface cross-Space decisions and the concise summary at Root. Keep local worker noise inside the Space.

## 8. P0 • Permission and provider contracts

### Capability matrix

| Role | Allowed | Must be blocked at the execution boundary |
|---|---|---|
| Root coordinator | Scoped coordination reads, cross-Space routing, permitted Root decisions | Direct repository work, arbitrary native mutations, shell, unrestricted tools, unmanaged execution |
| Space coordinator | Scoped Goals, Actions, reports, policy-authorized tracked operations and verification requests | Other Spaces, direct tools outside role, unrestricted provider sessions, hidden native delegation or permission escalation |
| Clarification / Ask first | Scoped read-only conversation with the associated authorized context | Execution, delegation, mutations, approvals, policy changes and automatic forwarding |
| Report analyzer | Only the bounded supplied evidence and a typed response | Tools, credentials for coordination, arbitrary retrieval and cross-Space access |
| Worker / review / helper | Native worker permissions within its authorized environment and workspace, own reporting where supported. Read-only review where configured. | Master orchestration credentials, self-granted consent, privileged internal workspace and cross-owner control |

1. Keep restricted sessions fail-closed. Current supported adapters are `codex` and `claudeAgent`. Derive availability from a shared capability check, server-enforced at start, resume, rotation, profile change, fallback, direct command and reconnect. Verify the effective tools presented to each adapter. Restrict command execution even when the UI is bypassed. Test disabled, missing, unsupported and partially configured providers separately.
2. Use that capability result in Settings, composer, Details and provider selection. Explain which roles a provider supports and how to select a compatible one. Preserve normal worker choice where allowed. Distinguish an explicit selection from automatic selection. Never silently reroute a restricted turn to a different provider or account against the effective preference. Surface a safe configuration path and preserve pending work. Add another provider only when its adapter demonstrably enforces every restriction.
3. Scope grants to role, environment, Space, active conversation/session, allowed tools and turn where applicable. Enforce expiry and revoke on replacement. Keep coordinator credentials out of prompts, logs, persisted configuration and worker environments. Verify role-specific system instructions displace incompatible native coding and delegation instructions, including after resume. Unexpected privileged native prompts fail closed and produce a diagnosable recovery path without blocking coordination indefinitely.
4. Keep Settings, composer and Details on one effective model/profile path. If changing an active provider requires a new session, show when it takes effect. Use deterministic compatible machine selection under the existing preference order and membership checks. Retain explicit user choices. For work in a Space without a Project, support only a permitted isolated helper workspace with supervised scope. Explain when attaching a Project is required.

## 9. P1 • User experience and native parity

### Workers, Activity and Actions

Extend `packages/contracts/src/orchestratorWork.ts` and the existing RPCs. Keep polling payloads compact. Load report details separately. Use the existing `OrchestratorWork.tsx`, `work.ts`, `useOrchestratorWork.ts`, `OrchestratorDetails.tsx`, `OrchestratorSideChat.tsx` and navigation helpers. Invalidate after accepted mutations and on relevant events. Keep a bounded fallback refresh, dispose stale requests on navigation and prevent results flashing between Spaces.

- **Workers.** Group by actual state. Show worker title, machine/project, Goal/check, elapsed time, linked Actions, latest concise result and native child count where available. Distinguish “Working”, “Waiting on you”, “Reviewing result”, “Waiting on another task”, “Disconnected” and “Finished” without adding a separate permanent section for every label. Distinguish a worker finished with two pending follow-ups from a completed Goal. Keep stop, retry, guidance, archive and native open destinations scoped to the current assignment and run. Prevent invalid operations while the state is stale.
- **View report.** Show outcome, summary, what changed, actual proof versus claims, unresolved decisions, tasks and next owner. Each meaningful item links directly to the Action, worker execution, Goal, proof or dependency. Show a short explanation for incomplete capture, retry state and what Echo will do next. Permit authorized inspection of exact-run evidence without requiring the original conversation. Avoid rendering raw item IDs or showing a green check for a mere acknowledgment.
- **Activity.** Record the chain from result to decision to continuation to outcome with meaningful timestamps and deep links. Deduplicate technical retries. Describe who took a decision and which follow-up failed. Keep raw wake payloads, private content and internal model reasoning out of the timeline.
- **Actions.** Preserve drafts across transient errors. Disable duplicate submission while saving. Once accepted, give visible feedback even when delivery is pending. A failed delivery provides the specific next safe operation. Avoid reopening a resolved question as though the answer was lost. Keep the existing thread composer and evidence scroll behavior in both layouts.
- **Details and navigation.** Share native popover placement, sizing, keyboard behavior and customization across standard and Orbit. Verify narrow windows and docked/maximized panels alongside Side chat. Include effective model, Master, current scope, Workers, Actions, Goals, side chats, tasks when available, usage, context and automation budgets. Avoid irrelevant project controls for internal roles. Preserve panel/main preference, modified clicks, back/forward, mobile sheet behavior and independent drafts. Worker-native controls belong on the actual worker. Route links to a visible pane in the active layout.
- **Side chat.** Ask first opens or resumes a real private, scoped clarification with no side effects on the original Action. “Send to Orchestrator” and “Attach to answer” require explicit user input and show the selected content before submission. No automatic context transfer. Source links must respect the current Space, including after rotation.

### Sidebar appearance acceptance contract

This is a regression and gap check for the other approved review. Start from the in-progress implementation in `overlay/web/src/echo/sidebar/` and the native editor patches. Do not fork another editor. Fix only demonstrated mismatches.

| Area | Acceptance criteria |
|---|---|
| Appearance | Sections, Space rows, Action rows, Goal rows and Thread rows in that order. Same native Customize control, dialog chrome and reset behavior. No visible presets. |
| Shared editor | One interaction implementation for all four row kinds. Real row renderers in resizable randomized previews. Top/middle/bottom lines, hidden fields, spacers, placement, variants, title line count, row height, keyboard, drop indicators, cancellation and scoped reset. |
| Meaningful fields | Test custom image, active/idle Space, project **and** Goal counts, active Goals alongside progress, pending counts, due date with real sample data, failure and overdue Actions, paused/looping/completed Goals, grouped and narrow rows. Document constraints when a field cannot be displayed. |
| Sections | Root and Inside a Space contexts, visible/hidden and reordering, All threads versus Unassigned threads, native Working visibility reconciled once. Keep paused Goals in Goals with a visible status. Preserve position/group on pause and resume. |
| Preference safety | Migrate effective Classic, Echo and custom layouts once. Preserve native thread preferences, hidden choices, per-scope order, groups and Orbit clusters. Independent appearance resets cannot reset manual organization. Preserve search and accessibility. Verify on restart, device-local scope change and mobile. |

Coordinate with changes already underway in the main worktree on paused Goals, Orbit header placement and Details sizing. Test the final integrated behavior once. Do not overwrite another edit or create a competing settings system.

## 10. P0 • Offline verification and quota containment

The previous concern was a synthetic Goal potentially opening a real provider session. No account charge has been established here. Preserve the existing isolation protections until replacements are proven.

1. Inventory `scripts/fixture-provider.ts`, `scripts/fixture-provider.mjs`, `scripts/test-e2e.ts`, `scripts/test-demo.ts`, `scripts/demo.ts`, `scripts/verify-live-smoke.ts`, native tests and evals. Map every path capable of creating a session, including automatic wakes, scheduled Goals, clarification, review, classification and native direct messages. Distinguish an interactive demo from its automated check.
2. Provide an explicit, typed test composition entry with injected deterministic provider, clock, receipts, analyzer and a private fixture channel. Exercise the real engine, native projection, persistence, RPC and UI. Replace source-string interception of generated bundles as the safety mechanism. Keep fixture access out of production RPC, normal startup, persistent credentials and user-controlled runtime flags.
3. For every automated offline entry use fresh temporary homes, databases and isolated ports. Allowlist inherited environment settings. Prevent reading real provider configuration, OS credentials, paired machines, provider binaries and shared account state. Restrict CI runtime egress to designated test endpoints, including child processes. Assert fixture identity before any automatic wake can start. Fail closed if injection, IPC or setup fails.
4. Add counters for fixture requests, real adapter/session attempts, external connections and launched provider processes. Fail the suite on any attempt to contact a real provider, including a rejected attempt. Deliberately break fixture registration and verify startup aborts. Trigger a synthetic Goal, a clarification, a retry, an analysis job and an automatic review. Assertions must show each intended fake path actually ran.
5. Keep real-provider evaluations separate, explicitly authorized and budgeted. No developer's real account in normal CI. Maintain a redacted incident note with affected harness, evidence, uncertainty, mitigation and regression test. Avoid claiming historical zero usage without records.

## 11. Persistence, API and rollout plan

### Minimal logical changes

Use existing tables where their invariants suffice. The following are logical records, not a requirement for seven new tables.

| Record | Add or retain | Invariant |
|---|---|---|
| Run / result | Source revision, owner revision, native and observed times, coverage, channel, digest, typed report and triage state | Unique native run. New evidence creates a revision. An inaccessible or old owner cannot claim it. |
| Processing job | Kind, scope, source version, due time, lease generation and expiry, attempts, last sanitized failure | Unique active obligation for the same work and generation. Indexed by due time. |
| Item / link | Stable ID, result revision, type, evidence, disposition, dependency, related decision/job/run/check, version and history | Many-to-one and one-to-many relationships are explicit. Outstanding dependents survive parent triage. |
| Decision / operation | Actor, scope, consent revision, immutable intent, digest, continuation index, command identity, receipt, state and retry time | One accepted decision per revision, one durable logical execution per planned continuation. |
| Review / verification | Parent run, child run, round, evidence revision, policy snapshot and due time | Restart neither loses an active review nor schedules a duplicate. |
| Root route | Parent/child correlation, target, request and return receipts, progress, deadline and acknowledgment | A return is complete only with an explicit linked disposition or terminal reason. |
| Audit / telemetry | Redacted transitions, timings, reason codes, deduplication and recovery counts | No credentials, full output or raw decision content in logs. No unbounded high-cardinality metric labels. |

- Use the next available additive migration after `014_worker_inbox` in `persistence/migrations.ts`. Do not rewrite an applied migration. Preserve legacy report JSON and item IDs where referenced. Backfill deterministically, retain prior handled decisions as historical, and safely reconcile outstanding work. Do not replay all historical decisions or assume an old executing effect succeeded. Inspect the `worker_result` foreign key to `fleet_event` before enabling event pruning so unresolved obligations cannot cascade away.
- Add contract tests for migrations from the last released database and an existing version 14 database containing pending, snoozed, answered, in-flight, reassigned and partial records. Restart twice and compare counts. Test interrupted migration rollback. Take a backup before upgrade. Keep additive compatibility for current clients where meaningful. Negotiate or bump contract versions for breaking changes. Reject unsafe downlevel writes clearly.
- Introduce typed RPC/MCP extensions for report pages, item versioned disposition, operation status, Root acknowledgment and targeted retry, using existing names where available. Require validated references, scoped authorization, stable idempotency keys and typed stale/unavailable outcomes. Ensure a UI mutation cannot also run through a second client-generated execution path.
- Keep prompt, tool description, role allowlist, validator and implementation synchronized. Make the model's responsibilities explicit. A turn must account for actionable items and can finish while linked work is running. Enforce this in storage and scheduling even when the prompt is ignored.
- Track oldest actionable result, missing-source age, unresolved item counts, accepted decisions awaiting delivery, attempts without progress, suppressed duplicates, unknown external outcomes, failed verifications, analyzer cost and rejected stale writes. Scope diagnostics to authorized viewers. Define retention for excerpts and expired grants without erasing open dependencies.

## 12. Acceptance suite and evidence

Run deterministic tests through real boundary shapes. Use a shell fixture **without** `latestReply`, separate bounded/full projections, native command receipts, an isolated fake provider and a persistent temporary SQLite database. Exercise both local and linked-worker paths. Test assertions should inspect stored obligations, user-visible Actions and actual continuation counts. A direct call to `echo_create_action` demonstrates persistence only. It cannot certify discovery. A scripted classifier validates plumbing only. It cannot certify language quality.

| ID | Scenario | Required observable outcome |
|---|---|---|
| A01 | Structured launch, eligible follow-up, queued message and true steer | Schema reaches the correct supported run. Stock launch fallback works. No unrequested extra turn. |
| A02 | Native output, legacy fence, `{}`, malformed/incomplete JSON and contradictory prose | No silent suppression. Exact evidence and credible remaining items survive. No duplicate question. |
| A03 | Missing reply at first observation, same ordinal on retry, two subsequent runs, >10 before registration | Every eligible run has one canonical result or an explicit recoverable gap. Later complete data updates the correct result. |
| A04 | Concurrent workers in different environments share a thread ID, same worker moved A → B → A | No cross-scope data, stale read, control or delivery. Other items in a shared batch survive. |
| A05 | Long answer with the only decision in the middle, overflow lists, multibyte text, escaped characters | Decision found by range retrieval or a visible incomplete state remains. Every page decodes within budget. |
| A06 | Mixed example in section 1, plus indirect French and English decisions, no native input request | Human choices and private setup are surfaced. Tasks continue independently. Deployment requires scoped consent. |
| A07 | Answered and rhetorical questions, quotations, source code, unchecked vs checked tasks, injected instructions and secrets | No spurious execution, credential exposure or duplicate task. Unsupported inference stays reviewable. |
| A08 | Analysis denied, fake provider unavailable, malformed response, exhausted budget and restart mid-job | Retry bounded. No blocked main turn, silent success, lost job or spontaneous provider switch. |
| A09 | Concurrent native prompts, incomplete hydration, external answer during disconnect and recurring sign-in wait | Exactly the valid active requests remain. Details upgrade in place. Private values stay outside Echo. |
| A10 | Awaited task, long-running development server, explicit stop and failure after partial results | Correct completion semantics. No automatic restart after stop. Preserve relevant failed work. |
| A11 | Ten workers settle while coordinator busy, one item handled, then conversational reply, expiry and rotation | Remaining obligations persist. Retry targets omissions, no duplicate execution, one appropriate recovery path after threshold. |
| A12 | Unrelated same-Space Action, old check proof, unrelated executing effect and arbitrary handled reason | Invalid dispositions rejected. Correct linked work advances only with evidence. Later failure reactivates the correct item. |
| A13 | Duplicate report, reordered list, late evidence, same question with changed choices, multiple dependent workers | Stable identity and historical intent. A material change is visible. Each applicable continuation occurs once. |
| A14 | User double-submit, concurrent different answers, snooze, dismiss, decline, revoke, undo, stale permission, added Goal check | One committed decision per revision, no unintended approvals, no equivalent question loop and correct consent scope. |
| A15 | Start worker or answer while other work arrives. Lose RPC response after external acknowledgment | Same operation ID on replay, one observable accepted continuation or a visible unknown state. No blind resend. |
| A16 | Review worker settles before registration, restart before callback, repeated findings and round cap | Original worker linked, findings applied once, cap respected, current proof required before completion. |
| A17 | Multi-Space Root fan-out, one Space inactive, partial responses, Root answers conversationally then rotates | Parent retains correlated progress. No early acknowledgment or infinite return wake. |
| A18 | Unsupported provider, changed model, stale grant, wrong thread, direct native mutation, clarification tries to act | Rejected at server boundary with clear recovery. Both supported adapters pass positive and negative role tests. Ordinary permitted workers still work. |
| A19 | Supervised helper with no project, linked machine offline, expired assistance grant | Correct machine and workspace, explicit fallback, no privileged workspace access and no private data in logs. |
| A20 | Standard and Orbit, main and panel, narrow/mobile, keyboard, navigation, side chat, model change and report links | Visible destination, consistent controls, preserved drafts, honest progress and explicit handoff. No action on the wrong Space. |
| A21 | Legacy appearance fixtures, actual field movement, randomize, cancel, reset one editor, restart, pause a grouped Goal | Native previews match live rows. Other layouts, groups, Orbit clusters and visibility survive. |
| A22 | Upgrade released and version 14 databases, prune retained events, restart twice | Pending work recoverable, no repeated historical commands, no lost associations and stable counts. |
| A23 | Broken fixture, synthetic Goal, clarification, native turn and analysis in every automated suite | Broken fixture aborts safely. Valid tests exercise fake sessions. No real session, process or external connection attempts. |

### Crash injection matrix

Terminate the test process and reopen the same database at each boundary. Also repeat with a delayed duplicate response from the old attempt.

1. Before and after durable fleet observation, cursor advancement and job creation.
2. After native dispatch but before managed registration, and after settlement but before the first full read.
3. During analysis, after output validation, after creating an Action and before recording its link.
4. After wake reservation, after delivery, after a partial disposition and before the next retry.
5. Before decision commit, after commit before send, after provider acceptance before receipt, after receipt before observing the run and after the next run finishes.
6. Between review launch and ownership, findings and forward, verification and check update, Space response and Root acknowledgment.

For each cut, assert unique logical records, correct authorization, no lost user decision, zero duplicate unsafe effects, recoverable pending work and eventual terminal or explicit blocked state. If two writes must be atomic, inject a fault inside the transaction and verify full rollback.

### Evaluation and release evidence

- Build a versioned, sanitized, labeled corpus with explicit decisions, implicit asks, tasks, status-only replies, multilingual examples, quoted commands, failures and ambiguous cases. Evaluate the production parser and fallback separately. Measure precision/recall per type and language, duplicate Actions, incomplete coverage, latency and budget consumption. Include both per-item and complete-run outcomes. Keep some examples out of prompt tuning.
- Gate on all deterministic critical cases passing, zero unauthorized execution, zero leaked secrets in fixture outputs, zero lost known obligations, zero silent incomplete captures and zero unapproved provider calls. For classifier quality publish the corpus size, baseline and misses. Require every critical labeled decision to surface correctly or remain explicitly unresolved. Count unresolved cases separately so routing everything to review cannot masquerade as success. Do not claim model quality from a stub. If a real-provider benchmark is unavailable, state that limitation and keep the affected path gated.
- Run the repository's overlay verification, type checks, lint, unit/integration suites, evals, build, native tests, smoke, E2E and demo checks after offline isolation is proven. Typical commands are `npm run overlay:check`, `npm run tc`, `npm run lint`, `npm test`, `npm run evals`, `npm run build`, `npm run test:native`, `npm run smoke`, `npm run test:e2e` and `npm run test:demo`. Verify patch application from a clean generated tree in an isolated build location. Avoid resetting a shared live tree.
- Record the tested commit or exact diff, database versions, adapters, test IDs, simulated versus real boundaries, crash results, screenshots for both layouts, known limitations and any skipped gates. Update `docs/specs.md` and `docs/implementation-report.md` to reflect actual verified behavior. Do not report a release or publish anything as part of this handoff.

## 13. Implementation order and definition of done

1. **Contain test risk first.** Prove A23 before exercising automated provider paths. Freeze representative legacy fixtures and reproduce the failures. Agree on shared DTOs, identity, scope revisions and operation receipts.
2. **Build the recovery foundation.** Add migration, canonical capture, ownership, replayable job and effect scheduling, atomic decision acceptance and idempotent reconciliation. Run the crash matrix before enabling new automatic behavior.
3. **Complete reporting and triage.** Wire native schemas and fallback, strict validation, analysis coverage, item identity, proof and deduplication. Initially compare candidate classifications without creating extra Actions or duplicating existing effects. Keep analysis within approved runtime and cost limits.
4. **Finish coordination.** Enforce role and provider capabilities, queue fairness, targeted recovery, context limits, route acknowledgments, review and verification recovery. Test through real local and remote protocol shapes.
5. **Integrate the UI.** Bind Workers, Activity, Reports, Actions, Details and side chat to the authoritative states. Validate both layouts and the sidebar contract against the latest integrated changes.
6. **Enable progressively.** Keep independent controls for new report submission, optional analysis and automatic routing. Disabling an optional feature must preserve capture, native requests, pending decisions and recoverability. Drain or visibly pause existing work before rollback. Never drop newly recorded obligations on downgrade.

**Done means** a person can create the example Goal, leave the worker conversations unopened, receive only necessary decisions, answer each once, survive a restart and reconnect, and see verified progress or an exact remaining blocker. Each transition can be traced to a durable record. A stale role, unsupported provider or broken test fixture cannot silently expand authority. Passing a suite without demonstrating that product journey is insufficient.
