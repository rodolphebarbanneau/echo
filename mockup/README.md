# Echo mock-up

A mock-up of Echo that runs in a browser. It shows the whole interface with invented work in it, so the design can be tried by hand before it is built. Everything is simulated: no agent runs and nothing is sent anywhere. Every person, project, repository and firm named in it is invented.

What it shows and the decisions behind it are in [docs/](docs/):

- [docs/orbit-view.md](docs/orbit-view.md): the view the mock-up opens on.
- [docs/dashboard.md](docs/dashboard.md): the other view, and the mock-up's own bar.
- [docs/threads-and-goals.md](docs/threads-and-goals.md): how threads and goals link, and when a goal is achieved.
- [docs/mark.md](docs/mark.md): Echo's mark.

## Open it

Open `index.html` in Chrome, Edge, Safari or Firefox. No server and no build are needed.

The bar at the top is the mock-up's own, not the product's:

| Control | What it changes |
|---|---|
| Demo | Whose work is shown: a builder, a small company, a home and family, a musician. |
| Situation | A working day, after a night, all clear, limits reached, a first run, many projects. |
| Orbit, Dashboard, Brand | The view: the two views of the product, and the page about the mark. |
| Desktop, Phone | The same app at a phone's size, in a frame. |
| Dark, Light | The theme. |
| What to try | A guide to the mock-up. It opens by itself on a first visit. |
| Reset | Puts the demo back as it opens, and forgets the places and clusters set by hand. |

Where projects were placed, their order and their clusters are kept in the browser from one visit to the next.

## The address

The page writes what is on screen after `#` in the address, so any state can be opened again or shared.

| Key | Values |
|---|---|
| `demo` | `builder` (default), `studio`, `home`, `music` |
| `scenario` | `day` (default), `night`, `clear`, `limit`, `first`, `many` |
| `view` | `orbit` (default), `detail` (the dashboard), `brand` |
| `device` | `desktop` (default), `phone` |
| `theme` | `dark` (default), `light` |
| `v` | The page: `home`, `project`, `goal`, `item` (an action), `thread`, `widget`, `fleet` |
| `p`, `g`, `t`, `key`, `w` | The project, goal, thread, action (`i:<id>`) or widget on that page |
| `grp` | The cluster one is in, in the orbit view |
| `lay` | The layout of the orbit view: free (default), `needs`, `order` |
| `face`, `board` | In the orbit view, `face=board` shows a board of widgets in place of the orbits; `board` names it |

Three more keys are read once, when the page opens:

- `embed=1` leaves the mock-up's own bar out. The phone's frame and the checks use it.
- `still=1` stops the motion of the orbit view, so sizes can be read at once.
- `do=<preset>` opens the page in a state that takes a hand to reach, for example `do=edit` (a board being edited). The presets are listed in `js/presets.js`.

## The files

```
index.html          the page: it names every style sheet and script, in the order they load
css/dashboard.css   colours and sizes shared by every view, the mock-up's bar, the dashboard
css/orbit.css       the orbit view
css/brand.css       the page about the mark
css/small-screens.css  narrow windows and the phone
js/                 one file for each part; orbit.js is the orbit view, world.js and demos.js are the invented work
fonts/              Inter, with its licence
brand/              the mark as files: on dark, on white, the app icon, the browser tab's icon
checks/             the checks, and the small driver that runs them in a browser
build.mjs           writes the mock-up as one page
```

The scripts are plain scripts that share one scope, so their order in `index.html` matters. While it loads, a script can use only what an earlier one defines; the page starts in `js/start.js`, the last one, once every part is there. Later rules of a style sheet win over earlier ones, and the sheets load in the order above.

## One page to send

```bash
node build.mjs
```

This writes `dist/echo-mockup.html`: the same mock-up as one file that needs nothing else, to send to someone or to open on a phone.

## Check it

The checks need Node 22 or later and Edge, Chrome or Chromium. They drive a headless browser through its debugging protocol with real input: a press, a hold and a release are separate events, so what moves under the pointer shows.

```bash
node checks/run.mjs              # every check, three browsers at a time: about nine minutes
node checks/run.mjs scripted     # one of them
```

| Check | What it covers |
|---|---|
| `scripted` | The pages of the orbit view, read and pressed by a script inside the page. |
| `carry` | Carrying a project, leaving it on another, clusters, focus, the three layouts. |
| `clusters` | The grid of orbits, a cluster of more than four, the list behind its "+N" mark, a cluster of ninety-six. |
| `sizes` | A wide page and a phone's page: which orbits are drawn, the turned picture, a project's page, the dashboard's drawer. |
| `scenes` | Every project, goal and action of every demo and situation, at three sizes: no name over another, nothing off the page. |
| `survey` | Every page and overlay of the dashboard at a phone's and a tablet's size: nothing past the right edge. |
| `opens` | The page opened straight at an action, a project, a goal, a thread and the other views: it is drawn, and nothing is thrown while the files load. |

Each check can also be run alone, at any address and size, and the pictures it takes are written to `checks/shots/`:

```bash
node checks/browser.mjs checks/sizes.mjs "demo=builder&v=home&embed=1" 390 844
node checks/browser.mjs checks/look.mjs "demo=music&v=home&embed=1" 1680 1000    # one picture, to look at a page
```

`ECHO_PAGE` names another page to check, for example `dist/echo-mockup.html`. `BROWSER` names the browser when it is not found where it is usually installed.

## Working on it

- Edit a file and reload the page. Nothing else is needed to see a change.
- A change that is not finished goes in a copy of the folder, not in this one: the mock-up is looked at while it is worked on.
- Run the checks before calling a change done, and look at the page at a phone's size too.
- The words shown in the interface are plain ones. "Orbit" is the working name of a view in the code and in these documents; in the product its tab reads "Overview".

## Licences

Inter is under the SIL Open Font License 1.1 (`fonts/OFL.txt`). The line icons follow the set T3 Code uses, Lucide, which is under the ISC License.
