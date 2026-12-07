/* ── Today and the board are one page. Today is the first board of Home and of every project; what Today
      shows are widgets built into Echo, which can be moved, resized, hidden and added back. ── */
const BOARDS = { home: [['today', 'Board'], ['money', 'Money']] };
const boardsOf = (scope) => BOARDS[scope] || (BOARDS[scope] = [['today', 'Board']]);
const boardNow = (scope) => (boardsOf(scope).some(([id]) => id === S.board) ? S.board : 'today');

/* The pieces of Today, each a widget. `scopes` says where it makes sense: Home, a project, or both. */
const tsecBody = (rows, none) => (rows.length ? `<ul class="tls">${rows.join('')}</ul>` : `<p class="tl-none">${none}</p>`);
const BUILT_IN = {
  brief: { title: 'Brief', icon: 'sun', size: 'xl', scopes: 'both', bare: true, about: 'What waits, what landed, and where to start', body: (scope) => {
    const p = scope === 'home' ? null : proj(scope);
    const [a, b] = briefLine(scope), items = openItems(scope);
    return `<header class="td-head"><div class="td-kick">${eyeMark('sm', S.talk)}<span>${p ? `${esc(p.name)} · ` : ''}${NOW.day}, ${NOW.time}</span>${p ? '' : `<i>·</i><span>You were away ${NOW.away}</span>`}</div>
      <h1>${esc(a)} <span>${esc(b)}</span></h1>
      <div class="td-act">${items.length ? `<button class="btn primary" data-a="openItem:${items[0].id}">${items.length === 1 ? 'See what waits' : 'Start with the first'}<kbd>Enter</kbd></button>` : ''}<button class="btn" data-a="newThread">${ic('pen')}Ask for something new</button></div></header>`;
  } },
  byproject: { title: 'By project', icon: 'grid', size: 'xl', scopes: 'home', about: 'Each project in one line: what waits, what works, its goal', body: () => {
    const rows = P.filter((x) => !x.quiet).map((x) => {
      const n = openItems(x.id).length, w = working(x.id).length, l = landed(x.id).length, g = leadGoal(x);
      return `<tr data-a="openProject:${x.id}"><td><span class="tdp">${mono(x)}<b>${esc(x.name)}</b></span></td><td>${n ? `<span class="st t-amber">${n} ${n === 1 ? 'waits' : 'wait'}</span>` : '<span class="t-muted">—</span>'}</td><td>${w ? (paused() ? `<span class="st t-amber">${ic('pause')}${w} paused</span>` : `<span class="st t-sky">${ic('loader', 'spin')}${w} working</span>`) : '<span class="t-muted">—</span>'}</td><td>${l ? `${l} landed` : '<span class="t-muted">—</span>'}</td><td>${g ? `<span class="tdp">${g.standing ? '' : goalMeter(g)}<span class="trunc">${g.standing ? 'Standing loop' : `${doneOf(g)} of ${g.criteria.length}`} · ${esc(g.name)}</span></span>` : '<span class="t-muted">No goal</span>'}</td></tr>`;
    }).join('');
    return `<table class="cmp brief-t"><thead><tr><th>Project</th><th>Actions</th><th>In progress</th><th>Landed</th><th>Goal</th></tr></thead><tbody>${rows}</tbody></table>`;
  } },
  goals: { title: 'Goals', icon: 'target', size: 'xl', scopes: 'project', about: 'Every goal, how far it is, and its loop', body: (scope) => {
    const p = proj(scope);
    return p.goals.length ? `<div class="glines">${p.goals.map((g) => goalLine(p, g)).join('')}</div>` : '<div class="empty-box"><b>No goal yet</b><p>A goal is a sentence and the checks that prove it is done.</p><button class="btn sm primary" data-a="newGoal">Write a goal</button></div>';
  } },
  landed: { title: 'Landed', icon: 'check', size: 'l', scopes: 'both', about: 'What landed since you last looked, by you or within your rules', count: (scope) => landed(scope).length, body: (scope) => tsecBody(landed(scope).map((l) => landLine(l, scope)), 'Nothing landed yet.') },
  running: { title: 'In progress', icon: 'loader', size: 'l', scopes: 'both', about: 'Every thread that works or waits on other work', count: (scope) => working(scope).length + waiting(scope).length, body: (scope) => tsecBody([...working(scope), ...waiting(scope)].map((x) => runLine(x, scope)), 'Nothing is running.') },
  decided: { title: 'Decided for you', icon: 'sparkles', size: 'l', scopes: 'both', about: 'Small calls made without asking, each one undoable', count: (scope) => decided(scope).length, body: (scope) => tsecBody(decided(scope).map((d) => decLine(d, scope)), 'Nothing was decided for you today.') },
  next: { title: 'Coming up', icon: 'flag', size: 'l', scopes: 'home', about: 'Dates and loops of the next days', body: () => `<ul class="next">${NOW.next.map(([when, what]) => `<li><b>${when}</b><span>${what}</span></li>`).join('')}</ul>` },
  places: { title: 'Where it works', icon: 'box', size: 's', scopes: 'project', about: 'Its repositories or folder, its machines and connections', body: (scope) => {
    const p = proj(scope);
    const rows = (p.kind === 'code' ? p.repos.map((r) => `<li>${ic('box')}<code>${esc(r.name)}</code></li>`).join('') : `<li>${ic('folder')}<code>${esc(p.folder)}</code></li>`)
      + p.machines.map((m) => `<li>${ic(machine(m).icon)}<span>${esc(machine(m).name)}</span><small>${machine(m).always ? 'always on' : 'while awake'}</small></li>`).join('')
      + p.connections.map((c) => { const x = CONNECTIONS.find((k) => k.id === c); return x ? `<li>${ic(x.icon)}<span>${esc(x.name)}</span>${x.state === 'error' ? '<small class="t-red">sign in again</small>' : ''}</li>` : ''; }).join('');
    return `<ul class="places-l">${rows}</ul>`;
  } },
  rules: { title: 'Rules', icon: 'sliders', size: 's', scopes: 'project', about: 'How far the orchestrator goes by itself here', body: (scope) => {
    const p = proj(scope), landing = ruleOn(p, 'landing', 'ask');
    const learned = ((S.learned || {})[p.id] || []).length;
    const how = { ask: 'Asks first', review: 'After a second review', alone: 'By itself' }[landing] || 'Asks first';
    return `<ul class="kv"><li><span>Landing</span><b>${how}</b></li><li><span>Money, mail, deleting</span><b>Always asks</b></li><li><span>Learned from you</span><b>${learned || 'None yet'}</b></li></ul><button class="btn sm" data-a="tab:rules">${ic('sliders')}Change the rules</button>`;
  } },
};
Object.entries(BUILT_IN).forEach(([id, w]) => { WIDGETS[id] = { ...w, src: '', builtin: true }; });
const fitsScope = (w, scope) => !w.builtin || w.scopes === 'both' || (w.scopes === 'home') === (scope === 'home');

const BOARD = {
  'home:today': ['brief', 'byproject', 'landed', 'running', 'decided', 'next', 'prs', 'calendar', 'ci', 'usage', 'dates', 'mail', 'sentry', 'radio'], 'home:money': ['cash', 'invoices', 'vat', 'lines'],
};
const PROJECT_WIDGETS = { loftline: ['prs', 'hosts', 'ci', 'frame', 'sentry'], lantern: ['issues', 'ci', 'usage'], banter: ['store', 'ci', 'prs'], books: ['cash', 'invoices', 'vat', 'lines'], mail: ['calendar', 'mail', 'dates'], trip: ['fare', 'countdown', 'calendar'] };
const HIDDEN = {};
const SIZES = {};
const boardKey = (scope, id) => `${scope}:${id}`;
const boardList = (scope, id) => {
  const key = boardKey(scope, id);
  if (!BOARD[key]) BOARD[key] = scope !== 'home' && id === 'today' ? ['brief', 'goals', 'landed', 'decided', 'places', 'rules', ...(PROJECT_WIDGETS[scope] || [])] : [];
  return BOARD[key];
};
const hiddenOf = (scope, id) => (HIDDEN[boardKey(scope, id)] || (HIDDEN[boardKey(scope, id)] = []));
const sizeOf = (scope, id, w) => SIZES[`${boardKey(scope, boardNow(scope))}:${id}`] || WIDGETS[w].size;
const SIZE_NAMES = { s: 'Small', m: 'Small', l: 'Wide', xl: 'Full width' };

const SIZE_ORDER = ['s', 'l', 'xl'];
const SIZE_SHORT = { s: 'Small', l: 'Wide', xl: 'Full' };
/* While editing, a widget's own bar: its three sizes, then Hide for a widget built into Echo, which can be added
   back, or Remove for one of yours. */
function widgetBar(id, w, size) {
  const now = size === 'm' ? 's' : size;
  const sizes = SIZE_ORDER.map((k) => `<button class="${now === k ? 'on' : ''}" data-a="setSize:${id}:${k}" aria-label="${SIZE_NAMES[k]}" aria-pressed="${now === k}">${SIZE_SHORT[k]}</button>`).join('');
  const [act, icon, label] = w.builtin ? ['hideWidget', 'eyeOff', 'Hide'] : ['removeWidget', 'x', 'Remove'];
  return `<div class="w-bar" role="toolbar" aria-label="${esc(w.title)}"><span class="w-seg" role="group" aria-label="Size">${sizes}</span><i></i><button class="w-away" data-a="${act}:${id}" data-tip="${label}" aria-label="${label}">${ic(icon)}</button></div>`;
}
/* At rest, a speaker shows on hover: the orchestrator sums the widget up, aloud and in the conversation. */
function sayButton(id, w, float = false) {
  const on = S.talk === 'speaking' && S.sayKey === `w:${id}`;
  return `<button class="tb w-say ${float ? 'float' : ''} ${on ? 'on' : ''}" data-a="sayWidget:${id}" data-tip="${on ? 'Stop' : 'Hear it summed up'}" aria-label="${on ? 'Stop' : `Hear ${esc(w.title)} summed up`}">${ic(on ? 'stop' : 'volume')}</button>`;
}
function widgetHTML(id, scope) {
  const w = WIDGETS[id];
  if (!w) return '';
  const size = sizeOf(scope, id, id), count = w.count ? w.count(scope) : 0, edit = S.edit;
  const head = `<header class="w-head">${ic(w.icon, w.icon === 'loader' && count && !paused() ? 'spin' : '')}<b>${esc(w.title)}</b>${count && !w.bare ? `<em class="w-count">${count}</em>` : ''}<span class="grow"></span>${edit ? '' : sayButton(id, w) + moreButton(id, w)}</header>`;
  const attrs = `data-w="${id}"${edit ? ` tabindex="0" aria-roledescription="widget" aria-label="${esc(w.title)}, ${SIZE_NAMES[size].toLowerCase()}. Space picks it up; Shift and an arrow change its size"` : ''}`;
  const tools = edit ? `<span class="w-tile" aria-hidden="true"></span>${widgetBar(id, w, size)}<span class="w-rz" aria-hidden="true"></span>` : '';
  if (w.bare) return `<article class="w w-${size} bare" ${attrs}>${edit ? '' : sayButton(id, w, true) + moreButton(id, w, true)}<div class="w-body">${w.body(scope)}</div>${tools}</article>`;
  return `<article class="w w-${size} ${w.builtin ? 'bi' : ''} ${w.broken && !S.fixed ? 'broken' : ''}" ${attrs}>${head}
    <div class="w-body">${w.broken && S.fixed ? `<div class="stat"><b>2</b><span>new errors in the last day</span></div><ul class="kv"><li><span>Resolved this week</span><b>11</b></li></ul>` : w.body(scope)}</div>${tools}</article>`;
}
function boardHTML(scope, id) {
  const list = boardList(scope, id);
  if (!list.length) return `<div class="board-empty">${ic('blocks')}<b>This board is empty</b><button class="btn sm primary" data-a="newWidget">${ic('layoutPlus')}Add a widget</button></div>`;
  return `<div class="board ${S.edit ? 'edit' : ''}">${list.map((w) => widgetHTML(w, scope)).join('')}</div>`;
}
function boardPageHTML(scope, id) {
  return `<div class="board-page">${boardHTML(scope, id)}</div>`;
}

/* The gallery: what Echo has built in, what you built before, and a new one described in a sentence. */
function widgetGallery() {
  const scope = scopeNow(), id = boardNow(scope), on = boardList(scope, id), off = hiddenOf(scope, id);
  const built = Object.entries(WIDGETS).filter(([, w]) => w.builtin && fitsScope(w, scope));
  const yours = Object.entries(WIDGETS).filter(([k, w]) => !w.builtin && !on.includes(k));
  const tile = ([k, w]) => `<button class="gal ${on.includes(k) ? 'on' : ''}" data-a="${on.includes(k) ? 'closeOverlays' : 'showWidget'}:${k}">${ic(w.icon)}<span><b>${esc(w.title)}</b><small>${esc(w.about || w.src)}</small></span><em>${on.includes(k) ? `${ic('check')}On the board` : off.includes(k) ? `${ic('plus')}Add back` : `${ic('plus')}Add`}</em></button>`;
  dialog(`<h2>Add a widget</h2>
    <h3 class="gal-h">Built into Echo</h3><div class="gals">${built.map(tile).join('')}</div>
    ${yours.length ? `<h3 class="gal-h">Built for you before</h3><div class="gals">${yours.slice(0, 6).map(tile).join('')}</div>` : ''}
    <h3 class="gal-h">A new one</h3><form data-form="widget"><div class="d-input">${ic('sparkles')}<input id="widgetAsk" placeholder="Open issues labelled urgent in lantern" autocomplete="off" aria-label="Widget"><button class="btn primary sm">Build it</button></div></form>`, 'wide');
}
