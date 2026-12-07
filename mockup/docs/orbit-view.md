# The orbit view

One of Echo's two views, and the one the mock-up opens on. It shows every project at once, round an empty centre, with what each one asks of the person. The other view is the [dashboard](dashboard.md).

"Orbit" is the working name of this view in the code and in these documents. The interface never says it: the tab that shows the view reads "Overview". Words shown in the product are plain ones.

This document says what the mock-up does and which rules stand behind it. The last section says which of them the owner decided, which are proposals still to review, and what was tried and rejected.

## The picture

- **The centre is empty.** It is the centre of gravity of the page, and nothing is drawn there. Echo's mark is in the bar, not at the centre.
- **Every project rides an orbit.** Orbits are perfect circles round the centre, always.
- **The orbits are a grid of 27.** A family of eight, wider apart the farther out they are, with each gap cut in three, two more inside the first and three beyond the last. Whatever is placed or carried always stands on one of them.
- **At rest no orbit is drawn.** An orbit shows only for what is in the hand (the strongest), for the project in focus, and faintly for what the pointer is on.
- **A project** is drawn as:
  - its mark, in its own colour, with its sign (a logo, an icon, an emoji or its letters);
  - its goals, as thin rings round the mark;
  - its threads at work, as dots that turn slowly round it;
  - what it asks, on the side of the centre: two actions and, when there are more, one mark that counts the rest;
  - its name on the other side, with a line under it saying what waits and what works.
- **Only work in progress moves.** What waits on the person stays still.
- **Colour means something.** An action's mark has the colour of its state: amber waits on the person, blue is at work, red went wrong.
- **The headline** is one short sentence at the top: how much waits, and what has a date. Under it, the first three things that wait, by name; a press on one chooses it. Nothing stands over the headline, on any page.
- **The composer** is at the foot of every page (see below).

## Placing

One rule holds for every layout, for focus and for the hand: each thing stands on the place it wants, and where that place has no room, on the nearest one that has. It slides along its own orbit before it leaves it, and what it wants is not changed, so it goes back when there is room again.

What is placed is a project alone, a cluster, or the idle projects as one. The page keeps the bar, the headline and the composer for itself, with air round them.

The button with three sliders, at the top right, chooses the layout:

| Layout | Who decides where things are |
|---|---|
| Free (the default) | The person. A place given by hand is kept. A project with no place yet is given one by need. |
| Needs you first | Echo. The more a project presses, the nearer the centre it rides. |
| In order | Echo, in one order, read down the left of the page and then down its right. Carrying a project sets its turn. |

Places, the order and the clusters are kept from one visit to the next.

## Carrying

- A project is taken by its circle and carried anywhere. It goes from orbit to orbit of the grid and stays on the one it is left on.
- While it is carried the page stays calm. An empty ring shows where it would stand; the others step aside only when it is left, and keep their own place.
- A place that would leave something without room is not offered.
- A project left on another makes a cluster of the two. Left on a cluster, or on its "+N" mark, it joins it.
- A cluster is taken by its name and carried whole.
- "No project" cannot be put in a cluster, and nothing can be left on it.

## Clusters

Projects kept together are a cluster.

- They ride one orbit, one under the other. The piece of orbit between them is drawn whole, and the cluster's name stands at its head with how many it holds. Nothing is drawn round them.
- A press on the name goes nearer: the same page with the projects of that cluster only. Its centre is a round button that leads back. The path names the cluster, and a press on that name renames it. The bar keeps the tabs of home's boards.
- **A cluster shows four places at most.** With more, it shows three projects and a mark "+N" that says how many more there are and what they ask. A press on the mark opens the list of them all: a field to find one by name, the projects grouped by what they do (actions, working, others), the arrow keys and Enter, and a last row that goes into the cluster.
- The project in focus and the one in the hand always have a place of their own.
- Inside a cluster of more than twelve, twelve are shown at a time.
- **Idle projects** are small marks strung along their orbit, with a last mark that counts those not shown and lists them all.

## Focus

- A press on a project's name, on anything of it, or just beside it (within 4 units) puts it in focus. A press on the empty page lets go.
- **The whole picture goes toward the project as one piece**: the orbits grow a little (by 1.18 at most) and their centre moves, so a far project comes up to half of the way to the middle. Every place keeps its place among the others: a cluster keeps its shape and the orbits stay circles.
- **Three sizes.** The project in focus is the largest (1.6), the others of its cluster keep theirs, and everything else steps back (0.8), with smaller and fainter names.
- **What is not in focus fades** toward the ground of the page: the others of its cluster keep 80% of themselves, everything else 42%. Pointing at a faded project restores it.
- In focus a project names its actions; the rest of what it asks is piled under their signs.
- Arriving at the orbits, nothing is in focus: when the page opens, on going back, and on going into a cluster.
- What leaves the page fades fast (55 ms, 80 ms when the page carries it off).

## Inside a project

- **A press on a project's circle opens it.** The picture grows past the edges of the page and the project stands on the left. Escape, or "Echo" at the top left, goes back.
- Its goals are close layers round it, one ring of checks each. What needs the person stands round them, large, each action on the check it unblocks: five at most, the fifth a stack of the rest.
- The right of the page is lists: its actions, its goals, its threads. A list scrolls in its place. A press on a row opens it at once; a mark of the picture is chosen by a first press and opened by the next.
- **A goal is part of its project's page.** The path does not change, the boards stay, and nothing moves on the way in or out. Its checks stand in a column, each with how it stands and its proof.
- **An action** shows what is asked and why, and the choices, always in sight. 1, 2 or 3 answers; the next action then takes the page by itself. A list of things to do is made into steps, one at a time.
- **"No project"** is a project among the others, with a dashed outline and the sign of a thread. Its page lists the threads started with no project. It has no board and no orchestrator: what is written on its page is said to Echo. It joins the idle ones when nothing in it works or waits, and is gone when it keeps no thread.

## The bar

- **Left: the path.** Every name in it is a button, the last one too: it brings the page back to how it opens. Back and forward arrows stand after it on every page; their history also counts the view, the board and the cluster.
- **Centre: the tabs.** "Overview" first, then the boards of widgets (Board, Money…). Three boards at most, five on a wide screen (1536 px and more), the one on screen always among them; the rest, and "New board", are in a menu behind three dots. The names never move when a board opens. In a small window (under 900 px, or when the names would come within 24 px of the path or the tools) they give way to one button on the right that opens the menu.
- **A board in this view is the dashboard's own page**, drawn exactly as it is there. A thing has one design, whatever view shows it.
- **Right: the tools.** The layout, full screen (F), and a cross that goes back to the dashboard (V). With the screen filled, the day and the hour.

## The conversation and the composer

- One composer, on every page. At rest it is one line: the microphone, the words, the conversation, Send. In use it opens upward and keeps its corners and the place of those three.
- It is the dashboard's composer part for part: several lines, files by button, by drop or by paste, where the message goes, the model.
- A press on any of its buttons does what the button says at the first press. Nothing changes size between a press and its release.
- On an action the same composer answers it, or asks about it first. It goes to the thread that asks, so there is no model and no destination to choose.
- Holding Space talks. The key is said by the microphone's hint, not written in the composer. Shortcuts in hints are drawn as keys.
- The conversation with the orchestrator rises from the composer as a sheet over the picture. The line above the composer is the end of that conversation; a press on it opens the rest.

## Every size of page

- **Sizes follow the page.** One unit is a hundredth of the page's shorter side, or less where the longer side is too short for a full picture, and never under 6.8 px (7.6 px on a small page), so words stay readable.
- **A page taller than it is wide is turned a quarter to the right.** What is on the left of a wide page is at the top; what is on its right is at the foot. Places are kept as on a wide page and turned when they are drawn. What a project asks then stands under or over it, and its name over or under.
- **Where a full picture does not fit, places are drawn nearer the centre.**
- **Each project says as much as there is room for**: its name and the line under it; else its name alone; else a shorter name and one mark that counts what it asks. What has no room even so is not drawn: a line under the headline counts it ("3 more projects") and lists it.
- **On a small page the project in focus is shown by itself**, large. The path keeps Echo's mark and where one is. The composer invites with its first words only.
- The phone of the mock-up's bar is this same app at a phone's size, not another design.

## Where it stands

**Decided by the owner**

- An empty centre, with no mark in it.
- Orbits stay perfect circles. Projects stay anchored to orbits, on a grid finer than the family that is placed on, and only orbits in use may show.
- No orbit at rest: an orbit shows on carrying, on focus or on selection.
- Clusters of more than four need a way to show and open them all; the "+N" mark and its list are the answer built.
- Focus: a zoom and a larger project together, never as centred as a cluster's page; clusters keep their shape; three sizes; what is not in focus goes toward the ground; a far project comes nearer the middle; nothing in focus on going back.
- Only a press on a project, or just beside it, puts it in focus. A press on its circle opens it.
- Three ways to lay the page out: by hand, by need, in order.
- "No project" is a project among the others, and never in a cluster.
- Widgets have one design: the orbit view shows the dashboard's boards as they are. Their tabs are at the centre of the bar, also inside a cluster. The tab of the orbits reads "Overview".
- One composer on every page, built from the dashboard's, drawn for this view.
- The path, with every name a button and back and forward after it. Lists that scroll in place. A goal as part of its project's page.
- Nothing over the headline, at home and in a cluster.
- A tall page is turned a quarter to the right.

**Built, still to review by the owner**

- The numbers: 27 orbits, the three sizes, 80% and 42%, the reach of 4 units, the fades.
- The list behind "+N": its groups, its search, twelve at a time inside a long cluster.
- What a project says at each amount of room, and the line that counts what is not drawn.
- The project in focus shown by itself on a small page.
- Nothing in focus also when the page opens and on going into a cluster.

**Tried and rejected**

- Orbits bent round the project in focus, as through a lens.
- "Orbit" as a word of the interface.
- A second, lighter design of widgets for this view (chips, bodies, small cards).
- The dashboard's composer dropped in unchanged.
- A line of facts over the headline.
- A unit an eighth larger on wide pages. It reads better with few projects, but making a cluster then pushes the page past what fits, so sizes or second lines change while one works.

**Not built**

- Turning a thread with no project into a project.
- From T3 Code's composer: @ files, / commands, $ skills, stash, queued messages, effort and permissions.
- A zoom that fits what is on the page. It is the way to larger projects on wide screens.

**Known limits**

- A wide page under about 400 px high (a phone on its side) shows one project and lists the rest.
- A press on a cluster's name is taken by a thread's dot that turns past the name at that moment: that dot's project comes into focus, and the press has to be made again.
- Which view the app opens on is not decided. The mock-up opens on this one.
