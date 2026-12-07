/* ── The selector's menu, setting rows aside, and the foot's menus ── */
const pickRow = (icon, label, action, hint = '', on = false, tone = '') => `<button class="pk-item ${on ? 'on' : ''}" data-a="pick:${action}">${ic(icon)}<span>${esc(label)}</span>${hint ? `<em class="${tone}">${esc(hint)}</em>` : ''}</button>`;

/* Every project, findable as you type: what waits on you first, then the latest, then the rest by name. */
function pickerHTML(q, current) {
  const low = q.trim().toLowerCase();
  const end = (p) => (asksOf(p) ? needBadge(asksOf(p)) : working(p.id).length ? `<span class="c-st t-sky">${ic('loader', 'spin')}</span>` : p.snoozed ? `<span class="c-st t-sky">${ic('alarm')}</span>` : `<small>${esc(p.settled ? 'Settled' : p.ago)}</small>`);
  const item = (p) => `<button class="pk-row ${p.id === current ? 'on' : ''}" data-a="pick:openProject:${p.id}">${mono(p)}<span class="trunc">${esc(p.name)}</span>${end(p)}</button>`;
  if (low) {
    const found = P.filter((p) => p.name.toLowerCase().includes(low)).sort(byRecent);
    return found.length ? `<h6>${word(found.length, 'project')}</h6>${found.map(item).join('')}` : `<p class="pk-none">No project is called “${esc(q.trim())}”.</p>`;
  }
  const waiting = P.filter((p) => asksOf(p) > 0);
  const recent = P.filter((p) => !waiting.includes(p) && !p.settled && !p.snoozed).sort(byRecent).slice(0, 5);
  const rest = P.filter((p) => !waiting.includes(p) && !recent.includes(p)).sort((a, b) => a.name.localeCompare(b.name));
  return `${waiting.length ? `<h6>Actions</h6>${waiting.map(item).join('')}` : ''}${recent.length ? `<h6>Latest</h6>${recent.map(item).join('')}` : ''}${rest.length ? `<h6>Others · ${rest.length}</h6>${rest.map(item).join('')}` : ''}`;
}
/* The menu drops from the button that opened it, as wide as the list, and never covers that button. */
function pickerMenu(anchor, pages) {
  closeOverlays();
  if (!anchor) return;
  const side = $('#sidebar').getBoundingClientRect(), top = anchor.getBoundingClientRect().bottom + 4;
  $('#overlays').innerHTML = `<div class="scrim clear" data-a="closeOverlays"></div><div class="menu picker" style="left:${side.left + 8}px;top:${top}px;width:${Math.min(side.width - 16, innerWidth - 16)}px;max-height:${innerHeight - top - 12}px">
    ${pages}<i class="pk-sep"></i>
    <label class="pk-search">${ic('search')}<input id="pkSearch" placeholder="Switch to another project" autocomplete="off" aria-label="Find a project"><small>${P.length}</small></label>
    <div class="pk-list" id="pkList">${pickerHTML('', S.p)}</div>
    <i class="pk-sep"></i>${pickRow('plus', 'New project', 'newProject')}</div>`;
  fadeEdges($('#pkList'));
}
function projectPages(p) {
  const conns = p.connections.map((c) => CONNECTIONS.find((k) => k.id === c)).filter(Boolean), broken = conns.filter((c) => c.state === 'error');
  const onBoard = S.v === 'project' && S.tab === 'board';
  return `${boardsOf(p.id).map(([id, name]) => pickRow('grid', name, id === 'today' ? 'projectBoard' : `board:${id}`, id === 'today' ? 'T' : '', onBoard && S.board === id)).join('')}
    ${pickRow('sliders', 'Rules', 'tab:rules', '', S.v === 'project' && S.tab === 'rules')}
    ${pickRow('server', 'Machines', 'openFleet:machines')}
    ${pickRow('plug', 'Connections', 'openFleet:connections', broken.length ? `${broken[0].name} to fix` : '', false, 't-red')}
    ${pickRow('settings', 'Settings', 'soon:The project’s name, folder and repositories')}
    <i class="pk-sep"></i>
    ${pickRow('pen', 'New thread', 'newThread', '/')}
    ${pickRow('target', 'New goal', 'newGoal')}
    ${pickRow('alarm', 'Snooze', `rowSnoozeAt:p:${p.id}`)}
    ${pickRow('check', 'Settle', `rowSettle:p:${p.id}`, settleHold('p', p.id) ? 'Not while work runs' : '')}`;
}
/* Snooze and settle, for a project or a thread, with an undo. */
function rowTarget(kind, id) {
  if (kind === 'p') return { obj: proj(id), name: proj(id).name };
  const [pid, tid] = id.split('.');
  const t = pid === 'loose' ? LOOSE.find((x) => x.id === tid) : threadOf(proj(pid), tid);
  return { obj: t, name: t.title };
}
const SNOOZE_FOR_ROWS = [['In 1 hour', '18:42'], ['In 3 hours', '20:42'], ['Tomorrow morning', 'Tomorrow 09:00'], ['Monday morning', 'Monday 09:00']];
function rowSnoozeMenu(anchor, kind, id) {
  menu(anchor, [{ head: 'Snooze until' }, ...SNOOZE_FOR_ROWS.map(([label, when]) => ({ label, hint: when, icon: 'alarm', run: () => { closeOverlays(); setAside(kind, id, 'snoozed', when); } })), { label: 'Custom…', icon: 'calendar', run: () => { closeOverlays(); A.soon(); } }], { width: 250 });
}
function setAside(kind, id, field, value) {
  const { obj, name } = rowTarget(kind, id), before = obj[field];
  obj[field] = value;
  if (field === 'landed' || field === 'settled') obj.snoozed = undefined;
  render();
  const what = field === 'snoozed' ? (value ? `Snoozed until ${value}` : 'Woken') : value ? 'Settled' : 'Back in the list';
  toast(`<b>${esc(what)}</b> <span>${esc(name)}${kind === 'p' ? ', with its threads' : ''}.</span>`, [['Undo', () => { obj[field] = before; render(); }]]);
}

Object.assign(A, {
  openProject: (el, id) => go({ v: 'project', p: id, tab: 'board', board: 'today', t: null, g: null, key: null }),
  goHome: () => go({ v: 'home', p: null, tab: 'board', board: 'today', t: null, g: null, key: null }),
  pick: (el, ...parts) => { closeOverlays(); const [name, ...rest] = parts; if (A[name]) A[name](el, ...rest); },
  projectMenu: () => { const p = proj(S.p); if (p) pickerMenu($('.sb-proj'), projectPages(p)); },
  rowSnooze: (el, kind, id) => rowSnoozeMenu(el, kind, id),
  rowSnoozeAt: (el, kind, id) => { const anchor = $('.sb-proj') || $('.sb-find'); if (anchor) rowSnoozeMenu(anchor, kind, id); },
  rowSettle: (el, kind, id) => {
    const held = settleHold(kind, id);
    if (held) toast(`<b>Can’t settle yet</b> <span>${esc(held.charAt(0).toUpperCase() + held.slice(1))}. It settles once nothing runs or waits.</span>`);
    else setAside(kind, id, kind === 'p' ? 'settled' : 'landed', kind === 'p' ? 'now' : 'Settled now');
  },
  rowWake: (el, kind, id) => setAside(kind, id, 'snoozed', undefined),
  rowUnsettle: (el, kind, id) => setAside(kind, id, kind === 'p' ? 'settled' : 'landed', undefined),
});

/* Back and forward, as in T3 Code: every place the page went to, kept in order. */
const PAST = [], FUTURE = [];
const viewNow = () => ({ v: S.v, p: S.p, t: S.t, g: S.g, key: S.key, tab: S.tab, board: S.board, sub: S.sub });

/* Your menu: you first; then what needs fixing and the settings; then Echo itself. It drops from the window's
   corner, its right edge on the mark's. */
function userMenu(anchor) {
  const f = footState();
  const hint = { machines: `${f.online} of ${MACHINES.length} on`, accounts: paused() ? 'All at limit' : f.full ? `${f.full} at limit` : `${f.live.length} with room`, connections: f.broken.length ? `${f.broken[0].name} to fix` : `${CONNECTIONS.length} linked` };
  const open = (sec) => () => { closeOverlays(); A.openFleet(null, sec); };
  menu(anchor, [
    { head: `${WHO.name} · ${MACHINES[0].name}` },
    { label: 'Profile and voice', icon: 'user', run: open('voice') },
    { label: 'Appearance', icon: 'palette', hint: S.theme === 'dark' ? 'Dark' : 'Light', run: () => { closeOverlays(); S.theme = S.theme === 'dark' ? 'light' : 'dark'; render(); } },
    { label: 'Keyboard shortcuts', icon: 'keyboard', hint: 'Ctrl /', run: open('keys') },
    ...(f.issues.length ? [{ head: 'To fix' }, ...f.issues.map((x) => ({ label: x.text, icon: x.icon, tone: x.tone, run: open(x.go.split(':')[1]) }))] : []),
    { head: 'Settings' },
    { label: 'All settings', icon: 'settings', hint: 'Ctrl ,', run: open('general') },
    { label: 'Machines', icon: 'server', hint: hint.machines, run: open('machines') },
    { label: 'Accounts and limits', icon: 'gauge', hint: hint.accounts, run: open('accounts') },
    { label: 'Connections', icon: 'plug', hint: hint.connections, run: open('connections') },
    { head: 'Echo 0.1.0-alpha.2' },
    { label: 'What’s new', icon: 'sparkles', run: () => { closeOverlays(); A.soon(null, 'What changed in this version'); } },
    { label: 'Help and feedback', icon: 'question', run: () => { closeOverlays(); A.soon(null, 'Help, and telling us what is wrong'); } },
    { label: 'Quit Echo', icon: 'x', hint: 'Ctrl Q', run: () => { closeOverlays(); A.soon(null, 'Echo closes; its threads keep running on the machines'); } },
  ], { width: 280 });
  const opened = $('#overlays .menu');
  if (opened) opened.style.left = `${Math.max(8, anchor.getBoundingClientRect().right - 280)}px`;
}
/* The list's filter, as T3 Code's: how it is sorted and which groups it shows. */
const LIST_VIEW = { sort: 'recent', idle: true, snoozed: true, settled: true };
function listFilterMenu(anchor) {
  const pick = (label, on, run) => ({ label, icon: on ? 'check' : 'circle', run: () => { closeOverlays(); run(); toast(`<span>${esc(label)}.</span>`); } });
  menu(anchor, [
    { head: 'Sort threads by' },
    pick('Last activity', LIST_VIEW.sort === 'recent', () => { LIST_VIEW.sort = 'recent'; }),
    pick('Created', LIST_VIEW.sort === 'created', () => { LIST_VIEW.sort = 'created'; }),
    { head: 'Show' },
    pick('Idle', LIST_VIEW.idle, () => { LIST_VIEW.idle = !LIST_VIEW.idle; }),
    pick('Snoozed', LIST_VIEW.snoozed, () => { LIST_VIEW.snoozed = !LIST_VIEW.snoozed; }),
    pick('Settled', LIST_VIEW.settled, () => { LIST_VIEW.settled = !LIST_VIEW.settled; }),
  ], { width: 220 });
  /* It stays inside the sidebar, its right edge on the list's. */
  const opened = $('#overlays .menu');
  if (opened) opened.style.left = `${$('#sidebar').getBoundingClientRect().right - 228}px`;
}
Object.assign(A, {
  sideToggle: () => { S.sb = S.sb === 'off' ? '' : 'off'; render(); },
  userMenu: (el) => userMenu(el && el.getBoundingClientRect ? el : $('#corner .avatar')),
  listFilter: (el) => listFilterMenu(el && el.getBoundingClientRect ? el : $('[data-a="listFilter"]')),
});

document.addEventListener('input', (event) => { if (event.target.id === 'pkSearch') $('#pkList').innerHTML = pickerHTML(event.target.value, S.p); });
document.addEventListener('keydown', (event) => {
  if (event.target.id !== 'pkSearch' || event.key !== 'Enter') return;
  event.preventDefault();
  const first = $('#pkList [data-a]');
  if (first) first.click();
}, true);
