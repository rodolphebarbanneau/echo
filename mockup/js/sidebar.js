/* ── The sidebar. Its top is T3 Code's: the toggle, Echo as a plain link home, back and forward, then a row
      with Search and three buttons. Every item of the list is T3 Code's card: 78 px, three lines, or 60 when the
      third has nothing to say. What waits on you lies on a tile. Nothing sits in the bottom-left corner on its own,
      where a browser shows the address of a link. ── */
const goalMeter = (g, wide = false) => `<span class="gm ${wide ? 'wide' : ''}" style="--v:${Math.round((doneOf(g) / g.criteria.length) * 100)}%"><i></i></span>`;
const shownItem = (i) => (S.v === 'item' && S.key === `i:${i.id}`) || (S.v === 'thread' && S.p === i.p && i.t && S.t === i.t);

/* A group that folds. Actions, Goals, Threads and Idle start open, Snoozed and Settled closed, as in T3 Code. */
const isOpen = (key, fallback) => (key in S.open ? S.open[key] : fallback);
function foldSec(key, fallback, label, n, body, { extra = '', cls = '' } = {}) {
  if (!n) return '';
  const open = isOpen(key, fallback);
  return `<div class="sb-grp"><div class="sb-sec-row"><button class="sb-sec fold" data-a="fold:${key}:${fallback ? 1 : 0}">${ic(open ? 'down' : 'right')}<span>${label}</span><b>${n}</b></button>${extra}</div>${open ? `<ul class="rows ${cls}">${body}</ul>` : ''}</div>`;
}
/* A long group shows its first cards and a row that shows the rest, as T3 Code's Settled does. */
function capped(list, key, limit, draw) {
  const all = isOpen(`more:${key}`, false), shown = all ? list : list.slice(0, limit), rest = list.length - shown.length;
  return `${shown.map(draw).join('')}${rest > 0 ? `<li><button class="srow more" data-a="fold:more:${key}:0">${ic('down')}<span>Show ${rest} more</span></button></li>` : ''}`;
}
const agoMinutes = (ago) => String(ago).split(' ').reduce((sum, part) => sum + (parseFloat(part) || 0) * ({ m: 1, h: 60, d: 1440, w: 10080 }[part.slice(-1)] || 0), 0);
const byRecent = (a, b) => agoMinutes(a.ago) - agoMinutes(b.ago);

/* ── The card ── */
function card({ mark = '', where = '', state = '', title, titleEnd = '', run = false, meta = '', marks = '', open, sel = false, acts = '', tip = '', cls = '' }) {
  return `<li class="cli"><div class="card ${cls} ${sel ? 'sel' : ''}" role="button" tabindex="0" data-a="${open}" ${tip ? `data-tip="${esc(tip)}"` : ''}>
    <div class="c1">${mark}<span class="c-where">${where}</span><span class="c-state">${state}</span>${acts ? `<span class="c-acts">${acts}</span>` : ''}</div>
    <div class="c2"><span class="c-title ${run ? 'shimmer' : ''}">${esc(title)}</span>${titleEnd}</div>
    <div class="c3"><span class="c-meta">${meta}</span>${marks ? `<span class="c-marks">${marks}</span>` : ''}</div>
  </div></li>`;
}
const markIcon = (icon, tone = '') => `<i class="c-mk ${tone}">${ic(icon)}</i>`;
const waitIcon = '<svg class="ic" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="8" stroke="currentColor" stroke-width="2" stroke-dasharray="3.1 2.9"/></svg>';
const stateMark = (icon, label, tone) => `<span class="c-st ${tone}">${icon}<span>${esc(label)}</span></span>`;
const timeMark = (text) => `<span class="c-time">${esc(text)}</span>`;
const wakeMark = (when) => stateMark(ic('alarm'), when, 't-sky');
function threadStateMark(t) {
  const st = threadState(t);
  if (st.key === 'working') return stateMark(ic('loader', 'spin'), `Working ${t.elapsed ? `${t.elapsed}m` : t.ago}`, 't-sky');
  if (st.key === 'paused') return stateMark(ic('pause'), 'Paused', 't-amber');
  if (st.key === 'waiting') return stateMark(waitIcon, `Waiting ${t.ago}`, 't-muted');
  if (st.key === 'failed') return stateMark(ic('alert'), 'Failed', 't-red');
  return timeMark(t.ago);
}
/* Hovering trades the state for T3 Code's two controls: a clock that snoozes, and Settle. */
const snoozeControl = (kind, id) => `<button class="ca" data-a="rowSnooze:${kind}:${id}" data-tip="Snooze">${ic('alarm')}</button>`;
/* Nothing settles while it still runs or waits: Settle is drawn faint, and its tooltip says what holds it. */
const settleControl = (kind, id) => {
  const held = settleHold(kind, id);
  return `<button class="ca txt ${held ? 'held' : ''}" data-a="rowSettle:${kind}:${id}" ${held ? `aria-disabled="true" data-tip="${esc(`Can’t settle yet: ${held}.`)}"` : ''}>${ic('check')}Settle</button>`;
};
const setAsideActs = (kind, id) => `${snoozeControl(kind, id)}${settleControl(kind, id)}`;
const wakeActs = (action) => `<button class="ca txt" data-a="${action}">${ic('alarm')}Wake</button>`;
const unsettleActs = (action) => `<button class="ca txt" data-a="${action}">${ic('undo')}Unsettle</button>`;

/* The marks at the end of line three: the provider, the account, the change, and a cloud when it runs elsewhere. */
const ACCOUNT_BADGE = { ai: ['AI', 'var(--sky)'], io: ['IO', 'var(--violet)'], agent: ['AG', 'var(--indigo)'] };
const accountBadge = (id) => (ACCOUNT_BADGE[id] ? `<span class="c-badge" style="--k:${ACCOUNT_BADGE[id][1]}" data-tip="${esc(account(id).name)}">${ACCOUNT_BADGE[id][0]}</span>` : '');
const diffMark = (diff) => (diff ? `<span class="c-diff"><i class="add">+${diff[0]}</i><i class="del">−${diff[1]}</i></span>` : '');
const remoteMark = (id) => (id && id !== 'pc' ? `<span class="c-ic" data-tip="Runs on ${esc(machine(id).name)}">${ic('cloud')}</span>` : '');
const prMark = (pr) => (pr ? `<span class="c-pr">${ic('pr')}#${pr}</span>` : '');
const threadMarks = (t) => `${prMark(t.pr)}${t.model ? `<span class="c-prov" data-tip="${esc(t.model)}">${modelMark(t)}</span>` : ''}${accountBadge(t.acct)}${diffMark(t.diff)}${remoteMark(t.machine)}`;
function threadMeta(t) {
  if (t.branch) return `${ic('branch')}<span class="trunc">${esc(t.branch)}</span>`;
  if (t.file) return `${ic('file')}<span class="trunc">${esc(t.file)}</span>`;
  return `${ic(machine(t.machine).icon)}<span class="trunc">${esc(machine(t.machine).name)}</span>`;
}
const asksOf = (p) => openItems(p.id).length;
const needBadge = (n) => (n ? `<span class="c-badge asks" data-tip="${n} ${n === 1 ? 'waits' : 'wait'} on you">${ic('inbox')}${n}</span>` : '');

/* What waits on you: the kind of call and how long it has waited, the ask itself, and where it comes from. */
function needCard(i, scope) {
  const p = proj(i.p), g = goalOf(p, i.g), t = i.t ? threadOf(p, i.t) : null, k = KIND[i.kind];
  const [mark, where] = scope === 'home' ? [mono(p), esc(p.name)] : t ? threadWhere(p, t) : g ? [markIcon('target'), esc(g.name)] : [markIcon('sparkles'), 'The orchestrator'];
  const from = t ? `${ic('message')}<span class="trunc">${esc(t.title)}</span>` : scope === 'home' && g ? `${ic('target')}<span class="trunc">${esc(g.name)}</span>` : `${ic('sparkles')}<span class="trunc">From the orchestrator</span>`;
  const due = i.due ? `<span class="c-due">${ic('flag')}${esc(i.due)}</span>` : '';
  return card({ mark, where, state: i.snoozed ? wakeMark(i.snoozed) : stateMark(ic(k.icon), `${k.label} ${i.age}`, `t-${k.tone}`), title: i.ask, meta: from, marks: due, open: `openItem:${i.id}`, sel: shownItem(i), tip: i.ask, acts: i.snoozed ? wakeActs(`wake:${i.id}`) : '', cls: i.snoozed ? '' : 'tile' });
}
function needsBlock(scope) {
  const items = openItems(scope);
  /* No label and no fold: what waits on you leads the list, right under Search, as T3 Code's threads do. */
  return items.length ? `<section class="sb-grp sb-acts" aria-label="Actions"><ul class="rows tiles">${items.map((i) => needCard(i, scope)).join('')}</ul></section>` : '';
}

/* A project is a card like a thread's, and opens its board. Its last line is how far its goal has come, on the
   left, and a square for each open thread in the colour of what it is doing, on the right, then one for each thing
   landed today. No title of a goal or a thread: their names are in the tooltips. */
function projectPulse(p) {
  const open = p.threads.filter((t) => !t.landed && !t.snoozed);
  const asked = new Set(openItems(p.id).filter((i) => i.t).map((i) => i.t));
  const count = (st) => open.filter((t) => t.st === st && !asked.has(t.id)).length;
  return { open, asked, working: count('working'), waiting: count('waiting'), failed: count('failed'), asks: asksOf(p), landed: LANDED.filter((l) => l.p === p.id).length, g: leadGoal(p) };
}
/* What keeps a project or a thread from settling: a thread at work or paused, one waiting, an ask waiting on you. */
function settleHold(kind, id) {
  const and = (parts) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] || '');
  if (kind === 'p') {
    const n = projectPulse(proj(id));
    return and([
      n.working && `${word(n.working, 'thread')} ${paused() ? (n.working === 1 ? 'is paused' : 'are paused') : n.working === 1 ? 'works' : 'work'}`,
      n.waiting && `${n.waiting} ${n.waiting === 1 ? 'is' : 'are'} waiting`,
      n.asks && `${n.asks} ${n.asks === 1 ? 'waits' : 'wait'} on you`].filter(Boolean));
  }
  const [pid, tid] = id.split('.'), t = rowTarget(kind, id).obj;
  if (pid !== 'loose' && openItems(pid).some((i) => i.t === tid)) return 'it waits on you';
  if (t.st === 'working') return paused() ? 'it is paused' : 'it is working';
  return t.st === 'waiting' ? 'it is waiting' : '';
}
function projectState(p, n) {
  if (n.working) return paused() ? stateMark(ic('pause'), 'Paused', 't-amber') : stateMark(ic('loader', 'spin'), `${n.working} working`, 't-sky');
  if (n.failed) return stateMark(ic('alert'), `${n.failed} failed`, 't-red');
  if (n.waiting) return stateMark(waitIcon, `${n.waiting} waiting`, 't-muted');
  return timeMark(p.ago);
}
const goalBar = (g, cls = '') => (g && !g.standing ? `<span class="c-goal ${cls}" data-tip="${esc(g.name)}">${goalMeter(g)}<span class="c-frac">${doneOf(g)}/${g.criteria.length}</span></span>` : '');
const whereOf = (p) => (p.kind === 'code' ? `${word(p.repos.length, 'repo')} · ${p.machines.map((m) => machine(m).name).join(', ')}` : esc(p.folder || ''));
function threadSquares(n) {
  const state = (t) => (n.asked.has(t.id) ? ['ask', 'Waits on you'] : t.st === 'working' ? (paused() ? ['paused', 'Paused'] : ['run', 'Working']) : t.st === 'waiting' ? ['wait', 'Waiting'] : t.st === 'failed' ? ['bad', 'Failed'] : ['idle', 'Idle']);
  const shown = n.open.slice(0, 14).map((t) => { const [cls, label] = state(t); return `<i class="sq ${cls}" data-tip="${esc(t.title)} · ${label}"></i>`; }).join('');
  const landed = n.landed ? `<i class="sq-sep"></i>${Array.from({ length: Math.min(n.landed, 6) }, () => '<i class="sq done" data-tip="Landed today"></i>').join('')}` : '';
  return shown || landed ? `<span class="sqs">${shown}${landed}</span>` : '';
}
function projectCard(p, { state = '', acts = setAsideActs('p', p.id), cls = '' } = {}) {
  const n = projectPulse(p);
  const progress = n.g && !n.g.standing ? goalBar(n.g, 'lead') : n.g ? `<span class="c-ic" data-tip="${esc(n.g.name)} · kept true">${ic('loop')}</span>` : '';
  const squares = threadSquares(n);
  return card({ mark: mono(p), where: whereOf(p), state: state || projectState(p, n), title: p.name, titleEnd: needBadge(n.asks), meta: progress, marks: squares, open: `openProject:${p.id}`, acts, cls: `${cls} pc-squares ${progress || squares ? '' : 'short'}` });
}

function looseCard(t, { state = '', acts = setAsideActs('t', `loose.${t.id}`), cls = '' } = {}) {
  const run = t.st === 'working' && !paused() && !state;
  return card({ mark: markIcon('message'), where: 'No project', state: state || threadStateMark(t), title: t.title, run, meta: threadMeta(t), marks: threadMarks(t), open: `openLoose:${t.id}`, sel: S.v === 'thread' && !S.p && S.t === t.id, tip: run ? stepOf(t) : '', acts, cls });
}
/* A thread belongs to its project, never to a goal: its first line says where it works, its repository or the
   project's folder. */
const threadWhere = (p, t) => (t.repo ? [markIcon('box'), esc(t.repo)] : [markIcon('folder'), esc((p.folder || p.name).split('/').pop())]);
function threadCard(p, t, { state = '', acts = setAsideActs('t', `${p.id}.${t.id}`), cls = '' } = {}) {
  const run = t.st === 'working' && !paused() && !state;
  const [mark, where] = threadWhere(p, t);
  const tip = run ? stepOf(t) : t.st === 'waiting' ? t.waits || '' : '';
  return card({ mark, where, state: state || threadStateMark(t), title: t.title, run, meta: threadMeta(t), marks: threadMarks(t), open: `openThread:${p.id}:${t.id}`, sel: S.v === 'thread' && S.p === p.id && S.t === t.id, tip, acts, cls });
}
/* A goal is two lines: its kind with its progress at the right, then its name. When it was last checked is in its tooltip. */
function goalCard(p, g) {
  const asks = openItems(p.id).filter((i) => i.g === g.id).length, checked = lastCheck(g);
  const loops = g.loop && g.loop.on, where = loops ? 'Loop' : g.standing ? 'Standing goal' : 'Goal';
  const state = g.standing ? `<span class="c-goal">${ic('loop')}<span class="c-frac">Kept true</span></span>` : `<span class="c-goal">${goalMeter(g)}<span class="c-frac">${doneOf(g)} of ${g.criteria.length}</span></span>`;
  return card({ mark: markIcon(g.loop && g.loop.on ? 'loop' : 'target'), where, state, title: g.name, titleEnd: needBadge(asks), open: `openGoal:${p.id}:${g.id}`, sel: S.v === 'goal' && S.g === g.id, tip: `${g.name}${loops ? `. Loops ${g.loop.every}` : ''}${checked ? `. Checked ${checked[0]}` : ''}`, cls: 'tile short' });
}

/* Home: what waits, then projects and threads with no project, by what they are doing. */
const isActive = (p) => asksOf(p) > 0 || p.threads.some((t) => !t.landed && !t.snoozed && ['working', 'waiting', 'failed'].includes(t.st));
const looseOpen = (t) => !t.landed && !t.snoozed;
function homeList() {
  if (!P.length) return '<p class="side-empty">No project yet.</p>';
  const shown = P.filter((p) => !p.snoozed && !p.settled);
  const active = shown.filter(isActive).sort(byRecent), idle = shown.filter((p) => !isActive(p)).sort(byRecent);
  const looseActive = LOOSE.filter((t) => looseOpen(t) && ['working', 'waiting', 'failed'].includes(t.st)), looseIdle = LOOSE.filter((t) => looseOpen(t) && !looseActive.includes(t));
  const snoozed = [
    ...snoozedItems('home').map((i) => needCard(i, 'home')),
    ...P.filter((p) => p.snoozed && !p.settled).map((p) => projectCard(p, { state: wakeMark(p.snoozed), acts: wakeActs(`rowWake:p:${p.id}`) })),
    ...LOOSE.filter((t) => t.snoozed).map((t) => looseCard(t, { state: wakeMark(t.snoozed), acts: wakeActs(`rowWake:t:loose.${t.id}`) })),
  ];
  const settled = [
    ...P.filter((p) => p.settled).map((p) => projectCard(p, { state: timeMark(p.settled), acts: unsettleActs(`rowUnsettle:p:${p.id}`), cls: 'settled' })),
    ...LOOSE.filter((t) => t.landed).map((t) => looseCard(t, { state: timeMark(t.ago), acts: unsettleActs(`rowUnsettle:t:loose.${t.id}`), cls: 'settled' })),
  ];
  const add = `<button class="sec-add" data-a="newProject" data-tip="New project">${ic('plus')}</button>`;
  return `${needsBlock('home')}
    ${foldSec('thr:home', true, 'Threads', active.length + looseActive.length, `${active.map((p) => projectCard(p)).join('')}${looseActive.map((t) => looseCard(t)).join('')}`, { extra: add })}
    ${foldSec('idl:home', true, 'Idle', idle.length + looseIdle.length, capped([...idle.map((p) => () => projectCard(p)), ...looseIdle.map((t) => () => looseCard(t))], 'idl:home', 8, (draw) => draw()))}
    ${foldSec('snz:home', false, 'Snoozed', snoozed.length, snoozed.join(''))}
    ${foldSec('set:home', false, 'Settled', settled.length, settled.join(''))}`;
}

/* A project: what waits, its goals, then its threads by what they are doing. A thread whose ask is above is not listed again. */
function projectList(p) {
  const asked = new Set([...openItems(p.id), ...snoozedItems(p.id)].filter((i) => i.t).map((i) => i.t));
  const open = p.threads.filter((t) => !t.landed && !t.snoozed && !asked.has(t.id));
  const active = open.filter((t) => ['working', 'waiting', 'failed'].includes(t.st)), idle = open.filter((t) => !active.includes(t));
  const snoozed = [
    ...snoozedItems(p.id).map((i) => needCard(i, p.id)),
    ...p.threads.filter((t) => t.snoozed && !t.landed).map((t) => threadCard(p, t, { state: wakeMark(t.snoozed), acts: wakeActs(`rowWake:t:${p.id}.${t.id}`) })),
  ];
  const settled = p.threads.filter((t) => t.landed);
  if (!p.threads.length && !p.goals.length && !openItems(p.id).length) return '<p class="side-empty">No thread yet.</p>';
  return `${needsBlock(p.id)}
    ${foldSec(`gol:${p.id}`, true, 'Goals', p.goals.length, p.goals.map((g) => goalCard(p, g)).join(''), { extra: `<button class="sec-add" data-a="newGoal" data-tip="New goal">${ic('plus')}</button>`, cls: 'tiles' })}
    ${foldSec(`thr:${p.id}`, true, 'Threads', active.length, active.map((t) => threadCard(p, t)).join(''))}
    ${foldSec(`idl:${p.id}`, true, 'Idle', idle.length, capped(idle, `idl:${p.id}`, 8, (t) => threadCard(p, t)))}
    ${foldSec(`snz:${p.id}`, false, 'Snoozed', snoozed.length, snoozed.join(''))}
    ${foldSec(`set:${p.id}`, false, 'Settled', settled.length, capped(settled, `set:${p.id}`, 10, (t) => threadCard(p, t, { state: timeMark(t.ago), acts: unsettleActs(`rowUnsettle:t:${p.id}.${t.id}`), cls: 'settled' })))}`;
}

/* The selector: one button with the chevrons inside. It opens the project's own pages, then every
   other project. */
function projectHead(p) {
  return `<button class="sb-proj" data-a="projectMenu" data-tip="${esc(p.name)}’s pages, and other projects">${mono(p, 'big')}<span><b>${esc(p.name)}</b><small class="trunc">${whereOf(p)}</small></span>${ic('chevrons')}</button>`;
}
/* Your mark, at the window's top-right corner: a square on it carries the worst news of what the work runs on. */
function avatar(place) {
  const f = footState();
  const mark = f.issues.length ? `<i class="amk ${f.worst}"></i>` : '';
  const tip = f.issues.length ? `You and the settings · ${f.issues.map((x) => x.text).join(' · ')}` : 'You and the settings';
  return `<button class="avatar ${place}" data-a="userMenu:${place}" data-tip="${esc(tip)}">${WHO.initial}${mark}</button>`;
}
/* T3 Code's top: the toggle, the name that goes home, back and forward. */
function sideTop(p) {
  const elsewhere = p ? openItems('home').length - openItems(p.id).length : 0;
  const homeTip = `Home${elsewhere > 0 ? ` · ${elsewhere} more ${elsewhere === 1 ? 'waits' : 'wait'} on you` : ''}`;
  return `<div class="sb-top t3">
      <button class="tb" data-a="sideToggle" data-tip="Hide the sidebar  Ctrl B">${ic('panelLeft')}</button>
      <a class="sb-home" data-a="goHome" data-tip="${homeTip}">${eyeMark('sm')}<b>Echo</b>${elsewhere > 0 ? `<em>${elsewhere}</em>` : ''}</a>
      <button class="tb hist" data-a="histBack" data-tip="Back  Alt ←" ${PAST.length ? '' : 'disabled'}>${ic('arrowLeft')}</button><button class="tb hist" data-a="histForward" data-tip="Forward  Alt →" ${FUTURE.length ? '' : 'disabled'}>${ic('arrowRight')}</button></div>`;
}
/* Search and its three buttons; inside a project, under its selector. */
const findRow = () => `<div class="sb-find-row"><button class="sb-find" data-a="palette">${ic('search')}<span>Search</span><kbd>Ctrl K</kbd></button>
      <button class="tb" data-a="listFilter" data-tip="Sort and show">${ic('filter')}</button><button class="tb" data-a="newProject" data-tip="New project">${ic('folderPlus')}</button><button class="tb" data-a="newThread" data-tip="New thread  /">${ic('pen')}</button></div>`;
/* With the sidebar hidden, the page's top starts with its toggle alone. */
const pageLead = () => (S.sb === 'off' ? `<div class="hd-lead"><button class="tb" data-a="sideToggle" data-tip="Show the sidebar  Ctrl B">${ic('panelLeft')}</button></div>` : '');

/* What the work runs on, and what of it needs fixing: it marks your mark and fills your menu's To fix. */
function footState() {
  const online = MACHINES.filter((m) => m.state === 'online').length;
  const live = ACCOUNTS.filter((a) => !a.out), full = live.filter((a) => a.session >= 100).length;
  const broken = CONNECTIONS.filter((c) => c.state === 'error'), expiring = CONNECTIONS.filter((c) => c.state === 'expiring');
  const issues = [];
  if (online < MACHINES.length) issues.push({ tone: 'bad', icon: 'server', text: `${word(MACHINES.length - online, 'machine')} offline`, go: 'openFleet:machines' });
  if (broken.length) issues.push({ tone: 'bad', icon: 'plug', text: `${broken[0].name} is disconnected`, go: 'openFleet:connections' });
  if (paused()) issues.push({ tone: 'warn', icon: 'gauge', text: 'Every account is at its limit', go: 'openFleet:accounts' });
  else if (full) issues.push({ tone: 'warn', icon: 'gauge', text: `${word(full, 'account')} at its limit`, go: 'openFleet:accounts' });
  if (expiring.length) issues.push({ tone: 'warn', icon: 'plug', text: `${expiring[0].name} expires soon`, go: 'openFleet:connections' });
  const tone = (icon) => (issues.find((x) => x.icon === icon) || {}).tone || '';
  return { online, live, full, broken, expiring, issues, tone, worst: issues.some((x) => x.tone === 'bad') ? 'bad' : issues.length ? 'warn' : 'ok' };
}

/* A list fades where it runs under what is above or below it, and only there. */
function fadeEdges(box) {
  if (!box) return;
  box.classList.toggle('fade-t', box.scrollTop > 1);
  box.classList.toggle('fade-b', box.scrollTop + box.clientHeight < box.scrollHeight - 1);
}
document.addEventListener('scroll', (event) => { const list = event.target; if (list.classList && (list.classList.contains('sb-scroll') || list.classList.contains('pk-list'))) fadeEdges(list); }, true);

function renderSidebar() {
  const p = S.p ? proj(S.p) : null;
  const node = $('#sidebar'), scope = p ? p.id : 'home';
  node.classList.toggle('off', S.sb === 'off');
  const fresh = node.dataset.scope !== scope;
  const old = $('.sb-scroll', node), top = old ? old.scrollTop : 0;
  node.dataset.scope = scope;
  if (!setHTML(node, `${sideTop(p)}${p ? projectHead(p) : ''}${findRow()}<div class="sb-scroll ${fresh ? 'slide-in' : ''}">${p ? projectList(p) : homeList()}</div>`)) { fadeEdges($('.sb-scroll', node)); return; }
  const now = $('.sb-scroll', node);
  if (now && !fresh) now.scrollTop = top;
  fadeEdges(now);
}
