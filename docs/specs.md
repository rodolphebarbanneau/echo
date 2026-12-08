# Echo: technical specification and development plan

> **Status:** Draft v4 (2026-12-07). Supersedes Draft v3.
> **UX reference:** [`mockup/`](../mockup/README.md) ([dashboard](../mockup/docs/dashboard.md), [threads and goals](../mockup/docs/threads-and-goals.md), [orbit view](../mockup/docs/orbit-view.md))
> **Upstream:** [`pingdotgg/t3code`](https://github.com/pingdotgg/t3code), MIT for source code only (see [11.6](#116-branding-and-licence)). Every upstream claim in this document was checked against `main` at commit `46f5496` (2026-12-07).

---

## 0. How to read this document

- **MUST**, **MUST NOT**, **SHOULD** and **MAY** are normative.
- **Verified** means the fact was read in the upstream source or docs at the commit above. [Appendix A](#appendix-a-verified-upstream-facts) lists each one with its file.
- **Gate Gn** marks an assumption that is plausible but not yet proven by running code. Every gate has a fallback and is closed in milestone M0 ([12.1](#121-m0-gates)). Nothing after M0 may depend on an open gate.
- The mockup is the UX reference. Where this document and the mockup disagree on behaviour, this document wins and the difference is listed in [14.2](#142-deliberate-differences-from-the-mockup).

---

## 1. Vision and problem

People who run 10 to 25 parallel **T3 Code** threads across several repositories and machines spend most of their time as the glue between those threads:

- Reading a 60-line reply to find out whether the work is done or whether three questions are buried in it.
- Carrying results from one thread to the next: waiting for a pull request to merge before starting the next step, restarting a failed helper, running review rounds.
- Checking whether a **goal** was reached, which a thread saying "done" does not prove.

T3 Code already owns the execution layer: providers, worktrees, terminals, diffs, pull requests, issues, remote access, secrets and scheduled tasks. Echo does not rebuild any of it.

**Echo is the layer above the threads.** It watches every thread on every machine, does the plumbing its rules allow, and brings the person only their **Actions**: what they have to decide, supply, review or fix.

---

## 2. Requirements and scope

### 2.1 Requirements

| # | Requirement |
|---|---|
| R1 | Echo MUST surface everything that waits on the person, across all machines, in one ranked list of **Actions**, each answerable without opening the thread. |
| R2 | Echo MUST turn a finished thread's prose into either a structured Action or an automatic next step, and MUST show the raw source beside any summary. |
| R3 | Progress MUST be counted in **met checks** of a goal, never in finished threads. A check is met only by a re-readable fact or by the person's own word. |
| R4 | Echo MUST act by itself only inside the project's **policy**. Anything that leaves the machine beyond a work branch and its pull request MUST wait for the person. The one exception is merging into branches the person listed, which the policy can switch on per project. No learned rule can unlock anything. |
| R5 | Echo MUST reuse T3 Code's UI, state and server features. It MUST NOT re-implement thread, diff, terminal, preview, settings or voice UI. |
| R6 | One T3 Code server is the **Master** and runs orchestration only. All other servers are **workers** and stay stock T3 Code with no Echo code on them. |
| R7 | Echo MUST NOT depend on T3 Connect and MUST NOT expose it. Clients reach the Master and each worker directly, over Tailscale or a LAN. |
| R8 | A device MUST need one sign-in (to the Master) to work with the whole fleet. |
| R9 | Home and every project MUST open on a persistent **board** of widgets. Custom widgets MUST look native, MUST be portable (import and export) and MUST NOT be able to act outside their approved capabilities. |
| R10 | Keeping up with upstream T3 Code MUST stay a bounded, mechanical task with automated drift detection. |
| R11 | The design MUST leave room for Echo's own mobile and tablet apps and for a hosted offer: headless client logic, a versioned API, and one isolated Master per customer. |
| R12 | Every automatic step MUST be recorded with what was done, why, under which policy, and how to undo it. |

### 2.2 Scope

**In v1**

- Web client: T3 Code's web UI with the Echo overlay, served by the Master and opened in a desktop or phone browser.
- Echo engine inside the Master's T3 server: fleet mirror, Actions, goals and checks, policy gate, orchestrator threads, boards and widgets.
- Fleet page: add workers, enrol devices, see session health.
- Action inbox with the four kinds (`approval`, `input`, `review`, `failed`), steps, raw evidence, "ask first", snooze, keyboard triage, and "Handled for you".
- Goals, checks and proof, with verifiers for merged pull requests, green CI, existing files and approved commands.
- Project rules as drawn in the mockup: small things handled alone, review rounds, landing, where it runs, learned rules.
- Boards with built-in widgets, and custom widgets written with `@echo/widget-sdk`.

**Excluded from v1**

- **Speak-aloud**: widget speaker buttons, spoken briefings, the wake word. T3 Code's own voice input and read-aloud stay as upstream ships them.
- **Non-code work**: banking, travel, household and the other consumer demos of the mockup.
- **T3 Connect** in any form inside Echo.
- **Echo on worker machines.** Workers never run Echo code.

**Deferred**

- **Orbit view.** It reads the same `@echo/client-runtime` state as the dashboard and needs no backend change.
- **Echo mobile and tablet apps**, and an Echo desktop app.
- **Moving a running thread to another account** when a provider limit is reached.
- **Connections** as a per-project rule ("reads freely, asks before it writes"). In v1 MCP servers are configured in T3 Code on each worker.
- **Other people as deciders** of a check, proof that expires, and weighted checks (the mockup's own open points).

### 2.3 Design principles

| # | Principle |
|---|---|
| P1 | **Reuse before build.** If T3 Code has it, Echo composes it. New UI is built only from T3 Code's primitives and follows [`docs/internals/10_web-ui.md`](https://github.com/pingdotgg/t3code/blob/main/docs/internals/10_web-ui.md). |
| P2 | **State lives in Echo, not in a conversation.** Orchestrator threads are stateless by design: everything they need arrives in the wake packet or through a tool. A thread can be replaced at any time without loss. |
| P3 | **Deterministic first.** Whatever can be done without a model is done without one: mirroring, creating Actions from T3 requests, verifying checks, review-loop bookkeeping, budgets. Models are used for judgement only. |
| P4 | **The model proposes, the gate decides.** An orchestrator thread has no way to reach a worker except Echo's tools, and every side effect passes one policy gate that no prompt can change. |
| P5 | **What you approve is what runs.** An approval is bound to the exact payload shown. Echo executes that payload itself, with no model in between. |
| P6 | **Facts are fetched, not reported.** Models give references; the engine reads the diff, the command, the pull request and the CI result from T3 Code. |
| P7 | **Default to asking.** Anything the gate cannot classify is asked. Anything a verifier cannot read is unmet. |
| P8 | **One dependency surface.** Echo talks to T3 Code through `@t3tools/contracts` and `@t3tools/client-runtime`, plus two small adapter modules. Nothing else imports upstream internals. |
| P9 | **Negotiate, do not assume.** Clients read the Echo API version and capabilities and hide what the server does not offer, as T3 Code's own clients do. |
| P10 | **Measure twice, cut once, and build no machinery ahead of need** (T3 Code's own stated taste, which applies to code living in its tree). |

---

## 3. Architecture

### 3.1 Deployment topology

```mermaid
flowchart TB
  subgraph Clients["Clients: a browser in v1, Echo apps later"]
    UI["Echo client: T3 Code web UI with the Echo overlay"]
  end

  subgraph Master["Master instance: a dedicated T3 Code server, Echo build"]
    T3M["T3 server core: sign-in, sessions, RPC, threads"]
    API["Echo API: /api/echo/rpc"]
    MCP["Echo MCP: /api/echo/mcp, loopback only"]
    ENG["Echo engine: @echo/server"]
    DB[("echo.sqlite and widgets repository")]
    ORCH["Orchestrator threads: Home and one per project"]
    API --> ENG
    MCP --> ENG
    ENG --- DB
    ORCH -- "echo_* tools only" --> MCP
    T3M --- ORCH
    ENG -- "loopback session" --> T3M
  end

  subgraph Workers["Workers: stock T3 Code servers, no Echo code"]
    W1["Worker A"]
    W2["Worker B"]
  end

  UI -- "session on the Master: UI, Echo API, orchestrator chat" --> T3M
  UI --> API
  UI -- "one session per worker: threads, diffs, terminals" --> W1
  UI --> W2
  ENG -- "one scoped session per worker: mirror and commands" --> W1
  ENG --> W2
```

Rules of the topology:

1. **The Master is dedicated.** It holds no work projects and runs no work threads. Its only threads are orchestrator threads, in workspaces Echo creates under the Echo home. It MUST have its own T3 home (`t3 serve --base-dir`), port and background service.
2. **The Master is not linked to workers through T3 Code's linked environments.** `linkedEnvironmentsEnabled` MUST be `false` on the Master. T3 Code's native tools on the Master then cannot reach the fleet, which leaves Echo's tools as the only path ([6.3](#63-controls)).
3. **Workers are stock.** Any T3 Code server the person already runs can be a worker. Echo is added to it by pairing, never by installing.
4. **Master and worker on one machine MUST be separated.** They MUST run as different OS users or in different containers. T3 Code runs agents with its OS user's privileges, so a worker agent in Full access under the same user could read the Master's data, including its sessions to every worker.
5. **Connections are direct.** The client connects to the Master and to each worker, as T3 Code's client already does for several environments. Nothing is proxied through the Master except Echo's own API.
6. **One scheme across the fleet.** A page loaded over HTTPS cannot call a plain-HTTP worker. The reference deployment is a tailnet with HTTPS certificates on every machine (`t3 serve --tailscale-serve`). An all-HTTP LAN also works.
7. **Single tenant.** One Master serves one person. A hosted offer runs one isolated Master per customer.

### 3.2 Components

| Component | Runs in | Responsibility |
|---|---|---|
| `@echo/contracts` | Everywhere | Schemas for the domain, the Echo RPC group, the MCP tools, the widget manifest and UI tree. No runtime logic. |
| `@echo/server` | Master server process | The engine: stores, fleet mirror, Action factory, policy gate, effect executor, wake dispatcher, verifiers, review and goal loops, widget runner, change feed. Imports no T3 server internals. |
| Server host adapter (`overlay/server`) | Master server process | The only code that touches T3 server internals: mounts Echo's routes, authenticates requests with T3 sessions, gives the engine a database client, settings access and a loopback session. |
| `@echo/client-runtime` | Browser, later mobile | Headless connection to the Echo API, the change-feed sync, and state modules. No React DOM. |
| Web overlay (`overlay/web`) | Browser | Echo's React UI, copied into `apps/web/src/echo/` at build time, plus its routes. Reaches upstream UI through one adapter module, `t3.ts`. |
| `@echo/widget-sdk` | Authoring time, sandbox | `defineWidget`, the `ui.*` and `nav.*` builders, the typed context, and the `echo-widget` checker. |
| Orchestrator threads | Master, as T3 threads | Judgement: read a settled thread, decide between a next step and an Action, plan a goal. They hold no authority of their own. |

### 3.3 How Echo uses T3 Code

Everything goes through sessions with explicit scopes, the way any T3 Code client works. "Engine" is `@echo/server`; "client" is the browser.

| Need | T3 Code surface | Scope | Status |
|---|---|---|---|
| Mirror every thread's state on an environment | `subscribeShell` and `subscribeThread` streams through `@t3tools/client-runtime` | `orchestration:read` | Verified they exist; headless use is **G4** |
| Start a thread, send a message, answer a request, interrupt | `launchThread` and `dispatchCommand`, with idempotent command ids | `orchestration:operate` | Verified they exist; the exact commands are **G5** |
| Read a run's diff and items for evidence | `getTurnDiff`, `getFullThreadDiff`, `getTurnItem`, `getThreadProjection` | `orchestration:read` | Verified they exist |
| Read a pull request and its checks | `pullRequests.detail`, `pullRequests.checks`, `pullRequests.subscribeRefreshes` | `orchestration:read` | Verified they exist; coverage is **G11** |
| Publish a branch, open and merge a pull request | `git.runStackedAction`, `pullRequests.runAction` | `source-control:write` | Verified they exist |
| Check that a file exists | `filesystem.getMetadata` | `filesystem:read` | Verified |
| Run an approved verification command | `terminal.*` | `terminal:operate` | Optional, **G14** |
| Answer a workflow question | `workflows.answer`, `workflows.subscribe` | `orchestration:operate` | Verified they exist |
| Issue and revoke device access on a worker | Pairing and session management | `access:write`, `access:read` | **G6** |
| Sign the person in and authorise Echo's API | T3 sessions on the Master (cookie, bearer or DPoP) | See [7.2](#72-authorisation) | **G2**, **G3** |
| Show a thread, a diff, a terminal | T3 Code's own routes and components, in the client | The client's own session | Verified |
| Give orchestrator threads Echo's tools | `mcpServers` in the Master's settings, with per-project overrides | n/a | Verified |
| Answer a secret request | `secrets.answerRequest`, from the client straight to the worker | Client session | Verified it exists |

The engine's session on a worker therefore holds `orchestration:read`, `orchestration:operate`, `source-control:write`, `filesystem:read`, `access:read` and `access:write`, and `terminal:operate` only when command verifiers or widget commands are enabled. T3 Code's own security model states that `orchestration:operate` is equivalent to a shell as the worker's OS user, so the Master is as sensitive as the most sensitive worker ([6](#6-security-model)).

### 3.4 Flow: a run settles

```mermaid
sequenceDiagram
  autonumber
  actor User
  participant Client as Echo client
  participant Engine as Echo engine (Master)
  participant Orch as Orchestrator thread (Master)
  participant Worker as Worker T3 server

  Worker-->>Engine: shell delta: a run settled
  Engine->>Engine: FleetMirror derives the event and stores it once
  Engine->>Worker: CheckVerifier re-reads the facts of linked checks
  Engine->>Orch: wake packet: events, goal and check state, policy, budgets
  Orch->>Engine: echo_read_thread: a bounded digest, passed as data

  alt Nothing is needed
    Orch->>Engine: echo_note
  else A step the policy allows
    Orch->>Engine: echo_send_message, echo_launch_thread or echo_answer_input
    Engine->>Engine: ActionGate allows it and records the effect
    Engine->>Worker: command with an idempotent id
    Engine-->>Client: change feed, with a handled Action when a question was answered
  else The person is needed
    Orch->>Engine: echo_create_action: ask, options or steps, evidence references
    Engine->>Worker: EvidenceResolver reads the raw content
    Engine-->>Client: change feed: an open Action
    User->>Client: answers with a key, the steps, or their own words
    Client->>Engine: actions.resolve
    Engine->>Engine: ActionGate checks again and binds the approval to the payload
    Engine->>Worker: executes exactly that payload
    Engine->>Orch: wake with the outcome, only if more reasoning is needed
  end
```

### 3.5 Flow: a thread asks through T3 Code

When a thread raises a T3 Code request (an approval or a question), no model is involved:

1. `FleetMirror` sees the pending request and `ActionFactory` creates an Action at once, with the request's own text, options and command.
2. The orchestrator MAY enrich it later with a summary, a recommendation or steps (`echo_update_action`).
3. If the person answers in Echo, the engine answers the T3 request. If they answer in T3 Code itself, on any device, the mirror sees the request resolve and the Action closes with `resolvedBy = external`.

---

## 4. Domain model

### 4.1 Vocabulary

Echo code lives beside T3 Code's, so names that collide are always qualified.

| Term | Code name | Meaning | Not to be confused with |
|---|---|---|---|
| Action | `Action`, `ActionId` | One thing that waits on the person, or that Echo handled for them. The only name for this concept. | T3 Code's Git actions and menu actions |
| Handled for you | `Action` with `resolvedBy = "echo"` | An Action Echo resolved under the policy. Not a separate entity. | |
| Project | `EchoProject`, `EchoProjectId` | A body of work with one orchestrator. It groups T3 projects across repositories and machines. | T3 Code's `Project`, which is local to one environment |
| Member | `ProjectMember` | One T3 project (`ScopedProjectRef`) that belongs to an Echo project. | |
| Goal | `Goal` | A sentence and its checks. | |
| Check | `GoalCheck`, `GoalCheckId` | One thing that must be true for a goal. | Pull request checks (CI) |
| Link | `ThreadLink` | Joins one thread (`ScopedThreadRef`) to one check. | T3 Code's linked environments |
| Policy | `ProjectPolicy` | The switches that say how far Echo goes alone in a project. Enforced by the gate. | T3 Code's managed policy |
| Learned rule | `LearnedRule` | A sentence saved from "Do this yourself next time". Guidance for judgement inside what the policy already allows. | |
| Orchestrator thread | `OrchestratorThread` | A T3 thread on the Master that reasons for a project or for Home. | T3 Code's `Orchestrator` service, which serialises commands |
| Effect | `Effect` row, `EffectId` | One side effect the engine executes on a worker. | Effect, the library |
| Master, worker | `EnvironmentRole` | The role of a T3 environment in the fleet. | |
| Board, widget | `Board`, `Widget` | A page of widgets; one tile on it. | |

T3 Code's identifiers are used as they are: `EnvironmentId`, `ProjectId`, `ThreadId`, `RunId`, `TurnItemId`, `ScopedThreadRef`, `ScopedProjectRef`, `RuntimeMode`, `ProviderRequestKind`.

### 4.2 Data model

All of it lives in `echo.sqlite` under the Echo home. Dates are ISO 8601 UTC strings. JSON columns are validated by `@echo/contracts` schemas on write and on read.

```mermaid
erDiagram
  ECHO_PROJECT ||--o{ PROJECT_MEMBER : groups
  ECHO_PROJECT ||--|| PROJECT_POLICY : has
  ECHO_PROJECT ||--o{ LEARNED_RULE : keeps
  ECHO_PROJECT ||--o{ GOAL : contains
  ECHO_PROJECT ||--o{ ACTION : surfaces
  ECHO_PROJECT ||--o{ WAKE : receives
  GOAL ||--o{ GOAL_CHECK : requires
  GOAL_CHECK ||--o{ THREAD_LINK : linked_by
  GOAL_CHECK ||--o{ ACTION : concerns
  ACTION ||--o{ EFFECT : executes
  WAKE ||--o{ EFFECT : requests

  ECHO_PROJECT {
    string id PK
    string name
    string color
    string status "active, archived"
    string orchestratorThreadId "current thread on the Master"
    string createdAt
  }
  PROJECT_MEMBER {
    string echoProjectId FK
    string environmentId "T3 EnvironmentId"
    string t3ProjectId "T3 ProjectId"
    string addedAt
  }
  PROJECT_POLICY {
    string echoProjectId PK
    boolean handleSmallThings "default true"
    boolean reviewEnabled "default true"
    int reviewMaxRounds "default 3"
    string landingMode "ask, merge"
    string landingBranchesJson "branches merge may target"
    string protectedBranchesJson
    string threadRuntimeMode "default auto"
    string machinesJson "ordered EnvironmentIds"
    string orchestratorProfileJson "provider and model"
    string budgetsJson
    string updatedAt
  }
  LEARNED_RULE {
    string id PK
    string echoProjectId FK
    string text
    boolean enabled
    string sourceActionId FK
    string createdAt
  }
  GOAL {
    string id PK
    string echoProjectId FK
    string title
    string dueAt
    string closeMode "all_checks, manual, standing"
    string status "active, achieved, paused"
    boolean loopEnabled
    string loopSchedule "optional cron"
    string createdAt
    string achievedAt
  }
  GOAL_CHECK {
    string id PK
    string goalId FK
    string text
    int position
    string status "proposed, active, removed"
    string decider "echo, human"
    string verifierKind "none, pr_merged, ci_green, file_exists, command"
    string verifierConfigJson
    string verifierApprovalDigest "command only"
    string expectedProof "what it waits for"
    boolean met
    boolean heldOpen "the person said not met after all"
    string proofKind "verifier, attestation"
    string proofText
    string proofBy
    string proofAt
    string lastVerifiedAt
  }
  THREAD_LINK {
    string id PK
    string checkId FK
    string environmentId
    string threadId
    string role "works_for, proof"
    string status "linked, suggested, dismissed"
    string createdBy "user, echo"
    string createdAt
  }
  ACTION {
    string id PK
    string echoProjectId FK "null for threads with no project"
    string checkId FK "optional"
    string environmentId "optional"
    string threadId "optional"
    string source "t3_request, t3_workflow, orchestrator, engine"
    string sourceRef "request or question id"
    string dedupeKey UK
    string kind "approval, input, review, failed"
    int rank
    string ask
    string summary
    string optionsJson
    string stepsJson
    string recommendationJson
    string evidenceJson "resolved snapshots with provenance"
    string effectJson "what runs on approval"
    string status "open, snoozed, resolved, dismissed, expired"
    string snoozedUntil
    string resolvedBy "user, echo, external"
    string resolutionJson "choice, answers, note, rationale, rule"
    string undoJson
    string createdAt
    string resolvedAt
  }
  EFFECT {
    string id PK
    string actionId FK "optional"
    string wakeId FK "optional"
    string effectClass "steer, publish, land"
    string kind "launch_thread, send_message, answer_request, publish_branch, open_pr, merge_pr"
    string payloadJson
    string payloadDigest
    string gateVerdict "allow, ask, refuse"
    string gateReason
    string status "planned, executing, done, failed"
    string t3CommandId "idempotency key"
    int attempts
    string createdAt
    string finishedAt
  }
  WAKE {
    string id PK
    string echoProjectId FK "null for Home"
    string reason
    string eventsJson
    string status "queued, delivered, settled, failed, skipped"
    string orchestratorThreadId
    string runId
    int toolCalls
    string createdAt
    string settledAt
  }
```

```mermaid
erDiagram
  ENVIRONMENT ||--o{ DEVICE_GRANT : grants
  DEVICE ||--o{ DEVICE_GRANT : holds
  ENVIRONMENT ||--o{ MANAGED_THREAD : hosts
  ENVIRONMENT ||--o{ FLEET_EVENT : emits
  BOARD ||--o{ BOARD_WIDGET : places
  WIDGET ||--o{ BOARD_WIDGET : shown_as
  WIDGET ||--o{ WIDGET_APPROVAL : approved_by
  WIDGET ||--o{ WIDGET_SNAPSHOT : produces

  ENVIRONMENT {
    string environmentId PK "T3 EnvironmentId"
    string name
    string role "master, worker"
    string sessionSecretRef "a reference, never the token"
    string scopesJson
    string status "connected, retrying, auth_failed, removed"
    string t3Version
    string capabilitiesJson
    string lastSeenAt
  }
  DEVICE {
    string id PK
    string label
    string masterSessionId
    string enrolledAt
    string lastSeenAt
    string revokedAt
  }
  DEVICE_GRANT {
    string deviceId FK
    string environmentId FK
    string workerSessionId
    string scopesJson
    string issuedAt
    string revokedAt
  }
  MANAGED_THREAD {
    string environmentId FK
    string threadId
    string echoProjectId
    boolean launchedByEcho
    boolean managed "Echo may send messages into it"
    string purpose "work, review, helper"
    int autoFollowUps
    int reviewRound
  }
  FLEET_EVENT {
    string id PK
    string environmentId FK
    string threadId
    string runId
    string type "run_settled, needs_input, input_resolved, pr_changed, workflow_needs_input"
    string payloadJson
    string dedupeKey UK
    string observedAt
    string processedAt
  }
  BOARD {
    string id PK
    string echoProjectId "null for Home"
    string slug
    string title
    int position
  }
  BOARD_WIDGET {
    string id PK
    string boardId FK
    string widgetId FK
    string size "s, l, xl"
    int position
    boolean hidden
    string configJson
  }
  WIDGET {
    string id PK
    string kind "builtin, custom"
    string slug UK
    string origin "local, imported"
    string status "ok, needs_approval, invalid, disabled"
    string manifestDigest
    string codeDigest
    string gitCommitSha
    string updatedAt
  }
  WIDGET_APPROVAL {
    string widgetId FK
    string capabilitiesDigest
    string codeDigest "bound for http, mcp and exec"
    string approvedBySessionId
    string approvedAt
    string revokedAt
  }
  WIDGET_SNAPSHOT {
    string widgetId FK
    string size
    string configDigest
    string treeJson
    string dataJson
    string error
    string refreshedAt
    int durationMs
  }
```

One more table, `ACTIVITY`, is the append-only audit trail: `id`, `at`, `actor` (a session, `echo`, an orchestrator, `system`), `verb`, `subjectType`, `subjectId`, `detailJson`. Every state change above writes one row in the same transaction.

A custom widget's title, icon, default size and capabilities are read from its `widget.json` in the widgets repository. The database stores only digests and status, so there is one source of truth for the manifest.

### 4.3 Lifecycles

```mermaid
stateDiagram-v2
  [*] --> open: created for the person
  [*] --> resolved: handled by Echo under the policy
  open --> snoozed: set for later
  snoozed --> open: time reached, or its thread changed
  open --> resolved: answered in Echo
  open --> resolved: answered in T3 Code (external)
  open --> dismissed: dismissed by the person
  open --> expired: its request was withdrawn or its thread is gone
  resolved --> open: undone or reopened
```

A **check** is stored as `met` or not, with its proof. What a check shows beside that (working, waiting on you, finished without proof, stopped) is derived from its linked threads and open Actions and is never stored.

| Event | Result |
|---|---|
| The verifier reads the fact as true, `decider = echo`, `heldOpen = false` | `met = true`, proof recorded as `verifier` |
| The verifier reads the fact as false, or cannot read it | `met = false`, proof cleared |
| The verifier reads the fact as true, `decider = human` | An `input` Action asks the person to confirm. The check is not marked. |
| The person marks it met | `met = true`, proof `attestation`, shown as "You said so" with the time |
| The person says "Not met after all" on a check Echo marked | `met = false`, `heldOpen = true` until the person clears it |
| A link with role `proof` is removed | `met = false` |

A **goal** with `closeMode = all_checks` becomes `achieved` when every active check is met, and goes back to `active` if one stops being met. `manual` changes only when the person says so. `standing` is never achieved. An achieved goal can be reopened and keeps its checks, links and proofs.

### 4.4 Invariants

The implementation MUST hold these at all times. Each has a test.

| # | Invariant |
|---|---|
| I1 | Only `CheckVerifier` or a user session sets `met`. No MCP tool can. |
| I2 | A check with `decider = echo` has a verifier other than `none`. |
| I3 | A check with `heldOpen` stays unmet until the person clears it. |
| I4 | Every side effect has an `EFFECT` row, with its gate verdict, committed before execution. Execution is at-least-once and carries an idempotent T3 command id. |
| I5 | An approval is bound to `payloadDigest`. A different payload needs a new Action. |
| I6 | Echo never executes an effect outside the classes `steer`, `publish` and `land`. Everything else can only become a message to a thread, after the person approves it. |
| I7 | An orchestrator's tools are scoped to its project by its token. The Home orchestrator can read every project and act in none. |
| I8 | Echo never sends a message into a thread that is not `managed`. |
| I9 | Secret values never enter Echo's database, logs, wake packets or MCP payloads. |
| I10 | Echo never writes to a T3 Code database or T3 home. Changes to the Master's settings go through T3 Code's settings service. |
| I11 | Raw evidence is read by the engine from T3 Code. Text written by a model is stored and shown as such. |
| I12 | Unlinking, dismissing and archiving never delete work in T3 Code. |
| I13 | A dismissed link suggestion is never suggested again. The orchestrator never adds a check; it can propose one. |

---

## 5. Functional specification

### 5.1 Fleet, projects and enrolment

**Adding a worker.** On the worker, the person creates a pairing link with the scopes of [3.3](#33-how-echo-uses-t3-code) (`t3 pair --scope ...`) and pastes it into the Fleet page. The engine redeems it, stores the session through the host's secret store, and starts mirroring. The token is never written to `echo.sqlite`.

**Fleet mirror.** For each environment the engine keeps one `@t3tools/client-runtime` connection and follows its shell stream. `FleetMirror` compares each delta with the last state it stored and derives `FLEET_EVENT` rows.

- It is state-based: after a disconnect it resumes from its cursor, so an outage delays events and does not lose them.
- Shell snapshots are partial by design upstream. A thread missing from the shell MUST NOT be treated as deleted without asking the server.
- Each event has a `dedupeKey` (environment, thread, run, transition), so replays are harmless.
- An environment that cannot be reached shows as such on the Fleet page and its threads keep their last known state, marked stale.

**Device enrolment.** A device signs in to the Master with a T3 pairing link. It then calls `fleet.enrol`:

1. For each worker, the engine asks that worker for a one-time pairing credential. Its scopes are the intersection of the device's scopes on the Master and the engine's scopes on the worker. Narrowing only, never widening.
2. The credentials travel to the device over its authenticated session. The device redeems each one directly with the worker, so the resulting session token never passes through the Master.
3. The engine records each `DEVICE_GRANT`. Removing a device revokes its session on every worker and on the Master.

Until **G6** is closed, the fallback is pairing each device with each worker in T3 Code's own settings.

**Projects.** An Echo project groups any number of T3 projects on any environments. When a T3 project appears whose repository matches a member of an Echo project, Echo suggests adding it and never adds it silently. Threads of T3 projects that belong to no Echo project are **threads with no project**: they get the deterministic Actions of [3.5](#35-flow-a-thread-asks-through-t3-code) and no orchestration.

**Managed threads.** A thread Echo launched is `managed`. A thread the person started is not: Echo reads it, raises its Actions and links it to checks, and never sends a message into it. The person can hand it over ("Let Echo drive this thread") and take it back.

### 5.2 Goals, checks and proof

Implements [threads and goals](../mockup/docs/threads-and-goals.md). The rules of [4.3](#43-lifecycles) and [4.4](#44-invariants) apply; this section adds what they do not say.

**Links.** A thread launched for a check declares it at launch (`role = works_for`, `createdBy = echo`). For other threads the orchestrator can only suggest (`status = suggested`), and the person links or dismisses. Links cross projects: a thread in one project can work for a check of another project's goal, and still belongs to its own project and orchestrator.

**Verifiers.** A verifier reads one fact from T3 Code and returns true, false or unreadable. Unreadable counts as false.

| Kind | Reads | Configuration |
|---|---|---|
| `pr_merged` | The pull request's state | The pull request, and an environment that has the repository |
| `ci_green` | The checks of a pull request or branch | The same |
| `file_exists` | File metadata on one environment | Environment, T3 project, relative path |
| `command` | The exit code of a command on one environment | Environment, T3 project, exact command line, timeout |

A `command` verifier runs only the exact command line a person approved. The approval is stored as a digest of the text and falls when the text changes, the pattern T3 Code uses for worktree layout commands. The orchestrator can propose a command and can never approve one. `command` ships only if **G14** is closed.

**When facts are read again.** Facts change without any thread event, for example a reverted merge. `CheckVerifier` therefore runs:

- when a linked thread settles, and when T3 Code reports a change on a watched pull request;
- on a timer, every 5 minutes by default, for every active check with a verifier in an active or standing goal;
- on demand from the goal's page.

These are cheap reads with no model call. They are the reason a check can go back to unmet by itself.

**Goal loop.** A goal with `loopEnabled` wakes its project's orchestrator when one of its checks changes, when a linked thread settles, and on `loopSchedule` if set. The wake asks for a plan for every unmet check that no thread works for. Starting a thread is a `steer` effect and passes the gate like any other.

**Proposals.** The orchestrator proposes goals and checks (`echo_propose_goal`, `echo_propose_check`). They appear with Accept and Dismiss and count for nothing until accepted.

### 5.3 Orchestration engine

**Orchestrator threads.** Each Echo project has one orchestrator thread, and Home has one. Each lives in its own T3 project on the Master, rooted at `<echo-home>/orchestrators/<id>/`, which holds its standing brief (the instruction file its provider reads) and its provider permission file.

- **Profile.** The policy names the provider and model. v1 supports the providers that pass **G7**, starting with Claude and Codex. The profile allows Echo's MCP tools and denies the shell, file writes, network tools and file reads outside the workspace, using the provider's own permission configuration and the lowest T3 runtime mode that does not prompt for allowed tools.
- **No authority.** Any approval request an orchestrator thread raises is declined automatically and logged.
- **Stateless (P2).** The engine replaces an orchestrator thread when its context passes 60% or after 24 hours, and starts the next one with a handover built from Echo's state.
- **Home.** In v1 the Home orchestrator answers questions across projects and passes requests to a project's orchestrator (`echo_route`). It is woken only by the person.

**Wakes.** `WakeDispatcher` turns events into wakes for a project's orchestrator.

- Events are coalesced for 5 seconds, and for at most 30 seconds under a steady stream.
- One run at a time per orchestrator. Events that arrive during a run wait in the queue and are delivered together when the run settles. Echo never steers a running orchestrator.
- The **wake packet** is compact structured data: the events, the goals and checks they touch, the policy, enabled learned rules, open Actions, budgets left. Thread text is not included; the orchestrator asks for it with `echo_read_thread`, which returns a bounded digest marked as data from a worker.

**Tools.** `EchoMcpServer` serves these to orchestrator threads. Every call carries an idempotency key, so a repeated call returns the first result.

| Tool | Purpose |
|---|---|
| `echo_get_context` | Goals, checks with their derived state, policy, learned rules, open and recently handled Actions, managed threads, budgets. |
| `echo_read_thread` | A bounded digest of a thread: its last reply, pending request, changed files, pull requests. Read by the engine. |
| `echo_create_action`, `echo_update_action` | Create an Action, or enrich one the engine created: ask, summary, options or steps, recommendation, evidence references, a suggested learned rule. |
| `echo_note` | A progress note on a check or thread. Changes no state. |
| `echo_propose_goal`, `echo_propose_check`, `echo_suggest_link` | Proposals the person accepts or dismisses. |
| `echo_launch_thread` | Start a work, review or helper thread, with the check it works for. Class `steer`. |
| `echo_send_message` | A follow-up or retry in a managed thread. Class `steer`. |
| `echo_answer_input` | Answer a thread's question with a reason and an undo plan. Class `steer`; produces a handled Action. |
| `echo_publish_branch`, `echo_open_pr` | Class `publish`. |
| `echo_merge_pr` | Class `land`. |
| `echo_upsert_widget`, `echo_check_widget` | Write a custom widget's files and validate them ([5.6](#56-boards-and-widgets)). |
| `echo_route` | Home only: pass a request to a project's orchestrator. |

An effect tool returns `executed`, `needs_approval` with the Action it created, or `refused` with the reason. There is no tool to mark a check met, change the policy, approve anything, or run a command.

**Review loop.** With `reviewEnabled`, the engine runs the mockup's rule as a state machine, not as a prompt:

1. A managed work thread settles with changes. The engine launches a review thread on the same environment.
2. Findings go back to the work thread as a follow-up. That is one round.
3. When a review comes back clean, or after `reviewMaxRounds`, the engine creates a `review` Action with the diff, the review's result and the count of rounds.

**Budgets and circuit breakers.** All are enforced by the engine and are per project.

| Limit | Default | When reached |
|---|---|---|
| Orchestrator runs per hour | 12 | Further wakes wait for the next hour |
| Orchestrator runs per day | 150 | Automation pauses for the project and a `failed` Action says so |
| Automatic follow-ups in one managed thread with no progress (no new commit, no check change) | 3 | A `failed` Action; the thread is left alone |
| Review rounds | 3 | A `review` Action with what is still open |
| Tool calls in one orchestrator run | 40 | The run is interrupted and logged |

A token budget per day is enforced as well where T3 Code reports usage per run.

**Workflow questions.** Where a worker has T3 Code's Workflows enabled, an open workflow question becomes an Action (`source = t3_workflow`) and is answered through T3 Code. Echo's engine does not depend on Workflows.

### 5.4 Policy and the gate

The policy is the mockup's rules page ("How far the orchestrator goes by itself"), stored as `PROJECT_POLICY`.

| Setting | Values | Meaning |
|---|---|---|
| Decide small things itself | on (default), off | Echo may take `steer` steps without asking. Each answered question is listed under "Handled for you" with an undo. |
| Always ask before anything leaves this computer | always on | Not stored. It is how the gate is built. A thread's own work branch and pull request are not counted as leaving (D7), and "Merge by itself" below is the only switch that lets anything else out. |
| A second agent reviews every result | on (default), off; up to 3 rounds | The review loop of [5.3](#53-orchestration-engine). |
| Landing | Prepare, then ask (default); Merge by itself | "Merge by itself" applies only to the listed branches, once review is clean and CI is green. |
| Permission mode of threads Echo starts | Auto (default), Supervised, Auto-accept edits, Full access | The T3 runtime mode given at launch. Providers without Auto fall back to Supervised. |
| Where it runs | An ordered list of machines | The environment a new thread goes to. |
| Learned from you | A list of sentences, each with a switch | Passed to the orchestrator as guidance. |

**The gate.** `ActionGate` is a pure function from an effect, the policy and the current facts to `allow`, `ask` or `refuse`. It reads no model output other than the effect's typed fields.

| Class | Effects | Verdict |
|---|---|---|
| `steer` | Launch a thread, send a follow-up or retry to a managed thread, answer a thread's question | `allow` if "decide small things" is on and budgets remain; otherwise `ask` |
| `publish` | Push a thread's own work branch, open or update its pull request | `allow`, unless the branch is protected or the push is forced; then `ask` |
| `land` | Merge a pull request | `ask`. `allow` only if landing is "merge by itself", the target is a listed branch, the review is clean and CI is green, all read by the engine at that moment |
| Anything else | A deploy, a command on a server, a message to someone, a push to a protected branch, deleting a remote branch | Not an effect Echo can execute (I6). It becomes an `approval` Action; approving it sends the approved instruction to a thread |
| Permission prompts | A worker thread asks T3 Code for approval | Always an `approval` Action for the person. The one exception is a prompt the engine can match exactly as a `publish` effect; anything it cannot parse is asked |
| Administration | Changing the policy or rules, enrolling devices, approving a command or a widget | A user session only. No tool exists for it |

**What learned rules can do.** A learned rule is text for the orchestrator's judgement about `steer` steps. The gate never reads it, so no rule can unlock `land` or anything that leaves the machine. Only the policy's own switches change what the gate allows.

**The limit of this boundary.** T3 Code is not a sandbox, and an agent in Full access can push or deploy by itself. Echo controls what Echo does and the mode of the threads it starts. A project set to Full access, or a thread the person started in Full access, is outside the gate; the rules page says so beside that setting, and such threads carry a marker in the sidebar.

### 5.5 Actions

**Kinds.** `approval` (say yes or no to something prepared), `input` (supply a value or a choice), `review` (look at a result), `failed` (something stopped and needs the person).

**Rank.** Actions are ordered by `rank`: blocked work first, then by the goal's due date, then by age. Snoozed Actions leave the list until their time or until their thread changes.

**Answering.** An Action offers up to three options, each with what it will do, plus "answer in my own words". The first option is the recommended one when there is a recommendation. Each answer shows a toast with Undo.

**Steps.** When a thread asks for several things, the Action carries `steps`, shown one at a time with T3 Code's wizard primitive. Step kinds are `value`, `choice`, `text`, `confirm` and `secret`. The answers are assembled into one reply.

**Secrets.** Echo never carries a secret (I9). A `secret` step is always fulfilled by T3 Code's own secret request on the environment that needs the value, answered from the client straight to that worker. If the thread asked for the secret in prose, the step first tells the thread to request it with T3 Code's secret card.

**Evidence.** The orchestrator supplies references; `EvidenceResolver` reads the content and stores a bounded snapshot (256 KB per Action) with its source and the time it was read.

| Block | Content | Rendered with |
|---|---|---|
| `change` | Diff hunks of a run or a pull request, with a link to the full diff in the thread | `@pierre/diffs`, as T3 Code does |
| `command` | A command and its output | T3 Code's `CommandBlock` |
| `checks` | CI results, each with its link | T3 Code's table and badge primitives |
| `excerpt` | The thread's own words | T3 Code's `ChatMarkdown` |
| `compare`, `plan`, `note` | Written by the orchestrator | Tables and alerts, under the heading "Echo's reading" |

An `approval` Action MUST show the raw `change` or `command` it approves. A summary alone is not enough to approve.

**Ask first.** "Before you answer" uses T3 Code's own side chats: Echo forks a side chat from the Action's thread and shows it beside the Action. The worker thread's history is untouched, and the person can attach the side chat's note to their answer. An Action with no thread asks the project's orchestrator instead.

**Do this yourself next time.** A checkbox on the answer saves the orchestrator's suggested sentence as an enabled `LearnedRule`, visible and switchable on the rules page.

**Undo.** A handled Action can be reopened. Reopening puts it back in the list as `open`, shows what Echo had answered, and, if there is an undo plan, sends it to the thread through the gate. Undo is a request to the thread, not a guarantee.

**Keys.** They follow the mockup and are active only on Echo's pages, when no field, dialog or palette has focus.

| Key | Does |
|---|---|
| `J`, `K` | Next and previous Action |
| `1`, `2`, `3` | Answer with that option |
| `Enter` | Take the first option |
| `R` | Answer in your own words |
| `A` | Ask first |
| `E` | Set it for later |
| `O` | Open the thread in T3 Code |
| `B` | Board |
| `C` | Fold or show the conversation |
| `/` | Write to the orchestrator |
| `?` | List every key |

T3 Code's keybinding commands are a closed list in its contracts, so Echo cannot register its own there. Echo handles these keys itself and they are not rebindable in v1. A test checks them against T3 Code's default bindings.

### 5.6 Boards and widgets

Home and every project open on a board. A scope can have several named boards. A widget has a size (`s`, `l`, `xl`, labelled Small, Wide and Full), a position and a hidden flag; all are edited in the board's edit mode with the drag-and-drop library T3 Code already uses.

**Built-in widgets** are React components that read state already in the client: T3 Code's client-runtime state and Echo's. They cost no model call and no server polling. The v1 set: Brief, By project, Goals, In progress, Landed, Handled for you, Pull requests, Builds, Usage and limits, Where it works, Rules.

**Custom widgets** are written with `@echo/widget-sdk`:

```ts
import { defineWidget, ui, nav } from "@echo/widget-sdk";

export default defineWidget({
  async read(ctx) {
    return { prs: await ctx.t3.pullRequests({ state: "open" }) };
  },
  render({ prs }, { size }) {
    if (prs.length === 0) return ui.empty("No open pull requests.");
    return ui.list(
      prs.slice(0, size === "s" ? 3 : 8).map((pr) => ({
        title: pr.title,
        subtitle: `${pr.repository} #${pr.number}`,
        onPress: nav.openUrl(pr.url),
      })),
    );
  },
});
```

- **Both functions run on the Master, in a sandbox.** `read` gathers data; `render` returns a **UI tree**: plain data validated by `@echo/contracts`. No widget code ever runs in the browser.
- **The client draws the tree** with `WidgetBlockRenderer`. Blocks that T3 Code has a primitive for use it: badge, table, button, empty, alert, tooltip, skeleton. Echo adds its own small set for the rest (`stat`, `kv`, `list`, `timeline`, `progress`, `chart`), built from the same design tokens under the same lint rules.
- **`nav.*` is the only interactivity.** `openThread`, `openAction`, `openGoal`, `refresh`, and `openUrl`, which accepts `https:` and `http:` only. `askOrchestrator(prompt)` puts the prompt in the composer for the person to send; it never sends by itself.

**Sandbox.** Widget code is untrusted, including code the person imported.

- It MUST run in an interpreter with no ambient authority: no file system, no network, no process access, no module loading. The reference choice is QuickJS compiled to WebAssembly, behind a `WidgetSandbox` interface (**G15**).
- The only way out is the `ctx` functions the host passes in, and only those the manifest declares and the person approved.
- Limits per run: 2 s of CPU and 10 s of wall time for `read`, 200 ms for `render`, 32 MB of memory, 256 KB of data, 128 KB and 2,000 nodes of tree. A widget over a limit shows its error state with its last good result.
- Files are TypeScript with types stripped and local helper files bundled. Packages from npm are not supported in v1.

**Capabilities.** Declared in `widget.json`:

| Capability | Gives | Approval |
|---|---|---|
| `t3.read` | Threads, pull requests, issues, usage, environments, read through the engine | None: the data only reaches the person's own screen |
| `echo.read` | Goals, checks, Actions | None |
| `http` | `GET` to listed origins. Redirects are not followed off the list, and private and loopback addresses are refused | Required |
| `mcp` | Named tools of named MCP servers. Shown as "may change things", since nothing guarantees a tool only reads | Required |
| `exec` | Exact command lines, with no shell, a timeout and an output limit. Shown as high risk | Required, by a session holding `terminal:operate` |

An approval is bound to a digest of the capability set. For `http`, `mcp` and `exec` it is also bound to a digest of the code, so a changed widget asks again. Only a user session can approve; no MCP tool can. A widget waiting for approval shows "Needs approval" and runs nothing.

**Storage.** Custom widgets live in a git repository at `<echo-home>/widgets/<slug>/` (`widget.json`, `index.ts`, helpers). `WidgetRepository` is its only writer and commits every save, which gives history, diffs and restore. Threads write widgets through `echo_upsert_widget` and validate them with `echo_check_widget`, which typechecks the files and dry-runs `render` at each size and in the empty and error states. The same checker ships as the `echo-widget check` command for people and CI.

**Refresh.** A widget refreshes on its manifest's interval (30 s at least, 5 min by default), only while a client shows a board that contains it, at most four at a time. Results are stored in `WIDGET_SNAPSHOT` and pushed through the change feed.

**Import and export.** Export writes `<slug>.echo-widget.zip` with the manifest and source files, and nothing else: no approvals, no snapshots, no secrets. Import accepts that file or an `https` Git URL (shallow, no submodules). The engine refuses absolute paths, `..`, links, more than 50 files or 1 MB, then validates the manifest and shows a review dialog listing every capability before anything is stored. An imported widget starts with no approvals.

**The widget's page** shows its preview at each size, what it last read, its code, its history with restore, its capabilities and approvals, and export.

### 5.7 Web client

**Sidebar.** `EchoSidebar` takes the place of T3 Code's sidebar and keeps its entry points: new thread, search, settings, pull requests, issues, usage.

- **Home:** Actions, then projects (each with its lead goal's meter and its threads' pulse), then threads with no project, then idle, snoozed and settled.
- **In a project:** the project switcher, its Actions, its goals, its threads.
- Thread rows reuse T3 Code's row (**G10**). Choosing one opens T3 Code's own thread page at `/$environmentId/$threadId`.
- The Master's own threads are orchestrator threads and never appear among work threads.

**Pages.** All of Echo's pages live under `/echo`, a prefix upstream does not use, so they cannot collide with T3 Code's routes. `/` redirects to `/echo`.

| Route file | Path | Page |
|---|---|---|
| `_chat.echo.index.tsx` | `/echo` | Home board |
| `_chat.echo.boards.$boardSlug.tsx` | `/echo/boards/$boardSlug` | Another Home board |
| `_chat.echo.actions.$actionId.tsx` | `/echo/actions/$actionId` | An Action (`ActionView`) |
| `_chat.echo.projects.$projectId.index.tsx` | `/echo/projects/$projectId` | Project board |
| `_chat.echo.projects.$projectId.boards.$boardSlug.tsx` | `/echo/projects/$projectId/boards/$boardSlug` | Another project board |
| `_chat.echo.projects.$projectId.goals.$goalId.tsx` | `/echo/projects/$projectId/goals/$goalId` | A goal (`GoalView`) |
| `_chat.echo.projects.$projectId.rules.tsx` | `/echo/projects/$projectId/rules` | Rules (`RulesView`) |
| `_chat.echo.widgets.$widgetId.tsx` | `/echo/widgets/$widgetId` | A widget (`WidgetView`) |
| `_chat.echo.fleet.tsx` | `/echo/fleet` | Machines and devices (`FleetView`) |

**The conversation.** `OrchestratorPanel` is a third column on Echo's pages. It shows the Home orchestrator's thread at Home and the project's inside a project, using T3 Code's `ChatView` in the embedded mode upstream built for side chats (**G8**). It folds with `C` and folds by itself on a T3 thread page, where T3 Code's own right panel has the room.

**On a thread's page.** A strip above the thread names the goals it works for and lets the person link, unlink or hand the thread to Echo. It needs one small patch; the fallback is the same menu on the thread's row in the sidebar.

**Command palette.** Echo's Actions, goals and boards are offered in T3 Code's palette if upstream's palette accepts added entries without a patch; otherwise they are reached from the sidebar's search.

**Small screens.** Echo's pages follow the mockup's breakpoints: the sidebar becomes a drawer under 900 px and every page has a phone layout under 620 px. Boards are not edited on a phone.

---

## 6. Security model

Echo adopts T3 Code's model and adds to it. T3 Code's model, in its own words: an environment is a server running as an OS user, it is not a sandbox, and a full-scope session equals a shell as that user.

### 6.1 What is protected

- The engine's sessions to every worker: the most valuable asset, since each is equivalent to a shell on that worker.
- The power to approve: Actions, commands, widget capabilities, device enrolment.
- The contents of threads and repositories read through the mirror.

### 6.2 Who is trusted with what

| Principal | Trust |
|---|---|
| The person's enrolled devices | Full, within their session's scopes |
| The Master process (T3 server, Echo engine, Echo's data) | Full. It is the trusted computing base. Compromise of the Master is compromise of the fleet. |
| Workers | Trusted as machines. What their threads say is not. |
| Orchestrator threads | Not trusted with authority. A model that can be wrong or misled. |
| Text from worker threads, pull requests, issues, web pages | Untrusted data. It may contain instructions aimed at a model. |
| Widget code, especially imported | Untrusted code. |

### 6.3 Controls

| # | Control | Kind |
|---|---|---|
| C1 | **Isolation by topology.** The Master has no work repositories and no linked environments. An orchestrator thread's provider profile denies shell, file and network tools. Its only way to a worker is `echo_*`. | Structural |
| C2 | **One gate.** Every effect passes `ActionGate` and is recorded before it runs. The gate reads typed fields and facts, never prose. | Structural |
| C3 | **Runtime modes on workers.** Threads Echo starts run in the policy's mode. Their permission prompts come to the person. | Structural, enforced by T3 Code |
| C4 | **Approval bound to payload.** The engine executes what was shown, itself. | Structural |
| C5 | **T3 sessions for the API.** Echo's API accepts only authenticated T3 sessions and checks a declared scope on every call. The MCP endpoint listens on loopback and needs a per-project token. | Structural |
| C6 | **Secrets stay out.** Secret values go from the client to the worker through T3 Code. Worker session tokens are held in the host's secret store. | Structural |
| C7 | **Sandboxed widgets with approved capabilities.** | Structural |
| C8 | **Safe rendering.** Thread text is drawn with T3 Code's Markdown renderer. Widget trees are data. No untrusted HTML is injected, and URLs are limited to `https:` and `http:`. | Structural |
| C9 | **Worker text is marked as data** in everything given to an orchestrator, with its source and a size limit, and the orchestrator is told to treat it as data. | Advisory |
| C10 | **Audit.** `ACTIVITY` records every automatic step and every approval. | Detective |

Advisory controls reduce mistakes. Safety rests on the structural ones: a misled orchestrator can propose a wrong step, but it can only take steps of class `steer`, which stay inside a thread's worktree and under that thread's runtime mode.

### 6.4 Risks that remain

- **Full access.** A thread in Full access is outside C2 and C3 ([5.4](#54-policy-and-the-gate)).
- **A wrong call on a small thing.** The orchestrator can misjudge what is cheap to undo. The damage is bounded to a worktree, listed under "Handled for you" and reversible through git.
- **The Master.** Whoever controls the Master's OS user controls the fleet. It SHOULD run on a machine or in a container with nothing else, and MUST be separate from any worker on the same machine.
- **Provider permission files.** C1 relies on each provider honouring its configuration. Each supported provider has a test that tries the denied tools (**G7**).
- **Engine scopes.** `orchestration:operate` on a worker cannot be narrowed further upstream.

---

## 7. API and contracts

### 7.1 Echo RPC

The Echo API is one Effect `RpcGroup`, `EchoRpcs`, defined in `@echo/contracts` and served by the Master under `/api/echo/rpc`. T3 Code's dev proxy and its remote routes already forward `/api`, so no proxy patch is needed and the endpoint is reachable wherever the Master is.

- **Transport.** WebSocket, with T3 Code's ticket flow (**G3**). The fallback is Effect RPC over HTTP with streamed responses.
- **Groups.** `hello`, `sync.subscribe`, `actions.*`, `goals.*`, `checks.*`, `links.*`, `projects.*`, `policy.*`, `rules.*`, `boards.*`, `widgets.*`, `fleet.*`.
- **Sync.** Every change bumps a monotonic `revision`. `sync.subscribe({ since })` sends a snapshot when the cursor is unknown or too old, then deltas. The client commits its cursor only after applying a delta, as T3 Code's clients do.
- **Mutations** carry a client-generated id and are idempotent. A reconnect never replays one by itself.

### 7.2 Authorisation

Every RPC declares the T3 scope it needs, in one table, and a missing entry is a startup error, as in T3 Code's `RpcAuthorization`. Echo adds no scopes of its own.

| Calls | Scope |
|---|---|
| `hello`, `sync.subscribe`, all reads | `orchestration:read` |
| Resolve, snooze, dismiss or reopen an Action; edit goals, checks, links, boards | `orchestration:operate` |
| Change a policy or a learned rule; approve widget capabilities `http` and `mcp` | `settings:write` |
| Approve a command verifier or a widget's `exec` | `terminal:operate` |
| Add or remove a worker; enrol or revoke a device | `access:write` |

The client hides what its session cannot do. The server stays the authority.

### 7.3 Versions and capabilities

`hello` returns the server version, an integer `apiVersion` and a list of capability names (for example `widgets.custom`, `fleet.enrol`, `verifier.command`). Within one `apiVersion` changes are additive, and schemas ignore unknown fields. A client hides any feature whose capability is absent. This is what lets a mobile app from a store work against an older or newer Master.

### 7.4 MCP

`EchoMcpServer` is served at `/api/echo/mcp` on loopback. The engine registers it in the Master's settings through T3 Code's settings service, once per orchestrator project, each with its own token, so the server knows which project is calling (I7). Tool descriptions and schemas are model-facing text and change only with their evals ([8.3](#83-testing)).

---

## 8. Conventions

Echo's code is compiled inside T3 Code's workspace and follows T3 Code's rules. Read upstream's [`AGENTS.md`](https://github.com/pingdotgg/t3code/blob/main/AGENTS.md) and the internal docs it lists; this section only adds what is specific to Echo.

### 8.1 Names and files

| Kind | Convention | Examples |
|---|---|---|
| Packages | `@echo/*`, in `packages/<name>` of this repository | `@echo/contracts`, `@echo/server` |
| React components | `PascalCase.tsx` | `ActionView.tsx`, `GoalView.tsx`, `RulesView.tsx` |
| Pure logic beside a component | `*.logic.ts` with `*.logic.test.ts` | `ActionView.logic.ts` |
| Browser tests | `*.browser.test.tsx` | |
| Effect services | `PascalCase.ts`, operations named with `Effect.fn("Service.operation")` | `ActionGate.ts`, `FleetMirror.ts` |
| Contracts and state modules | `camelCase.ts` | `action.ts`, `state/actions.ts` |
| UI stores | `camelCaseStore.ts` | `orchestratorPanelStore.ts` |
| Routes | T3 Code's flat `_chat.*.tsx` form, always under `echo` | `_chat.echo.actions.$actionId.tsx` |
| Literals | Lower case, `snake_case` when several words | `pr_merged`, `works_for` |

`@echo/client-runtime` has no root export; state is imported by subpath (`@echo/client-runtime/state/actions`), as in `@t3tools/client-runtime`.

### 8.2 Rules for code in the web tree

- UI primitives own their look: pick a variant, do not restyle (`shadcn/no-restyle`). A look only Echo needs lives in Echo's own component.
- No `useMemo` or `useCallback`; every file must compile under React Compiler.
- No animation that repaints continuously.
- All copy goes through T3 Code's i18n API so it can be extracted. v1 ships English (**G13**).
- **Upstream UI is imported only in `overlay/web/src/echo/t3.ts`.** Every other Echo file imports upstream components, stores and helpers from that module. A lint rule enforces it. When upstream changes a component, one file breaks.
- **T3 server internals are imported only in `overlay/server`.** `@echo/server` MUST NOT import from `apps/server`; a lint rule enforces it.

### 8.3 Testing

| Layer | What |
|---|---|
| Unit | Logic files, stores, schemas. Table tests for the gate: every effect class against every policy setting. One test per invariant of [4.4](#44-invariants). |
| Engine scenarios | A fake `T3Gateway` plays recorded fleet histories: settle, ask, fail, reconnect, replay. Asserts the Actions, effects and wakes. |
| Fleet integration | A Master and a stock worker started from the build, with T3 Code's free replay provider, so runs are scripted and cost nothing. |
| Browser | Echo's pages against a fake engine: triage by keyboard, steps, evidence, boards, small screens. |
| Orchestrator evals | Cases of real-shaped thread output with the expected result: the right Action, the right next step, or "nothing needed". Includes prose that hides questions, and text that tries to instruct the orchestrator. Run whenever a prompt, a tool description or a model changes. |
| Sandbox | Attempts to escape: file, network, process, memory and time. |
| Adapters | `t3.ts` and the host adapter compile against the pinned upstream. This is the drift check. |

Fixtures MUST be synthetic or scrubbed. Transcripts of real client work MUST NOT enter the repository.

---

## 9. Repository structure

```text
echo/
├── docs/
│   └── specs.md                         # this document
├── mockup/                              # the UX reference
├── upstream/
│   └── t3code/                          # submodule, pinned to an upstream release; never edited
├── overlay/
│   ├── manifest.json                    # what is copied where, patches, dependency edits
│   ├── patches/                         # the budgeted patches (section 10.2)
│   ├── lock/pnpm-lock.yaml              # lockfile of the build tree
│   ├── branding/                        # Echo's name, icons and strings that replace T3 Code's
│   ├── server/src/echo/                 # host adapter, copied to apps/server/src/echo/
│   │   ├── EchoHostLive.ts              # auth, database client, settings, secret store, loopback session
│   │   └── echoRoutes.ts                # mounts /api/echo/rpc and /api/echo/mcp
│   └── web/src/
│       ├── routes/                      # _chat.echo.*.tsx, copied to apps/web/src/routes/
│       └── echo/                        # Echo's UI, copied to apps/web/src/echo/
│           ├── t3.ts                    # the only file that imports upstream UI
│           ├── EchoProvider.tsx
│           ├── echoKeys.ts
│           ├── stores/                  # orchestratorPanelStore.ts, boardEditStore.ts
│           ├── sidebar/                 # EchoSidebar.tsx, EchoSidebar.logic.ts, ProjectSwitcher.tsx
│           ├── actions/                 # ActionView.tsx, ActionView.logic.ts, StepWizard.tsx, AskFirst.tsx, EvidenceBlocks.tsx
│           ├── goals/                   # GoalView.tsx, GoalView.logic.ts, ThreadGoalStrip.tsx
│           ├── rules/                   # RulesView.tsx
│           ├── boards/                  # BoardView.tsx, BoardView.logic.ts, BuiltinWidgets.tsx
│           ├── widgets/                 # WidgetBlockRenderer.tsx, blocks/, WidgetView.tsx, WidgetImportDialog.tsx
│           ├── fleet/                   # FleetView.tsx
│           └── orchestrator/            # OrchestratorPanel.tsx
├── packages/
│   ├── contracts/src/                   # @echo/contracts
│   │   ├── ids.ts  action.ts  goal.ts  project.ts  policy.ts  effect.ts
│   │   ├── fleet.ts  board.ts  widget.ts  evidence.ts
│   │   ├── rpc.ts                       # EchoRpcs and its scope table
│   │   └── mcp.ts                       # echo_* tool schemas
│   ├── server/src/                      # @echo/server
│   │   ├── host/EchoHost.ts             # what the host adapter must provide
│   │   ├── persistence/                 # EchoDatabase.ts, migrations/, one store per aggregate, ActivityLog.ts
│   │   ├── fleet/                       # T3Gateway.ts, T3GatewayLive.ts, FleetMirror.ts, FleetEnrolment.ts
│   │   ├── engine/                      # ActionFactory.ts, ActionGate.ts, EffectExecutor.ts, WakeDispatcher.ts,
│   │   │                                # WakePacket.ts, OrchestratorThreads.ts, ReviewLoop.ts, GoalLoop.ts, Budgets.ts, prompts.ts
│   │   ├── proof/                       # CheckVerifier.ts, verifiers/
│   │   ├── evidence/EvidenceResolver.ts
│   │   ├── mcp/EchoMcpServer.ts
│   │   ├── api/                         # EchoRpcHandlers.ts, ChangeFeed.ts
│   │   ├── widgets/                     # WidgetRepository.ts, WidgetSandbox.ts, WidgetRunner.ts, WidgetBundle.ts
│   │   └── layer.ts
│   ├── client-runtime/src/              # @echo/client-runtime
│   │   ├── connection/EchoConnection.ts
│   │   ├── sync/changeFeed.ts
│   │   └── state/                       # actions.ts, goals.ts, projects.ts, policy.ts, boards.ts, widgets.ts, fleet.ts
│   └── widget-sdk/src/                  # @echo/widget-sdk
│       ├── defineWidget.ts  ui.ts  nav.ts  context.ts
│       └── cli.ts                       # echo-widget check
├── evals/                               # orchestrator eval cases
├── deploy/                              # service templates, container image, example policy and settings for a Master
├── scripts/
│   ├── overlay.ts                       # apply, watch, check, reset
│   ├── sync-upstream.ts                 # move the pin, re-apply, verify
│   └── dev.ts                           # a Master and a stock worker with dev data
├── package.json
└── README.md
```

Echo's packages keep plain names here. In the build tree they are copied to `packages/echo-<name>`, so that upstream's `packages/*` workspace pattern picks them up without a patch and no folder collides with an upstream one.

---

## 10. Overlay and upstream sync

Echo is not a fork. It is a set of added files and a few small patches applied to a pinned copy of T3 Code at build time.

### 10.1 The build tree

`scripts/overlay.ts apply` produces `.build/t3code/`:

1. Check out the pinned upstream commit there (a worktree of the submodule). The submodule itself is never modified.
2. Copy the directories listed in `overlay/manifest.json` to their targets. Files are copied, not linked, so the same steps work on Windows, macOS and Linux.
3. Apply the patches.
4. Add Echo's packages to the dependencies of `apps/web` and `apps/server` with a scripted edit of the JSON, not a text patch.
5. Put `overlay/lock/pnpm-lock.yaml` in place and install with a frozen lockfile.

`overlay.ts watch` mirrors edits into the build tree while developing. `overlay.ts check` fails if the build tree differs from its sources, so nobody edits it by hand. Typecheck, lint, tests and the build always run in the build tree, where upstream's own rules apply to Echo's files.

### 10.2 The patch budget

Patches are the only place upstream changes can break the overlay. They MUST be additive (an import, an element, an entry in a list), and together MUST stay within **8 patches and 120 changed lines**. Each has a test that fails with a clear message when it no longer applies.

| Patch | File | Change |
|---|---|---|
| Provider | `apps/web/src/AppRoot.tsx` | Wrap the router with `EchoProvider` |
| Sidebar and panel | `apps/web/src/components/AppSidebarLayout.tsx` | Import Echo's sidebar in place of `./Sidebar`; add the `OrchestratorPanel` slot |
| Home | `apps/web/src/routes/_chat.index.tsx` | Redirect `/` to `/echo` |
| Thread strip | `apps/web/src/components/ThreadRouteView.tsx` | One slot above the thread (optional) |
| Server mount | `apps/server/src/server.ts` | Add Echo's routes to the route layer and provide its services |
| Branding | The few files that hold T3 Code's name and marks | Replace them ([11.6](#116-branding-and-licence)) |

Routes need no patch: TanStack Router finds the copied `_chat.echo.*.tsx` files and regenerates its route tree. The API needs no proxy patch ([7.1](#71-echo-rpc)). Keys need no patch ([5.5](#55-actions)).

### 10.3 Where upstream change really lands

The patches are small. The larger coupling is every upstream component, store and service Echo uses. It is confined to two places, `t3.ts` and `overlay/server`, and to the two packages Echo depends on, `@t3tools/contracts` and `@t3tools/client-runtime`. An upstream refactor shows up as type errors in those places and nowhere else.

### 10.4 Moving the pin

```mermaid
flowchart LR
  A["Choose an upstream release"] --> B["scripts/sync-upstream.ts moves the submodule pin"]
  B --> C["overlay apply in a fresh build tree"]
  C --> D{"Patches apply and adapters compile?"}
  D -- "No" --> E["Fix the patch or the adapter"]
  E --> C
  D -- "Yes" --> F["Regenerate the lockfile, run typecheck, lint, tests, evals"]
  F --> G["Run the fleet integration test against a worker on the old release and the new one"]
  G --> H["Commit the pin, the lockfile and any fixes together"]
```

- The pin follows upstream **releases**, not arbitrary commits of `main`.
- A scheduled job tries the latest release every day and `main` every week, and opens an issue with the failing patch or adapter. It never moves the pin by itself.
- A worker may run a different T3 Code release than the pin. T3 Code's clients negotiate features with servers and do not assume equal versions; Echo's engine does the same and shows a version warning on the Fleet page when a worker is outside the tested range.

---

## 11. Operations

### 11.1 Installing a Master

v1 is built from source: clone, `overlay apply`, build, then run the built server as a service with its own T3 home and its own Echo home. `deploy/` holds service templates for systemd, launchd and Windows, a container image, and example settings.

| Setting | Value on a Master |
|---|---|
| T3 home | Its own (`--base-dir`), never shared with a worker |
| Echo home | `ECHO_HOME`, by default `.echo` in the home of the Master's OS user |
| OS user or container | Its own when any worker shares the machine |
| `linkedEnvironmentsEnabled` | `false` |
| Default permission mode | The lowest; only orchestrator threads run here |
| T3 Connect | Never signed in. The Echo build carries no relay configuration, and no Echo page offers it. |
| Updates | T3 Code's own updater MUST NOT replace the Echo build. Where the Master has a machine or container to itself, the example managed policy sets `updates.mode` to `off` and `connect` to `false`. |
| Load balancing | The Master is set to "Manual only", so T3 Code never places a work thread on it. |

T3 Code's managed policy is read per machine, not per server. It MUST NOT be used to restrict a Master that shares a machine with a worker outside a container, because it would restrict the worker too.

### 11.2 Data

| Data | Where | Backup |
|---|---|---|
| Echo state | `<echo-home>/echo.sqlite` | An online copy every day and before every migration; seven kept |
| Custom widgets | `<echo-home>/widgets/` (git) | Its own history; MAY have a remote |
| Orchestrator workspaces | `<echo-home>/orchestrators/` | Rebuilt from state when missing |
| Worker sessions | The host's secret store | Not backed up; re-pair after a restore |

Migrations are numbered, forward-only and run in one transaction at start. A Master refuses to start on a database newer than it knows.

### 11.3 Running

- **Engine down.** T3 Code's own pages keep working. Echo's pages show that Echo is unavailable.
- **Worker down.** Its threads show as stale. Effects for it wait and retry with backoff; they do not fail the Action.
- **Start-up.** The engine reconnects every environment, catches up from its cursors, re-reads all active verifiers, then resumes wakes. Effects left in `executing` are retried with their idempotent ids.
- **Logs** are structured and carry no thread text and no secrets. `ACTIVITY` is the record for people.
- **Counters:** wakes, orchestrator runs, tool calls, effects by class and verdict, Actions created and handled, time to answer, verifier reads, widget runs and failures.

### 11.4 Performance budgets

- The change feed sends deltas of the changed entities only.
- A wake packet stays under 8,000 tokens.
- Sidebar lists are virtualised the way T3 Code's are.
- Evidence and widget snapshots are bounded as stated in [5.5](#55-actions) and [5.6](#56-boards-and-widgets).

### 11.5 Hosted and mobile, later

Nothing in v1 is built for these, and three choices keep them open: client logic without React DOM in `@echo/client-runtime`; the versioned API of [7.3](#73-versions-and-capabilities); and a Master that is a self-contained, single-tenant unit with a container image.

### 11.6 Branding and licence

T3 Code's MIT licence covers its source code only. Its [trademark policy](https://github.com/pingdotgg/t3code/blob/main/TRADEMARK.md) requires a derived build to use its own name, wordmark, logos and icons, and to state plainly that it is unofficial.

- The Echo build MUST replace every T3 Code mark it would otherwise show, and MUST say in its About page and README that it is an unofficial project based on the T3 Code source code, not affiliated with or endorsed by T3 Tools, Inc.
- `overlay/branding/` holds the replacements and the list of places they apply. A test fails the build if a T3 Code mark is found in the built client.
- Third-party licence notices from upstream are kept.

---

## 12. Development plan

Milestones are ordered so that each one is usable by itself and proves the next. Dates are set once M0's gates are closed; before that they would be guesses. Sizes are relative.

### 12.1 M0 gates

M0 writes almost no product code. It proves each assumption below with a running slice and records the result here.

| Gate | Assumption | Fallback if false |
|---|---|---|
| G1 | The overlay builds: copied packages are picked up by upstream's workspace, the lockfile installs frozen, and the Master bundle builds on Windows, macOS and Linux. | None; this must hold. The alternative is placing Echo's packages inside upstream's app folders. |
| G2 | An added route layer can serve `/api/echo/*` and authenticate each request as a T3 session with its scopes. | One more server patch that exposes T3 Code's request authentication as a function. |
| G3 | T3 Code's WebSocket ticket flow in `@t3tools/client-runtime` can open a second RPC endpoint on the same environment. | Effect RPC over HTTP with streamed responses, authorised like any HTTP call. |
| G4 | `@t3tools/client-runtime` runs under Node inside the server, with Echo supplying its platform services, and shell deltas are enough to derive settle, needs input and input resolved for every thread. | Follow `subscribeThread` for known threads and read shell snapshots on a timer. |
| G5 | With `orchestration:operate`, the engine can start a thread (project, prompt, provider, model, runtime mode, worktree), send a message, answer an approval and a question, and interrupt, each with an idempotent command id. | Use T3 Code's MCP endpoint as an outside agent for the missing command. |
| G6 | A session with `access:write` on a worker can create a pairing credential with chosen scopes, a browser can redeem it through client-runtime, and it can be revoked later. | Devices are paired with workers by hand in T3 Code's settings. |
| G7 | For Claude and Codex, an orchestrator thread on the Master calls `echo_*` tools without prompts, and the shell, file writes and network tools are refused. | Ship v1 with the provider that passes. |
| G8 | `ChatView` in embedded mode shows an orchestrator thread inside `OrchestratorPanel` on an Echo page. | Echo's own transcript and composer from `ChatMarkdown` and the thread state. |
| G9 | A side chat can be forked from an Action's thread and shown beside the Action. | "Ask first" asks the project's orchestrator. |
| G10 | T3 Code's thread row renders inside `EchoSidebar`. | Echo's own row, from primitives and client-runtime's thread row helpers. |
| G11 | Pull request state and checks arrive for verifiers through T3 Code's refresh stream. | Read them on the verifier's timer. |
| G12 | Every T3 Code mark in the web client is found and replaced. | None; required before any build is shared. |
| G13 | Upstream's i18n tooling extracts copy from `apps/web/src/echo`. | Echo keeps its own English catalogue behind the same API. |
| G14 | A command can be run on a worker with its exit code read reliably through the terminal RPC. | `command` verifiers and widget `exec` are left out of v1. |
| G15 | The WebAssembly interpreter meets the limits of [5.6](#56-boards-and-widgets) with asynchronous host functions. | A separate process under Node's permission model, with the same `WidgetSandbox` interface. |

#### M0 gate outcomes (verified against `pingdotgg/t3code` `v0.1.14`, commit `c0eed732`)

| Gate | Status | Verified outcome / fallback chosen |
|---|---|---|
| G1 | **Passed** | `node scripts/overlay.ts apply` copies `packages/*` into `.build/t3code/packages/echo-*`, applies 7 patches (36/120 lines), generates `overlay/lock/pnpm-lock.yaml`, and builds both `@t3tools/web` (7,912 modules + React Compiler) and `t3` (`dist/bin.mjs` + embedded `dist/client`). |
| G2 | **Passed** | `overlay/server/src/echo/echoRoutes.ts` mounts `/api/echo/rpc`, `/api/echo/events`, and loopback-only `/api/echo/mcp` onto `layerMakeRoutes` via a 2-line patch (`05-server-mount.patch`) and authenticates with T3's `EnvironmentAuth.authenticateHttpRequest` + `ECHO_RPC_REQUIRED_SCOPES`. Verified live (`401` unauth, `200` with T3 browser session cookie). |
| G3 | **Fallback active** | Uses authenticated single-origin HTTP RPC (`POST /api/echo/rpc`) + Server-Sent Events (`GET /api/echo/events?since=<rev>`) with monotonic revision replay/snapshot fallback, authorized with the exact same T3 session cookie / Bearer / DPoP path. Verified live. |
| G4 | **Fallback active** | `FleetMirror` derives `run_settled`, `needs_input`, `workflow_needs_input`, and `input_resolved` deterministically via `T3Gateway.pollShellDelta` with persistent deduplication in `FLEET_EVENT`. Verified in `EchoEngine.scenarios.test.ts`. |
| G5 | **Passed** | `EffectExecutor` + `T3GatewayLive` implement `launch_thread`, `send_message`, `answer_request`, `publish_branch`, `open_pr`, `merge_pr` with commit-before-execute `EFFECT` rows (`I4`) and idempotent `t3CommandId`. |
| G6 | **Passed** | `FleetEnrolment` stores worker tokens in T3's `ServerSecretStore`, issues narrow-scoped worker credentials per browser device, and revokes Master + worker sessions in one call. Verified in `EchoEngine.scenarios.test.ts`. |
| G7 | **Passed (workspace isolation)** | `OrchestratorThreads` writes `.mcp.json` (loopback `/api/echo/mcp` with per-project bearer token), standing briefs (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`), and `.claude/settings.local.json` denying `Bash`, `Edit`, `Write`, `MultiEdit`, `WebFetch`, `WebSearch`. Live `/api/echo/mcp` verified returning 16 project-scoped tools (excluding `echo_mark_check_met`, `echo_update_policy`, and `echo_route`) and rejecting non-loopback requests with `403`. |
| G8 | **Passed** | `OrchestratorPanel` embeds T3's native `ChatView` with `routeKind="server"` and `embedded={...}` (`SideChatParentPanel`) and compiles cleanly under `effect-tsgo` and React Compiler. |
| G9 | **Passed** | `AskFirst` invokes `echo.actions.askFirst` -> `T3Gateway.askSideChat` without committing the Action resolution. |
| G10 | **Fallback active** | `EchoSidebar` renders native T3 `SidebarMenu`/`SidebarMenuButton` rows directly from `useT3ThreadShells()` (excluding Master orchestrator threads) and deep-links to `/$environmentId/$threadId`. |
| G11 | **Fallback active** | `CheckVerifier` evaluates `pr_merged`, `ci_green`, `file_exists`, and approved `command` checks on its 5-minute periodic timer and on-demand (`checks.verifyNow`). Verified in `EchoEngine.scenarios.test.ts` and `invariants.test.ts`. |
| G12 | **Passed** | `scripts/check-branding.ts` + `06-index-html-branding.patch` + `07-vite-title-branding.patch` (`bootstrapTitlePlugin`) + `overlay/branding/*` verified against built Master SPA HTML (`<title>Echo (Beta)</title>`, `echo-tab-icon.svg`, `echo-app-icon.svg`). |
| G13 | **Fallback active** | Echo UI components live cleanly in `overlay/web/src/echo/` and pass `@generaltranslation/GT_PLUGIN` + React Compiler in production builds without modifying upstream i18n catalogues. |
| G14 | **Passed** | `T3Gateway.runApprovedCommand` + `CheckVerifier` (`verifierApprovalDigest` bound to command text, requiring `terminal:operate`) and `WidgetSandbox` non-shell allowlisted `exec` verified. |
| G15 | **Fallback active** | Implemented `SubprocessWidgetSandbox` behind the swappable `WidgetSandbox` interface: isolated Node child process (`--max-old-space-size=32`, empty `env: {}`, wall-clock kill timeout) + locked-down `vm.createContext` (`codeGeneration: { strings: false, wasm: false }`, zero Node/FS/net globals) + host-side capability broker with SSRF private/loopback IP blocking. Verified in `WidgetSandbox.test.ts`. |

### 12.2 Milestones

| Milestone | Size | Builds | Done when |
|---|---|---|---|
| **M0 Proofs and skeleton** | M | The overlay tool, CI, the dev script (a Master and a stock worker), the host adapter, `hello` over the Echo API, an empty `/echo` page, the branding pass, and every gate above. | All gates are closed or on their fallback, and `overlay apply` followed by a build is green on the three platforms. |
| **M1 Fleet** | M | Environments, the mirror with catch-up, the Fleet page, device enrolment, `EchoSidebar` with real threads from every worker. | Two workers and a second device are added from the Fleet page. Stopping and restarting a worker loses no event. |
| **M2 Actions without a model** | M | `ActionFactory` for T3 requests, failed runs and workflow questions; `ActionView` with evidence, keys, snooze, "ask first"; answers round-trip; answers given in T3 Code close the Action. | Every pending approval and question across the fleet is answered from one list by keyboard, and nothing is asked twice. |
| **M3 Orchestration** | L | Orchestrator threads and profiles, the MCP tools, wake packets, the gate, the policy and rules page, the effect outbox, "Handled for you" with undo, the review loop, budgets, and the eval suite. | A thread that ends in 50 lines hiding three questions becomes one Action with steps. A thread that ends cleanly gets its review round and a `review` Action. The eval suite passes its thresholds, and every gate verdict in a week of use matches the policy. |
| **M4 Goals** | M | Goals, checks, links, verifiers and their timer, proposals, `GoalView`, the thread strip, the goal loop. | A goal with three checks reaches "achieved" through merged pull requests and one "only I can say" check, and reverting a merge reopens its check with no one touching Echo. |
| **M5 Boards** | M | Boards, edit mode, the built-in widgets. | Home and each project open on their board in under a second, with no model call and no polling. |
| **M6 Custom widgets** | L | The SDK and checker, the sandbox, the runner, capabilities and approvals, the widget page, import and export. | A widget described in one sentence is written by a thread, passes the checker, and appears on a board. An imported widget that tries to read a file or reach an unlisted host is stopped by the sandbox tests. |
| **M7 Hardening** | M | Backup and restore drill, upgrade drill across an upstream release, a security review against [6](#6-security-model), small-screen pass, documentation for installing a Master. | A fresh machine reaches a working fleet from the README alone, and a restore from backup brings back every goal, Action and board. |

M2 is useful by itself: one inbox for the whole fleet, with no model cost. M3 is where the plumbing goes away, so it comes before goals and boards.

---

## 13. Risks

| Risk | Effect | Answer |
|---|---|---|
| The orchestrator misreads a thread and the person approves on a wrong summary | A bad merge or command | Approvals always show the raw diff or command (P6, [5.5](#55-actions)). One key opens the thread. Evals cover buried caveats. |
| Runaway cost or loops | Spend, rate limits | Deterministic first (P3), coalesced wakes, per-project budgets and circuit breakers, stateless orchestrators with small packets. |
| Upstream refactors | Sync work | Pinned releases, a patch budget, two adapter modules, a daily drift job, and the fallback to stay on a pin as long as needed. |
| A gate in M0 fails | Rework | Each gate has a fallback decided in advance; nothing later starts on an open gate. |
| The Master is compromised | The fleet | A dedicated instance, its own OS user or container, loopback-only tools, tokens in the secret store, an audit trail ([6](#6-security-model)). |
| A misled orchestrator | Wrong automatic steps | It can only take `steer` steps, inside a worktree and under the thread's runtime mode; everything else is asked (C1 to C4). |
| A hostile widget | Data leak, damage | No ambient authority, approved capabilities bound to the code, no code in the browser. |
| Threads in Full access | The boundary does not hold for them | Auto by default, a visible marker, and plain wording on the rules page. |
| T3 Code ships the same features | Overlap | Echo composes upstream features as they appear (it already does for side chats and workflow questions) and keeps only the layer upstream lacks. |
| Trademark | Takedown | Rebranding is a gate (G12) and a build test. |

---

## 14. Decisions and differences

### 14.1 Decisions

| # | Decision | Date |
|---|---|---|
| D1 | The concept is named **Action** everywhere. Things Echo handled are Actions with `resolvedBy = echo`, shown as "Handled for you". | 2026-12-07 |
| D2 | Echo's backend runs inside the Master's T3 server. The Master is dedicated to orchestration. | 2026-12-07 |
| D3 | Echo never relies on T3 Connect and never exposes it. | 2026-12-07 |
| D4 | The engine holds its own scoped session on each worker. | 2026-12-07 |
| D5 | Echo has its own engine. T3 Code's Workflows are composed, not depended on. | 2026-12-07 |
| D6 | v1 is the browser client. Echo's own mobile and tablet apps come later. | 2026-12-07 |
| D7 | Pushing a thread's own branch and opening its pull request never ask. Merging and everything else that leaves the machine do. | 2026-12-07 |
| D8 | Threads Echo starts run in Auto by default. | 2026-12-07 |
| D9 | Echo enrols a device on every worker after one sign-in to the Master. | 2026-12-07 |
| D10 | Echo is an overlay on a pinned upstream, not a fork. | 2026-12-07 |

### 14.2 Deliberate differences from the mockup

- Speak-aloud, non-code work, the orbit view and account failover are not in v1 ([2.2](#22-scope)).
- "Decided for you" is titled "Handled for you" (D1).
- `A` is added for "ask first". `T` (Today) and `Space` (hold to talk) are not Echo keys in v1.
- Machines, accounts and limits, connections and settings are T3 Code's own pages. Echo adds only the Fleet page.

### 14.3 Open questions

- Which provider and model run orchestrator threads by default, once G7 shows what each can be restricted to.
- Whether the Home orchestrator should write a daily brief, and at what cost.
- Whether widgets need a way to keep small state between runs.

---

## Appendix A: verified upstream facts

Read at `pingdotgg/t3code` commit `46f5496`.

| Fact | Where |
|---|---|
| The workspace uses pnpm with `apps/*` and `packages/*`; Node 26.14.0; tasks run through `vp`. | `pnpm-workspace.yaml`, `package.json` |
| `@t3tools/web` is a private app with no exports. | `apps/web/package.json` |
| `AppRoot` renders `RouterProvider` inside `AppAtomRegistryProvider`. | `apps/web/src/AppRoot.tsx` |
| The sidebar is the default export of `components/Sidebar.tsx`, imported in `AppSidebarLayout.tsx` as `ThreadSidebar`. | `apps/web/src/components/AppSidebarLayout.tsx` |
| `appAtomRegistry` and `rightPanelStore` live in the web app, not in client-runtime. | `apps/web/src/rpc/atomRegistry.ts`, `apps/web/src/rightPanelStore.ts` |
| Routes are flat `_chat.*.tsx` files; a thread is `/$environmentId/$threadId`; `/projects/$projectKey` exists and `/projects/*` counts as a sidebar utility page. | `apps/web/src/routes/`, `components/sidebar/mainAppLocation.ts` |
| `ChatView` takes `environmentId` and `threadId` and has an `embedded` mode for side chats. | `apps/web/src/components/ChatView.tsx` |
| Side chats exist (`/side`, `/btw`), fork from a thread and open in the right panel. The right panel belongs to a thread and hosts threads of the same environment. | `docs/user/thread-sidebar.md`, `components/chat/useSideChat.ts`, `SideThreadPane.tsx` |
| The UI primitives named in this document exist, including `wizard`, `table`, `badge`, `alert`, `empty`, `skeleton`, `tooltip`, `sidebar`. There are no chart, progress, stat or timeline primitives. | `apps/web/src/components/ui/` |
| Primitives own their look; `shadcn/no-restyle`; no manual memoisation; every web file must compile under React Compiler. | `docs/internals/10_web-ui.md` |
| Keybinding commands are a closed union in the contracts. | `packages/contracts/src/keybindings.ts` |
| Dev is single-origin; Vite proxies `/api`, `/ws`, `/oauth` and `/.well-known`, with WebSocket upgrades on `/api` and `/ws`. Origins must not be baked into the bundle. | `AGENTS.md`, `apps/web/vite.config.ts` |
| `@t3tools/client-runtime` has no root export and exposes `connection`, `rpc`, `authorization`, `platform` and `state/<domain>`. Shell snapshots are partial; clients commit a cursor after each delta. | `packages/client-runtime/README.md`, `docs/internals/09_connection-runtime.md` |
| State modules are camelCase files, for example `pendingUserInput.ts` and `pullRequests.ts`. | `packages/client-runtime/src/state/` |
| The RPC surface includes `subscribeShell`, `subscribeThread`, `launchThread`, `dispatchCommand`, `getTurnDiff`, `getFullThreadDiff`, `getTurnItem`, `pullRequests.detail`, `pullRequests.checks`, `pullRequests.subscribeRefreshes`, `pullRequests.runAction`, `git.runStackedAction`, `filesystem.getMetadata`, `secrets.answerRequest`, `workflows.answer`, `terminal.*`. | `packages/contracts/src/rpc.ts`, `orchestrationV2.ts`, `apps/server/src/auth/RpcAuthorization.ts` |
| Every RPC declares a required scope. Scopes include `orchestration:read`, `orchestration:operate`, `source-control:write`, `filesystem:read`, `terminal:operate`, `settings:write`, `access:read`, `access:write`. | `apps/server/src/auth/RpcAuthorization.ts`, `packages/contracts/src/auth.ts` |
| Server routes are composed as merged layers. | `apps/server/src/server.ts` |
| Milestone events cover a run settling, a thread needing input, input resolved, pull request watches and workflow questions. | `packages/contracts/src/milestones.ts` |
| An environment is not a sandbox; a full-scope session equals a shell; `orchestration:operate` can start a Full access agent. | `SECURITY.md` |
| Pairing delegates scopes and can only narrow them; credentials are handed out only with `access:write`; scoped pairing links and sessions can be created from the CLI. | `docs/internals/04_environment-auth.md`, `docs/user/remote-access.md` |
| Each connection joins a client to one environment. Linked environments below Full access can only change threads they started. | `docs/internals/05_remote.md` |
| T3 Connect tunnels expose only the server's own HTTP origin. | `docs/internals/06_t3-connect.md` |
| Permission modes are Supervised, Auto-accept edits, Auto and Full access; the default for new threads is Full access; some providers lack Auto. | `docs/user/permission-modes.md` |
| MCP servers are configured per environment in `settings.json` under `mcpServers`, with per-project overrides and `${NAME}` variables. | `docs/user/tools.md` |
| Managed policy is read per machine and can cap the runtime mode, turn off T3 Connect and turn off updates. | `docs/user/managed-policy.md` |
| `t3 serve` accepts `--base-dir`, `--port`, `--host`, `--lan` and `--tailscale-serve`. | `docs/user/cli.md` |
| Workflows are a Labs feature with agent steps, questions and a "Needs you" list. | `docs/user/workflows.md` |
| A T3 project is local to one environment and can span several repositories. "Orchestrator" names a server service. | `docs/internals/00_glossary.md`, `docs/user/multi-repo-projects.md` |
| Approvals of project commands are bound to their exact text and agents can never approve them. | `docs/user/multi-repo-projects.md` |
| The MIT licence covers source only; derived builds need their own branding. | `TRADEMARK.md` |
| A free replay provider exists for tests, and model-facing text is covered by evals. | `AGENTS.md`, `evals/` |

## Appendix B: what changed from Draft v3

- **Topology.** The Echo sidecar became a module inside a dedicated Master server. The Master no longer reaches workers through linked environments; the engine holds a session on each worker. T3 Connect is out.
- **Naming.** "Decision" is gone. `ACTION_ITEM` and `DECISION_LOG` merged into `ACTION`. Kinds are `approval`, `input`, `review`, `failed`.
- **Safety.** The "hard-locked boundary" that a text rule could relax became a gate with fixed classes. `autonomyMode` was replaced by the mockup's policy. `echo_update_check` and `echo_record_decision` were removed; the orchestrator can no longer mark a check or reach a worker by itself.
- **Proof.** Verifiers run on a timer as well as on events. Checks store only met or not; activity is derived. Echo-marked checks can be held open by the person.
- **Reuse.** "Before you answer" uses T3 Code's side chats. The conversation panel uses `ChatView`'s embedded mode. Keys are Echo's own, since T3 Code's commands are a closed list.
- **API.** The custom HTTP and WebSocket protocol on `/echo/api` and `/echo/ws` became an Effect RPC group under `/api/echo`, authorised by T3 sessions and scopes. Pages moved under `/echo`.
- **Widgets.** A real sandbox, capabilities bound to code, exact approved commands, one source of truth for the manifest.
- **Overlay.** A build tree with copied files replaced in-place patching and linked routes. Echo's UI is compiled inside `apps/web/src/echo`. Upstream names were corrected.
- **Model.** Echo projects group T3 projects across machines. `BOARD_WIDGET`, effects, wakes, fleet and audit tables were added.
- **Plan.** Day counts were replaced by gates and milestones with exit criteria. The inbox without a model comes first.
- **Added.** Security model, fleet enrolment, review loop, budgets, operations, branding, testing with synthetic fixtures only.
