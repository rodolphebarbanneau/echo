# The dashboard

The second view of Echo in the mock-up, beside the [orbit view](orbit-view.md). Where the orbit view shows everything at a glance, the dashboard is where the work is read: the threads, the documents, the boards of widgets, the settings.

The code calls it the detail view (`view=detail`). The interface calls it the dashboard.

## What Echo is, as the mock-up says it

Echo manages T3 Code. T3 Code servers run on each of the person's machines; Echo is the layer above them, reached from a computer or a phone. Its orchestrator reads what every thread says and does, checks the goals, and brings the person only their actions: what they have to do or decide.

Work that is not code (accounting, mail, holidays, a house, a record) uses the same pages, with documents, mails, payments, comparisons and pictures as proof, where code has a diff.

## The layout

Three columns, and no more:

- **Left, one list.** It starts with the person's actions: what waits on them, by urgency. Under it the projects, then the threads with no project, then what is idle, snoozed or settled. Inside a project the list is that project's: what waits, its goals and its threads. The button with the project's name switches between projects.
- **Centre, one stage** for whatever is chosen: an action, a board, a thread, a goal, the rules of a project, a set-up page.
- **Right, the conversation.** At home it talks to all the projects; inside a project, to that project's orchestrator, which hands the work to the right thread. It can be folded.

The person's mark is at the top right corner of the window: settings, machines, accounts and their limits, connections, and what needs fixing.

## The pages

- **An action.** The ask, how it was checked, then the proof itself. Its kinds are Input, Approval, Review and Failed. The choices stand over the composer: a number answers, or the person writes their own answer. An action can be asked about first, or snoozed. Each answer can be undone from its toast.
- **Steps.** When a thread answers with a list of things to do, the orchestrator makes it steps, one at a time, each with the input it needs.
- **A board.** Home and every project open on a board of widgets: the brief, what landed, what was decided for the person. A widget is an app of its own: it is added, moved, resized and hidden while the board is edited, and it can be summed up aloud. It has its own page, with its preview at each size, what it last read, its files and its versions.
- **A thread**, as T3 Code shows one. A strip at its top names the goals it works for.
- **A goal.** Its checks, each with its threads and its proof. See [threads and goals](threads-and-goals.md).
- **A project's rules**: how far its orchestrator goes by itself, in asking, in review and in landing the work.
- **Machines, accounts and limits, connections.** Where the T3 Code servers run, which sign-ins they use and how much of their limits is left, and what Echo is connected to.
- **Settings**, as one sheet. Among them Heartbeat, where the times of the briefings are set, and Widgets, the list of every widget.

## Keys

| Key | What it does |
|---|---|
| J, K | Next and previous thing that waits |
| 1, 2, 3 | Answer with that option |
| Enter | Take the first option |
| R | Answer in your own words |
| E | Set it for later |
| O | Open the thread |
| T, B | Today, Board |
| C | Fold or show the conversation |
| / | Write to the orchestrator |
| Space | Hold to talk |
| Ctrl K | Search everything |
| Esc | Close, or leave a field |
| ? | List every key |

## Small windows

- Under 900 px the sidebar is a drawer: closed until asked for, over the page when open, closed again by a press beside it or by going somewhere. The conversation takes the whole page. What stands side by side on a wide page stands one under the other.
- Under 620 px every page has a phone's layout. A board is one column. The header keeps one line and its tabs slide sideways. Tables become lists. Settings fill the screen, with their sections as a strip. Dialogs are one column.
- On a phone, the button that edits a board and the key hints on buttons are not shown.
- Nothing scrolls the page sideways.

## The work shown

The mock-up's bar chooses whose work is shown and in what situation. The pages are the same ones for all of them.

| Demo | The work |
|---|---|
| Builder (the default) | Software projects, and beside them accounting, mail and admin, holidays. |
| Small company | A practice that builds houses: its accounting, its building projects, hiring, tenders, mail. |
| Home and family | Papers and taxes, a kitchen to redo, school, holidays, health, the car, the garden. |
| Musician | A record to release, gigs, royalties, a newsletter, lessons, a film score. |

| Situation | What it shows |
|---|---|
| Working day | Things wait, others work. |
| After a night | What landed and what failed while the person was away. |
| All clear | Nothing waits. |
| Limits reached | Every account at its limit. |
| First run | No project yet. |
| Many projects | Dozens of projects, most of them idle, and a cluster of ninety-six. |

"After a night" and "Many projects" exist for the builder only.

## Where it stands

**Decided by the owner**

- The look and the level of finish are T3 Code's.
- The content is realistic: real kinds of projects at a real scale, only what T3 Code's data or an agent can supply, and every state (long lists, errors, empty, failed at night).
- A project that is not code is the same page with other tools, and no developer words outside code.
- Goals live inside a project: project, goals, threads. A project can span several repositories and machines with one orchestrator.
- By default work is prepared and the last step is asked; a project's rules loosen that.
- One list on the left, which merges what waits with the projects and their threads. The conversation at the side. Widgets on boards.
- The view is called the dashboard.

**Built, still to review by the owner**

- The phone layouts of every page, and the choices made there: no board editing on a phone, no key hints on buttons, the accounts table as a list.

**Not built**

- A page for "No project" in the dashboard: its threads are listed at home.
- Turning a thread with no project into a project.
