/* ── Widgets, in the settings: every widget you have in one place. Opened from a board being edited,
      it acts on that board: what is on it, what is hidden from it, what could be added, and a new one described
      in a sentence. Nothing is hidden under the board. ── */
const libBoards = () => [['home', 'today', 'Home · Board'], ['home', 'money', 'Home · Money'], ...P.filter((x) => !x.quiet && !x.settled && x.id !== 'system').map((x) => [x.id, 'today', `${x.name} · Board`])];
const libTarget = () => S.libFor || [scopeNow(), boardNow(scopeNow())];
const libName = ([scope, board]) => (libBoards().find(([s, b]) => s === scope && b === board) || [0, 0, 'This board'])[2];
const shownOn = (id) => libBoards().filter(([scope, board]) => boardList(scope, board).includes(id)).map((x) => x[2]);
function libRow(id, place) {
  const w = WIDGETS[id], [scope, board] = libTarget(), on = shownOn(id);
  const where = on.length ? `On ${on.slice(0, 2).join(', ')}${on.length > 2 ? ` and ${on.length - 2} more` : ''}` : 'On no board';
  const made = w.builtin ? 'Built into Echo' : w.src === 'Being built' ? 'A thread is building it' : 'Built for you';
  const size = place === 'on' ? `<span class="lib-size">${SIZE_NAMES[sizeOf(scope, id, id)]}</span>` : '';
  const broken = w.broken && !S.fixed ? `${settingState('bad', 'Sign-in expired')}<button class="btn sm" data-a="reconnect:sentry">Sign in again</button>` : '';
  const act = place === 'on' ? `<button class="btn sm" data-a="libHide:${id}">${w.builtin ? `${ic('eyeOff')}Hide` : `${ic('x')}Remove`}</button>`
    : `<button class="btn sm" data-a="libAdd:${id}">${ic('plus')}${place === 'hidden' ? 'Add back' : 'Add'}</button>`;
  const change = w.builtin || w.src === 'Being built' ? '' : `<button class="btn sm" data-a="editWidget:${id}">${ic('pen')}Edit</button>`;
  return settingRow(`<span class="st-name">${ic(w.icon)}${esc(w.title)}</span>`, `${esc(w.about || w.src)}. ${made} · ${esc(where)}`, `${broken}${size}${change}${act}`);
}
function libList() {
  const target = libTarget(), [scope, board] = target, name = libName(target), q = (S.libQ || '').trim().toLowerCase(), f = S.libF || 'all';
  const list = boardList(scope, board), hidden = hiddenOf(scope, board);
  const match = (id) => { const w = WIDGETS[id]; return !q || `${w.title} ${w.about || ''} ${w.src}`.toLowerCase().includes(q); };
  const rest = Object.entries(WIDGETS).filter(([id, w]) => !list.includes(id) && !hidden.includes(id) && fitsScope(w, scope)).map(([id]) => id);
  const groups = [
    ['on', `On ${name}`, list], ['hidden', `Hidden from ${name}`, hidden],
    ['built', 'More built into Echo', rest.filter((id) => WIDGETS[id].builtin)], ['yours', 'Built for you', rest.filter((id) => !WIDGETS[id].builtin)],
  ].filter(([key]) => f === 'all' || f === key || (f === 'more' && (key === 'built' || key === 'yours'))).map(([key, title, ids]) => [key, title, ids.filter(match)]).filter(([, , ids]) => ids.length);
  return groups.map(([key, title, ids]) => settingGroup(`${title}<b class="lib-n">${ids.length}</b>`, ids.map((id) => libRow(id, key)))).join('')
    || `<p class="lib-none">${q ? `No widget is called “${esc(S.libQ.trim())}”.` : 'Nothing here.'}</p>`;
}
function widgetsSection() {
  const target = libTarget(), [scope, board] = target, f = S.libF || 'all';
  const list = boardList(scope, board), hidden = hiddenOf(scope, board);
  const n = { all: Object.keys(WIDGETS).length, on: list.length, hidden: hidden.length, more: Object.entries(WIDGETS).filter(([id, w]) => !list.includes(id) && !hidden.includes(id) && fitsScope(w, scope)).length };
  const filters = [['all', 'All'], ['on', 'On this board'], ['hidden', 'Hidden'], ['more', 'Not on it']];
  return `<div class="lib-top"><label class="st-search lib-q">${ic('search')}<input id="libSearch" value="${esc(S.libQ || '')}" placeholder="Find a widget" autocomplete="off" aria-label="Find a widget"></label>
      <span class="st-seg">${filters.map(([key, label]) => `<button class="${f === key ? 'on' : ''}" data-a="libF:${key}">${label}<b>${n[key]}</b></button>`).join('')}</span>
      <span class="grow"></span><span class="lib-for">For</span><button class="st-sel sm" data-a="libBoardMenu">${esc(libName(target))}${ic('down')}</button></div>
    <div id="libList">${libList()}</div>
    ${settingGroup('A new one', [`<form class="lib-new" data-form="widget"><div class="d-input">${ic('sparkles')}<input id="widgetAsk" placeholder="Describe it: open issues labelled urgent in lantern" autocomplete="off" aria-label="Describe a widget"><button class="btn primary sm">Build it</button></div></form>`])}`;
}
document.addEventListener('input', (event) => { if (event.target.id === 'libSearch') { S.libQ = event.target.value; $('#libList').innerHTML = libList(); } });

Object.assign(A, {
  openWidgets: () => { const scope = scopeNow(); S.libFor = [scope, boardNow(scope)]; S.libF = 'all'; S.libQ = ''; openSetup('widgets'); },
  libF: (el, f) => { S.libF = f; render(); },
  libBoardMenu: (el) => stPick(el, libBoards().map((x) => x[2]), libName(libTarget()), (name) => { const [scope, board] = libBoards().find((x) => x[2] === name); S.libFor = [scope, board]; render(); }),
  libAdd: (el, id) => {
    const target = libTarget(), list = boardList(...target), hidden = hiddenOf(...target), h = hidden.indexOf(id);
    if (h >= 0) hidden.splice(h, 1);
    if (!list.includes(id)) list.push(id);
    render();
    toast(`<b>Added to ${esc(libName(target))}</b> <span>${esc(WIDGETS[id].title)}, at the end of the board.</span>`, [['Undo', () => { list.splice(list.indexOf(id), 1); if (h >= 0) hidden.splice(h, 0, id); render(); }]]);
  },
  libHide: (el, id) => {
    const target = libTarget(), list = boardList(...target), hidden = hiddenOf(...target), at = list.indexOf(id), w = WIDGETS[id];
    list.splice(at, 1);
    if (w.builtin) hidden.push(id);
    render();
    toast(`<b>${w.builtin ? 'Hidden' : 'Removed'}</b> <span>${esc(w.title)}, from ${esc(libName(target))}.</span>`, [['Undo', () => { if (w.builtin) hidden.splice(hidden.indexOf(id), 1); list.splice(at, 0, id); render(); }]]);
  },
});
