/* ── What every press does ── */
function render() {
  document.documentElement.dataset.theme = S.theme;
  $('#stage').dataset.device = S.device;
  renderSidebar(); renderHeader(); renderMain(); renderSide(); renderPhone(); syncMock(); writeHash();
}
function go(patch) {
  Object.assign(S, patch);
  S.edit = false;
  checkRoute();
  render();
}

/* One step back: the world, and the page, as they were before the last answer. */
let before = null;
const snapshot = () => { before = structuredClone({ P, ITEMS, LANDED, DECIDED, CONVO, LOOSE, moveKids: S.moveKids, view: { v: S.v, p: S.p, t: S.t, g: S.g, key: S.key, tab: S.tab } }); };
function restore() {
  if (!before) return;
  P.splice(0, P.length, ...before.P); ITEMS.splice(0, ITEMS.length, ...before.ITEMS); LANDED.splice(0, LANDED.length, ...before.LANDED); DECIDED.splice(0, DECIDED.length, ...before.DECIDED); LOOSE.splice(0, LOOSE.length, ...before.LOOSE);
  Object.keys(CONVO).forEach((k) => { delete CONVO[k]; }); Object.assign(CONVO, before.CONVO);
  S.moveKids = before.moveKids; Object.assign(S, before.view); before = null;
  render();
}

const criterionFor = (p, i) => { const g = goalOf(p, i.g); return g ? g.criteria.find((c) => !c.done && c.t === i.t && c.state === 'you') : null; };
function land(i, verb, what) { const t = i.t ? threadOf(proj(i.p), i.t) : null; LANDED.unshift({ id: `l${uid += 1}`, p: i.p, t: i.t, verb, what, title: t ? t.title : i.ask, at: NOW.time, by: 'you', note: `Your call: “${i.answer}”.`, fresh: true }); }
function startThread(p, g, title, steps, machineId = p.machines[0]) {
  const t = { id: `n${uid += 1}`, g, title, st: 'working', repo: p.repos[0] ? p.repos[0].id : '', branch: 'main', model: 'Opus 5.5', acct: 'ai', machine: machineId, ago: 'now', elapsed: 0, steps, kids: [] };
  p.threads.unshift(t);
  return t;
}
/* What an answer sets in motion, beyond closing the item. */
const EFFECTS = {
  perf: (i, n, p) => { const t = threadOf(p, 'fix-perf'), bake = threadOf(p, 'bake'), g = goalOf(p, 'viewer'); t.landed = 'Merged #147'; g.criteria.find((c) => c.t === 'fix-perf').done = true; bake.st = 'working'; bake.elapsed = 0; bake.steps = ['Pull main on pluto', 'Bake ATRIUM in the debug folder', 'Record 300 frames']; g.criteria.find((c) => c.t === 'bake').state = 'working'; land(i, 'Merged', '#147'); return 'The ATRIUM bake started on pluto.'; },
  vat: (i, n, p) => { goalOf(p, 'close').criteria.find((c) => c.t === 'vat' && !c.done).done = true; threadOf(p, 'vat').landed = 'Filed'; land(i, 'Filed', 'VAT-2026-10'); return 'Your bank will ask you to confirm €3,240.00 on your phone.'; },
  export: (i, n, p) => { const c = criterionFor(p, i); if (n < 2) { c.done = true; threadOf(p, 'export').landed = 'Answered'; land(i, 'Answered'); return 'The declaration is set in the app’s settings file.'; } c.state = 'working'; startThread(p, 'testflight', 'Encrypt the recordings at rest', ['Read app/store/recordings.ts', 'Edit app/store/recordings.ts', 'Run the unit tests']); return 'A thread started to encrypt the recordings.'; },
  push: (i, n, p) => { if (n === 0) { startThread(p, null, 'Try two devices on one notebook', ['Sync the notebook from the first device', 'Sync it from the second device', 'Compare what each copy kept']); return 'A thread started. The commits stay local until it reports.'; } threadOf(p, 'copies').landed = 'Pushed'; land(i, 'Pushed', '2 commits'); return 'CI is running on Windows, macOS and Linux.'; },
  limit: (i, n, p) => { const main = threadOf(p, 'native'), g = goalOf(p, 'testflight'); if (n === 2) { ['share', 'cidocs'].forEach((id) => { threadOf(p, id).landed = 'Dropped'; g.criteria.find((c) => c.t === id).state = undefined; }); return 'Both dropped. Their changes are kept for seven days.'; }
    ['share', 'cidocs'].forEach((id) => { const t = threadOf(p, id); t.st = n === 0 ? 'working' : 'waiting'; t.acct = n === 0 ? 'ai' : 'io'; t.waits = 'Resumes at 19:00'; t.steps = ['Read the last step', 'Edit the files left open', 'Run the tests']; t.elapsed = 0; g.criteria.find((c) => c.t === id).state = n === 0 ? 'working' : 'waiting'; });
    main.kids.forEach((k) => { if (k.st === 'failed') k.st = n === 0 ? 'working' : 'done'; }); return n === 0 ? 'Both resumed on claude-one from their last step.' : 'Both resume by themselves at 19:00.'; },
  flight: (i, n, p) => { criterionFor(p, i).state = 'working'; land(i, 'Chosen', i.opts[n].label); return 'The checkout is open in your browser with both travellers filled in.'; },
  replies: (i) => { land(i, 'Sent', '3 replies'); return 'Sent from your mailbox.'; },
  ci2: (i, n, p) => { goalOf(p, 'rehearsal').criteria.find((c) => c.t === 'ci2').done = true; threadOf(p, 'ci2').landed = 'Done'; const r = threadOf(p, 'release'), c = goalOf(p, 'rehearsal').criteria.find((x) => x.t === 'release'); r.st = 'working'; r.elapsed = 0; r.steps = ['Wait for build-2 to take the job', 'Run the rehearsal release', 'Check every host answers']; c.state = 'working'; land(i, 'Ran', 'on build-2'); return 'build-2 is taking jobs again. The rehearsal started.'; },
  nda: (i, n, p) => { goalOf(p, 'nda').criteria[1].done = true; land(i, 'Sent', n === 0 ? 'with 2 changes' : 'acceptance'); return 'Sent to Claire Besson from your mailbox.'; },
  undoplan: (i, n, p) => { const g = goalOf(p, 'undo'); g.waits = undefined; g.loop = { on: true, every: 'when a thread ends', last: NOW.time }; ['The undo control in a notebook', 'Undo in the sync log', 'Snapshots in the notebook’s folder'].forEach((title, k) => { const t = startThread(p, 'undo', title, ['Read the issue and the manual', 'Edit the files it names', 'Run pnpm check']); g.criteria[Math.min(k, 2)].t = t.id; g.criteria[Math.min(k, 2)].state = 'working'; }); return 'Three threads started. The review runs when they end.'; },
  alllimit: (i, n) => (n === 1 ? 'Sign in another account from Accounts and limits.' : 'Every thread resumes by itself at 19:00.'),
};

/* After a call is made from its own page, the next thing that waits takes its place; when none is left, Today does. */
function advance(scope, at, id) {
  if (S.v !== 'item' || S.key !== `i:${id}`) return;
  const left = openItems(scope), next = left[Math.min(Math.max(at, 0), left.length - 1)];
  Object.assign(S, next ? { key: `i:${next.id}` } : { v: S.p ? 'project' : 'home', key: null, tab: 'board', board: 'today' });
}
function answer(id, n, text = '') {
  const i = itemOf(id);
  if (!i || i.done) return;
  const o = i.opts[n];
  if (!text && o.later) { later(id); return; }
  if (!text && o.ask) { askReply(id); return; }
  snapshot();
  const p = proj(i.p), t = i.t ? threadOf(p, i.t) : null;
  const scope = scopeNow(), at = openItems(scope).findIndex((x) => x.id === id);
  const box = $(`[data-rule="${id}"]`);
  const learn = i.rule && ((box && box.checked) || i.ruleOn);
  i.done = true;
  let note = '';
  const back = text || o.reply;
  if (back) {
    i.answer = text ? 'Your note' : o.label;
    if (t) { t.st = 'working'; t.landed = undefined; t.elapsed = 0; t.steps = ['Read your note', 'Edit what it names', 'Run the checks again']; }
    const c = criterionFor(p, i); if (c) c.state = 'working';
    note = t ? 'Sent to the thread.' : 'The orchestrator has it.';
  } else { i.answer = o.label; note = (EFFECTS[id] ? EFFECTS[id](i, n, p) : '') || ''; }
  if (learn) { (S.learned || (S.learned = {}))[p.id] = [...((S.learned || {})[p.id] || []), [i.rule, 'today']]; if (id === 'limit') S.moveKids = true; note += ' Saved as a rule for next time.'; }
  say(p.id, { r: 'user', at: NOW.time, text: text || o.label });
  if (note) say(p.id, { r: 'echo', at: NOW.time, text: note });
  advance(scope, at, id);
  render();
  toast(`<b>${esc(back ? 'Sent back' : (o.does || 'Answered'))}</b> <span>${esc(note || i.ask)}</span>`, [['Undo', restore]]);
}
function later(id) {
  const i = itemOf(id);
  if (!i || i.done) return;
  snapshot();
  const scope = scopeNow(), at = openItems(scope).findIndex((x) => x.id === id);
  i.snoozed = 'tomorrow 08:00';
  advance(scope, at, id);
  render();
  toast(`<b>Set for later</b> <span>It comes back ${i.due ? 'tomorrow at 08:00, before it is due' : 'tomorrow at 08:00'}.</span>`, [['Undo', restore]]);
}
/* J and K walk through what waits in the list on screen. */
function moveSelection(delta) {
  const list = openItems(scopeNow());
  if (!list.length) return;
  const at = S.v === 'item' && S.key.startsWith('i:') ? list.findIndex((i) => i.id === S.key.slice(2)) : -1;
  const next = list[at < 0 ? (delta > 0 ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, at + delta))];
  go({ v: 'item', key: `i:${next.id}`, t: null, g: null });
  const card = $(`#sidebar [data-key="i:${next.id}"]`);
  if (card) card.scrollIntoView({ block: 'nearest' });
}
const shownItemNow = () => (S.v === 'item' && S.key.startsWith('i:') ? itemOf(S.key.slice(2)) : null);
const HEARD = ['is the bake done yet?', 'what is left before testers can install banter?', 'chase the Northwind invoice again on Friday'];
const promptNode = () => (talkTarget() === 'thread' ? $('#tprompt') : $('#prompt'));
function listen(on) {
  if (on && S.talk !== 'listening') { if (S.device !== 'phone' && talkTarget() === 'side' && !S.sideOpen) S.sideOpen = true; S.talk = 'listening'; render(); return; }
  if (!on && S.talk === 'listening') {
    S.talk = 'idle'; render();
    const input = promptNode();
    if (input) { input.value = HEARD[(uid += 1) % HEARD.length]; input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); }
  }
}
function focusPrompt() {
  if (talkTarget() === 'side' && !S.sideOpen) { S.sideOpen = true; render(); }
  const input = promptNode();
  if (input) input.focus();
}

const A = {
  openItem: (el, id) => {
    const i = itemOf(id);
    if (!i || i.hidden) return;
    if (S.device === 'phone') return;
    const keep = S.v !== 'fleet' && (!S.p || S.p === i.p);
    go({ v: 'item', key: `i:${id}`, p: keep ? S.p : (i.p === 'system' ? null : i.p), t: null, g: null });
  },
  openKey: (el, type, id) => { const x = (type === 'l' ? LANDED : DECIDED).find((e) => e.id === id); if (x) go({ v: 'item', key: `${type}:${id}`, p: S.p === x.p ? S.p : null, t: null, g: null }); },
  openGoal: (el, p, g) => go({ v: 'goal', p, g, t: null, key: null }),
  openThread: (el, p, t) => go({ v: 'thread', p, t, g: null, key: null }),
  openLoose: (el, t) => go({ v: 'thread', p: null, t, g: null, key: null }),
  tab: (el, id) => go({ v: S.p && S.v !== 'fleet' ? 'project' : 'home', tab: id, t: null, g: null, key: null }),
  answer: (el, id, n) => answer(id, +n),
  step: (el, d) => moveSelection(+d),
  toggle: (el, ...parts) => { const key = parts.join(':'); S.open[key] = !S.open[key]; render(); },
  toggleHunk: (el, id) => { S.open[`hunk:${id}`] = S.open[`hunk:${id}`] === false; render(); },
  openMail: (el, id, n) => { S.open[`mail:${id}`] = (S.open[`mail:${id}`] ?? 0) === +n ? -1 : +n; render(); },
  mailDo: (el, id, n, verb) => { const i = itemOf(id), mails = i.ev[0].mails; mails[+n].sent = verb; const left = mails.findIndex((m) => !m.sent); S.open[`mail:${id}`] = left; if (left < 0) { answer(id, 0); return; } render(); },
  undoDecided: (el, id) => { const d = DECIDED.find((x) => x.id === id); d.undone = true; render(); toast(`<b>Undone</b> <span>${esc(d.undo)}. The thread was told.</span>`); },
  askNext: (el, id) => { const d = DECIDED.find((x) => x.id === id); toast(`<b>It will ask next time</b> <span>${esc(proj(d.p).name)} now stops for choices like this one.</span>`); },
  toggleSide: () => { S.sideOpen = !S.sideOpen; render(); },
  toggleDrawer: () => { S.drawer = !S.drawer; render(); },
  sideTab: (el, id) => { S.sideTab = id; S.sideOpen = true; render(); },
  openDiff: (el, p, t) => { S.sideTab = 'diff'; S.sideOpen = true; go({ v: 'thread', p, t, g: null, key: null }); },
  send: (el) => sendMessage($('textarea', el.closest('.comp'))),
  talk: () => { if (S.talk === 'listening') listen(false); else { listen(true); setTimeout(() => listen(false), 1600); } },
  hear: () => speak(),
  modelMenu: (el) => menu(el, [{ head: 'Model for this conversation' }, ...['Opus 5.5', 'Fable 5.2', 'Haiku 5.5'].map((m) => ({ label: m, on: (S.model || 'Opus 5.5') === m, run: () => { S.model = m; closeOverlays(); render(); } }))], { up: true, width: 220 }),
  routeMenu: (el) => {
    const slot = () => { const node = $('#routeSlot'); if (node) node.innerHTML = routePill('home'); };
    if (scopeNow() !== 'home') { const p = proj(S.p); menu(el, [{ head: 'Send to' }, { label: 'Orchestrator', hint: 'It passes it on', on: true, run: closeOverlays }, ...p.threads.filter((t) => !t.landed).slice(0, 5).map((t) => ({ label: t.title, icon: 'message', run: () => { closeOverlays(); A.openThread(null, p.id, t.id); } }))], { up: true, width: 320 }); return; }
    menu(el, [{ head: 'Send to' }, { label: 'Auto', hint: 'Echo chooses', icon: 'sparkles', on: S.route === undefined, run: () => { S.route = undefined; closeOverlays(); slot(); } }, ...P.filter((p) => !p.quiet).map((p) => ({ label: p.name, mono: p, on: S.route === p.id, run: () => { S.route = p.id; closeOverlays(); slot(); } })), { label: 'No project', hint: 'A thread of its own', icon: 'message', on: S.route === null, run: () => { S.route = null; closeOverlays(); slot(); } }], { up: true, width: 260 });
  },
  machineMenu: (el) => { const p = proj(S.p), t = threadOf(p, S.t); menu(el, [{ head: 'Runs on' }, ...MACHINES.map((m) => ({ label: m.name, icon: m.icon, hint: m.always ? 'Always on' : 'While awake', on: t.machine === m.id, run: () => { closeOverlays(); if (t.machine !== m.id) { t.machine = m.id; render(); toast(`<b>Moved to ${esc(m.name)}</b>`); } } }))], { width: 240, up: !!el.closest('.comp-strip') }); },
  palette: () => openPalette(),
  shortcuts: () => shortcutsDialog(),
  tour: () => tourDialog(),
  closeOverlays: () => { closeOverlays(); },
  soon: () => toast('<span>Not drawn in this mock-up</span>'),
  newThread: () => { if (S.v === 'thread') S.sideTab = 'orch'; S.sideOpen = true; render(); const input = $('#prompt'); if (input) input.focus(); },
  newProject: () => { closeOverlays(); dialog(`<h2>New project</h2>
    <form data-form="project"><div class="seg"><button type="button" class="on" data-a="projKind:code">Code</button><button type="button" data-a="projKind:life">Documents, mail, plans</button></div>
    <div class="d-input">${ic('folder')}<input id="projName" placeholder="Name, for example Taxes 2026" autocomplete="off" aria-label="Project name"></div>
    <div class="d-input">${ic('box')}<input id="projWhere" placeholder="A folder, or one or several repositories" autocomplete="off" aria-label="Folders or repositories"></div>
    <div class="wiz-foot"><button type="button" class="btn ghost" data-a="closeOverlays">Cancel</button><span class="grow"></span><button class="btn primary">Create</button></div></form>`); },
  projKind: (el, kind) => { $$('.seg button', el.parentElement).forEach((b) => b.classList.toggle('on', b === el)); el.closest('form').dataset.kind = kind; },
  newGoal: () => { closeOverlays(); dialog(`<h2>New goal for ${esc(proj(S.p).name)}</h2><form data-form="goal"><div class="d-input">${ic('target')}<input id="goalName" placeholder="A first build in testers’ hands" autocomplete="off" aria-label="Goal"><button class="btn primary sm">Create</button></div></form>`); },
  idea: (el, ...t) => { $('#widgetAsk').value = t.join(':'); $('#widgetAsk').focus(); },
  radio: () => { S.radio = !S.radio; render(); },
  reconnect: (el, id) => { const c = CONNECTIONS.find((x) => x.id === id); c.state = 'ok'; c.note = ''; if (id === 'sentry') S.fixed = true; render(); toast(`<b>${esc(c.name)} is connected again</b> <span>You approved it in your browser.</span>`); },
  stopThread: (el, pid, tid) => { const t = threadOf(proj(pid), tid); t.st = 'idle'; render(); toast(`<b>Stopped</b> <span>${esc(t.title)}</span>`, [['Resume', () => { t.st = 'working'; render(); }]]); },
  startNow: (el, pid, tid) => { const t = threadOf(proj(pid), tid); t.st = 'working'; t.elapsed = 0; t.steps = t.steps || ['Read what it waited for', 'Start the work']; t.msgs = undefined; render(); },
  runLoop: (el, pid, gid) => { const g = goalOf(proj(pid), gid); g.loop.last = NOW.time; (RUNS[gid] || (RUNS[gid] = [])).unshift([NOW.time, 'Ran at your word. Nothing new could start without you.']); render(); toast('<b>The loop ran</b> <span>Nothing new could start without you.</span>'); },
  toggleLoop: (el, pid, gid) => { const g = goalOf(proj(pid), gid); g.loop.on = !g.loop.on; if (g.loop.on && !g.loop.every) g.loop.every = 'when a thread ends'; render(); },
  rule: (el, pid, key, fallback) => { const mine = ((S.rules || (S.rules = {}))[pid] || (S.rules[pid] = {})); mine[key] = !(key in mine ? mine[key] : fallback === '1'); render(); },
  landing: (el, pid, id) => { ((S.rules || (S.rules = {}))[pid] || (S.rules[pid] = {})).landing = id; render(); },
  forget: (el, pid, n) => { S.learned[pid].splice(+n, 1); render(); },
  moveKids: () => { S.moveKids = !S.moveKids; render(); },
  addMachine: () => { closeOverlays(); S.wizard = { step: 0, how: 'ssh', log: 0, signed: { ai: false, io: false, agent: false, codex: false }, projects: [P[0].id] }; dialog(wizardHTML(), 'wizard'); },
  wizHow: (el, how) => { S.wizard.how = how; redrawDialog(); },
  wizBack: () => { S.wizard.step = S.wizard.step === 2 ? 0 : S.wizard.step - 1; S.wizard.log = 0; redrawDialog(); },
  wizNext: () => { const w = S.wizard; w.step += 1; redrawDialog(); if (w.step === 1) { const run = setInterval(() => { if (!S.wizard || S.wizard.step !== 1) { clearInterval(run); return; } S.wizard.log += 1; redrawDialog(); if (S.wizard.log >= INSTALL.length) clearInterval(run); }, 520); } },
  wizSign: (el, id) => { S.wizard.signed[id] = true; redrawDialog(); },
  wizFinish: () => { const w = S.wizard; MACHINES.push({ id: 'mini', name: 'mini', os: 'Ubuntu 24.04', icon: 'server', state: 'online', via: 'SSH', t3: '0.1.11', always: true, signed: { ...w.signed }, repos: [w.projects.reduce((n, id) => n + proj(id).repos.length, 0), 14], free: '412 GB free of 512', secrets: [4, 4], note: 'Added today.' }); w.projects.forEach((id) => proj(id).machines.push('mini')); closeOverlays(); go({ v: 'fleet', sub: 'machines' }); toast('<b>mini is ready</b> <span>It can take threads now.</span>'); },
  updateMachine: (el, id) => { const m = machine(id); m.t3 = m.update; m.update = undefined; render(); toast(`<b>${esc(m.name)} updated</b> <span>T3 Code server ${m.t3}. Running threads were not interrupted.</span>`); },
  signIn: (el, mid, aid) => { machine(mid).signed[aid] = true; render(); toast(`<b>${esc(account(aid).name)} signed in on ${esc(machine(mid).name)}</b> <span>You approved it in your browser.</span>`); },
  cloneRest: (el, id) => { const m = machine(id); m.repos[0] = m.repos[1]; render(); toast(`<b>Cloning on ${esc(m.name)}</b>`); },
  syncSecrets: (el, id) => { const m = machine(id); m.secrets[0] = m.secrets[1]; render(); },
  addAccount: () => toast('<b>Sign-in opened in your browser</b>'),
  allow: (el, cid, pid) => { const list = proj(pid).connections, at = list.indexOf(cid); if (at < 0) list.push(cid); else list.splice(at, 1); render(); },
  addConnection: () => { closeOverlays(); S.connect = { kind: 'url', tested: false }; dialog(customConnectionHTML()); },
  connKind: (el, kind) => { S.connect.kind = kind; S.connect.tested = false; redrawDialog(); },
  connTest: () => { S.connect.tested = true; redrawDialog(); },
  connAdd: () => { CONNECTIONS.push({ id: `c${uid += 1}`, name: 'Your server', icon: 'plug', by: 'Yours', account: S.connect.kind === 'url' ? 'mcp.example.com' : `Runs on ${machine('pluto').name}`, read: 'search, list, get', write: 'create, update, delete', tools: 12, state: 'ok' }); closeOverlays(); render(); toast('<b>Connected</b>'); },
  connect: (el, name) => { CONNECTIONS.push({ id: `c${uid += 1}`, name, icon: 'plug', by: 'Official', account: 'Signed in just now', read: 'Everything it lists', write: 'Everything it changes', tools: 10, state: 'ok' }); const at = DIRECTORY.findIndex((d) => d[0] === name); if (at >= 0) DIRECTORY.splice(at, 1); render(); toast(`<b>${esc(name)} connected</b>`); },
  removeWidget: (el, id) => { const scope = scopeNow(), list = boardList(scope, boardNow(scope)); const at = list.indexOf(id); if (at < 0) return; list.splice(at, 1); render(); toast(`<b>Removed</b> <span>${esc(WIDGETS[id].title)}</span>`, [['Undo', () => { list.splice(at, 0, id); render(); }]]); },
  toggleEdit: () => { S.edit = !S.edit; render(); },
  resetAll: () => { location.hash = ''; location.reload(); },
};
