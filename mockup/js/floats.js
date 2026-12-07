/* ── Floating layers: toasts, menus, dialogs, the search palette ── */
const toastActions = new Map();
function toast(html, actions = []) {
  const id = `t${uid += 1}`;
  const node = document.createElement('div');
  node.className = 'toast';
  node.innerHTML = `<div>${html}</div>${actions.map(([label], i) => `<button data-toast="${id}:${i}">${esc(label)}</button>`).join('')}`;
  toastActions.set(id, { actions, node });
  $('#toasts').append(node);
  while ($('#toasts').children.length > 2) $('#toasts').firstChild.remove();
  setTimeout(() => { node.classList.add('out'); setTimeout(() => { node.remove(); toastActions.delete(id); }, 220); }, 6000);
}
let menuActions = [];
function closeOverlays() { $('#overlays').innerHTML = ''; menuActions = []; S.wizard = null; S.connect = null; }
function menu(anchor, items, { up = false, width = 250 } = {}) {
  closeOverlays();
  menuActions = items.map((x) => x.run);
  const r = anchor.getBoundingClientRect();
  const left = Math.max(8, Math.min(r.left, innerWidth - width - 8));
  const pos = up ? `bottom:${innerHeight - r.top + 6}px` : `top:${r.bottom + 6}px`;
  $('#overlays').innerHTML = `<div class="scrim clear" data-a="closeOverlays"></div><div class="menu" style="left:${left}px;${pos};width:${width}px">${items.map((x, i) => (x.sep ? '<i class="mn-sep"></i>' : x.head ? `<h6>${esc(x.head)}</h6>` : `<button data-menu="${i}" class="${x.tone || ''}">${x.mono ? mono(x.mono) : x.icon ? ic(x.icon) : ''}<span>${esc(x.label)}</span>${x.hint ? `<em>${esc(x.hint)}</em>` : ''}${x.on ? ic('check', 'chk') : ''}</button>`)).join('')}</div>`;
}
function dialog(html, cls = '') {
  $('#overlays').innerHTML = `<div class="scrim" data-a="closeOverlays"></div><div class="dialog ${cls}" role="dialog" aria-modal="true">${html}</div>`;
  const input = $('#overlays input:not([type=checkbox])');
  if (input) input.focus();
}
const redrawDialog = () => { const d = $('#overlays .dialog'); if (!d) return; if (S.wizard) d.innerHTML = wizardHTML(); else if (S.connect) d.innerHTML = customConnectionHTML(); };

function paletteRows(q) {
  const low = q.trim().toLowerCase();
  const rows = [
    { label: 'Board', hint: 'Home’s first board', icon: 'grid', run: () => A.goBoard() }, { label: 'Money', hint: 'Board', icon: 'grid', run: () => A.board(null, 'money') }, { label: 'Machines', hint: 'Set-up', icon: 'server', run: () => A.openFleet(null, 'machines') },
    { label: 'Accounts and limits', hint: 'Set-up', icon: 'gauge', run: () => A.openFleet(null, 'accounts') }, { label: 'Connections', hint: 'Set-up', icon: 'plug', run: () => A.openFleet(null, 'connections') },
    ...openItems('home').map((i) => ({ label: i.ask, hint: `${KIND[i.kind].label} · ${proj(i.p).name}`, icon: KIND[i.kind].icon, run: () => A.openItem(null, i.id) })),
    ...P.map((p) => ({ label: p.name, hint: 'Project', mono: p, run: () => A.openProject(null, p.id) })),
    ...P.flatMap((p) => p.goals.map((g) => ({ label: g.name, hint: `Goal · ${p.name}`, icon: 'target', run: () => A.openGoal(null, p.id, g.id) }))),
    ...P.flatMap((p) => p.threads.map((t) => ({ label: t.title, hint: `Thread · ${p.name}`, icon: 'message', run: () => A.openThread(null, p.id, t.id) }))),
    { label: 'New project', hint: 'Action', icon: 'folderPlus', run: () => A.newProject() }, { label: 'Add a machine', hint: 'Action', icon: 'plus', run: () => A.addMachine() }, { label: 'Keyboard shortcuts', hint: 'Help', icon: 'keyboard', run: () => A.shortcuts() },
  ];
  if (!low) return rows.slice(0, 9);
  /* A name that starts with what was typed comes before one that only holds it, and before a match in the hint. */
  const rank = (r) => { const label = r.label.toLowerCase(); return label.startsWith(low) ? 0 : label.includes(low) ? 1 : r.hint.toLowerCase().includes(low) ? 2 : 3; };
  return rows.map((r) => [rank(r), r]).filter(([n]) => n < 3).sort((a, b) => a[0] - b[0]).map(([, r]) => r).slice(0, 9);
}
function renderPalette(q = '') {
  const rows = paletteRows(q);
  menuActions = rows.map((r) => () => { closeOverlays(); r.run(); });
  const at = Math.min(S.palAt || 0, Math.max(0, rows.length - 1));
  $('#palList').innerHTML = rows.length ? rows.map((r, i) => `<button data-menu="${i}" class="${i === at ? 'first' : ''}">${r.mono ? mono(r.mono) : ic(r.icon)}<span>${esc(r.label)}</span><em>${esc(r.hint)}</em></button>`).join('') : `<p>Nothing matches “${esc(q)}”.</p>`;
}
function openPalette() {
  closeOverlays();
  S.palAt = 0;
  dialog(`<div class="d-input bare">${ic('search')}<input id="palInput" placeholder="Search projects, goals, threads and what waits on you" autocomplete="off" aria-label="Search"><kbd>Esc</kbd></div><div class="pal" id="palList"></div>`, 'palette');
  renderPalette('');
}
const KEYS = [['J  K', 'Next and previous thing that waits'], ['1  2  3', 'Answer with that option'], ['Enter', 'Take the first option'], ['R', 'Answer in your own words'], ['E', 'Set it for later'], ['O', 'Open the thread'], ['T', 'Today'], ['B', 'Board'], ['C', 'Fold or show the conversation'], ['/', 'Write to the orchestrator'], ['Space', 'Hold to talk'], ['Ctrl K', 'Search everything'], ['Esc', 'Close, or leave a field']];
function shortcutsDialog() {
  closeOverlays();
  dialog(`<h2>Keyboard</h2><ul class="keys">${KEYS.map(([k, what]) => `<li><span>${k.split('  ').map((x) => `<kbd>${x}</kbd>`).join('')}</span>${what}</li>`).join('')}</ul>`);
}
const TOUR = [
  ['Actions first', 'The list on the left starts with your actions: what the orchestrator read in the threads and found is yours to do or decide. Inputs, steps, reviews, approvals and failures, by urgency. Open one: the page shows the ask, how it was checked, then the proof itself.'],
  ['Answer in one key', 'Over the composer, press a choice’s number, or write your own answer. A switches to asking about it first; S snoozes it. Each answer can be undone from its toast.'],
  ['A list becomes steps', 'Open “Five things before the first TestFlight upload”. A thread answered with a to-do list; the orchestrator made it five steps, each with the input it needs, a secret field included.'],
  ['Then your projects', 'Under it, your projects, then threads with no project, then what is idle, snoozed or settled. A project’s card shows its goal’s progress and a square per thread. Hover a card to snooze or settle it.'],
  ['Inside a project', 'Open Loftline: its own list with what waits, its goals and its threads, and its board. The button with its name switches between projects.'],
  ['A thread, as in T3 Code', 'Open a thread at work: its title opens what can be done to it, and the composer’s button stops it.'],
  ['Boards', 'Home and each project open on a board of widgets: the brief, what landed, what was decided for you. At the top right, the plus adds one and the pencil edits the board: drag a widget to move it, drag its right edge to resize it. Hover a widget and press its speaker to hear it summed up.'],
  ['Talk to it', 'The conversation on the right talks to all your projects at Home, and to a project’s orchestrator inside it, which hands the work to the right thread. Briefings land here at the times set in Settings, Heartbeat, and are said aloud when the speaker at its top is on. C shows or hides it.'],
  ['Not only code', 'Accounting, Mail and admin, and Holidays use the same pages, with documents, mails and payments as their proof.'],
  ['Your corner', 'Your initial, at the top right: settings, machines, accounts and their limits, connections, and what needs fixing.'],
  ['Other situations', 'In the bar at the top: back after a night, all clear, every account at its limit, a first run, and many projects. Phone shows the same list away from the desk. ? lists every key.'],
];
function tourDialog() {
  closeOverlays();
  dialog(`<h2>Echo, a mock-up</h2><p>Echo manages T3 Code. T3 Code servers run on each of your machines; Echo is the layer above them, reached from a computer or a phone. Its orchestrator reads what every thread says and does, checks your goals, and brings you only your actions: what you have to do or decide. Everything here is simulated: no agent runs, and nothing is sent anywhere.</p><ol class="tour">${TOUR.map(([t, d]) => `<li><b>${t}</b><span>${d}</span></li>`).join('')}</ol><div class="wiz-foot"><span class="grow"></span><button class="btn primary" data-a="closeOverlays">Have a look</button></div>`, 'wide guide');
}
