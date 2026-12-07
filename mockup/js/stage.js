/* ── The stage: the one place that shows what is selected in the sidebar. Its header says where you are;
      the board is the page a list opens on when nothing waits. ── */

/* The assistant's eye, small: the ring, the pupil and the triangle of Echo's own drawing (packages/ui-web, presence/eye). */
const eyeMark = (cls = '', mood = '') => (cls ? `<svg class="eye logo ${cls} ${mood}" viewBox="17 17 86 86" fill="none" aria-hidden="true"><path class="l-sight" d="M20 100L100 20"/><path class="l-ring" d="M95.85 42.25A40 40 0 1 1 77.75 24.15"/><rect class="l-body" x="80.28" y="23.72" width="16" height="16"/><path class="e-wedge" d="M60 44h16v16H60Z"/><circle class="e-pupil" cx="60" cy="60" r="18"/></svg>` : eyeLine(mood));
const eyeLine = (mood) => `<svg class="eye  ${mood}" viewBox="21 21 108 108" fill="none" aria-hidden="true"><circle class="e-pupil" cx="75" cy="75" r="11"/><path class="e-wedge" d="M75 75L75 28L122 75Z"/><circle class="e-ring" cx="75" cy="75" r="50"/></svg>`;

/* Where the open page sits: project, then its goal or its thread, side by side under it, then what is open.
   Each step but the last can be pressed. */
function pathHTML(p, g, t, last = '') {
  const parts = [];
  if (p && p.id !== 'system') parts.push(`<button class="crumb-link" data-a="openProject:${p.id}">${mono(p)}<span>${esc(p.name)}</span></button>`);
  if (p && p.id === 'system') parts.push(`<button class="crumb-link" data-a="openFleet:accounts">${ic('gauge')}<span>Accounts and limits</span></button>`);
  if (g) parts.push(`<button class="crumb-link trunc" data-a="openGoal:${p.id}:${g.id}"><span class="trunc">${esc(g.name)}</span></button>`);
  if (t) parts.push(`<button class="crumb-link trunc" data-a="openThread:${p.id}:${t.id}" data-tip="Open the thread  O"><span class="trunc">${esc(t.title)}</span></button>`);
  if (last) parts.push(`<span class="crumb-now trunc"><span class="trunc">${last}</span></span>`);
  return `<div class="crumb">${parts.join('<i>/</i>')}</div>`;
}
const title = (icon, text, sub = '') => `<h2 class="sh-title">${ic(icon)}${text}</h2>${sub ? `<span class="sh-sub trunc">${sub}</span>` : ''}`;

function renderHeader() {
  const p = S.p ? proj(S.p) : null;
  const scope = scopeNow();
  let left = '', right = '';
  if (!P.length && isRoot()) left = title('sparkles', 'Welcome');
  else if (isRoot()) {
    /* Home and a project open on their board, its first tab. The list says where you are, so the top names no place;
       with the list hidden, a project's name leads it. */
    const boards = boardsOf(scope), on = S.tab === 'board' ? boardNow(scope) : null;
    const tabs = `<div class="screens">${boards.map(([id, name]) => boardNameHTML(scope, id, name, on === id, `board:${id}`)).join('')}<button class="add" data-a="newBoard" data-tip="New board">${ic('plus')}</button></div>`;
    left = (p && S.sb === 'off' ? `<h2 class="sh-title">${mono(p)}${esc(p.name)}</h2>` : '') + tabs;
    if (S.tab === 'rules') left = `<h2 class="sh-title">${mono(p)}${esc(p.name)}</h2><div class="screens"><button data-a="board:today">Board</button><button class="on">${ic('sliders')}Settings and rules</button></div>`;
    /* The board's own buttons, as T3 Code's icon buttons: Add a widget, always; Edit at rest; while editing,
       every widget in the settings, and Done. */
    const hb = (a, icon, tip) => `<button class="tb" data-a="${a}" data-tip="${tip}" aria-label="${tip}">${ic(icon)}</button>`;
    right = S.tab !== 'board' ? '' : S.edit ? `${hb('newWidget', 'layoutPlus', 'Add a widget')}${hb('openWidgets', 'blocks', 'All widgets')}<button class="btn sm primary hd-done" data-a="toggleEdit">Done</button>`
      : `${hb('newWidget', 'layoutPlus', 'Add a widget')}${hb('toggleEdit', 'pen', 'Edit the board')}`;
  }
  else if (S.v === 'item') {
    const [type, id] = [S.key.slice(0, 1), S.key.slice(2)];
    if (type === 'i') {
      const i = itemOf(id), ip = proj(i.p), t = i.t ? threadOf(ip, i.t) : null;
      const list = openItems(scope), at = list.findIndex((x) => x.id === id);
      left = pathHTML(ip, t ? null : goalOf(ip, i.g), t, esc(i.ask));
      right = pagerHTML(list, at);
    } else if (type === 'l') {
      const l = LANDED.find((x) => x.id === id), lp = proj(l.p), t = l.t ? threadOf(lp, l.t) : null;
      /* What landed often has its thread's name: the path does not say it twice. */
      left = pathHTML(lp, null, t, t && t.title === l.title ? '' : esc(l.title));
    } else {
      const d = DECIDED.find((x) => x.id === id);
      left = pathHTML(proj(d.p), null, null, esc(d.text));
    }
  } else if (S.v === 'goal') {
    const g = goalOf(p, S.g);
    left = pathHTML(p, null, null, esc(g.name));
    right = `<button class="tb" data-a="soon:Rename the goal or rewrite its checks" data-tip="Edit the goal">${ic('pen')}</button>`;
  } else if (S.v === 'thread') {
    const t = threadOf(p, S.t);
    /* As T3 Code's: the project, then the thread's title, which opens what can be done to the thread. */
    const name = `<button class="crumb-now th-name" data-a="threadMenu" aria-haspopup="menu" aria-label="What to do with ${esc(t.title)}"><span class="trunc">${esc(t.title)}</span>${ic('down', 'chev')}</button>`;
    left = `<div class="crumb">${p ? `<button class="crumb-link" data-a="openProject:${p.id}">${mono(p)}<span>${esc(p.name)}</span></button><i>/</i>` : ''}${name}</div>`;
  } else if (S.v === 'widget') {
    [left, right] = widgetHeader();
  } else if (S.v === 'fleet') {
    left = title('server', 'Set-up') + `<div class="screens">${[['machines', 'Machines'], ['accounts', 'Accounts and limits'], ['connections', 'Connections']].map(([id, label]) => `<button class="${S.sub === id ? 'on' : ''}" data-a="openFleet:${id}">${label}</button>`).join('')}</div>`;
  }
  /* With the conversation shut, its toggle ends the page's top, where the conversation's own top had it. */
  const reopen = S.sideOpen ? '' : `<button class="tb" data-a="toggleSide" data-tip="Show the conversation  C">${ic('panelRight')}</button>`;
  setHTML($('#header'), `${pageLead()}${left}<span class="grow"></span>${right}${reopen}`);
}
const landLine = (l, scope) => `<li><button class="tl ${l.fresh ? 'fresh' : ''}" data-a="openKey:l:${l.id}"><i class="mk ok">${ic('check')}</i><span class="tl-main"><b>${esc(l.title)}</b><small>${esc(l.verb)}${l.what ? ` ${esc(l.what)}` : ''} · ${l.by === 'you' ? 'your call' : 'by itself, within your rules'}</small></span>${scope === 'home' ? mono(proj(l.p)) : ''}<time>${esc(l.at)}</time></button></li>`;
const decLine = (d, scope) => `<li><div class="tl ${d.undone ? 'undone' : ''}"><i class="tl-ic">${eyeMark('sm')}</i><button class="tl-main" data-a="openKey:d:${d.id}"><b>${esc(d.text)}</b><small>${esc(d.why)}</small></button>${d.undone ? '<em>Undone</em>' : `<button class="btn sm" data-a="undoDecided:${d.id}" data-tip="${esc(d.undo)}">Undo</button>`}${scope === 'home' ? mono(proj(d.p)) : ''}<time>${esc(d.at)}</time></div></li>`;
function runLine({ p, t }, scope) {
  const st = threadState(t), run = st.key === 'working', id = `${p.id}.${t.id}`;
  const sub = run ? stepOf(t) : st.key === 'paused' ? 'Paused at the session limit. Resumes at 19:00' : (t.waits || 'Waits');
  return `<li><button class="tl" data-a="openThread:${p.id}:${t.id}"><i class="tl-ic ${st.tone}">${st.icon}</i><span class="tl-main"><b>${esc(t.title)}</b><small class="${run ? 'step' : ''}" ${run ? `data-step="${id}"` : ''}>${esc(sub)}</small></span>${scope === 'home' ? mono(p) : ''}<time ${run ? `data-elapsed="${id}"` : ''}>${run ? elapsedOf(t) : esc(t.ago)}</time></button></li>`;
}
function goalLine(p, g) {
  const n = openItems(p.id).filter((i) => i.g === g.id).length;
  return `<button class="gline" data-a="openGoal:${p.id}:${g.id}"><span class="gl-name"><b>${esc(g.name)}</b><small>${g.loop.on ? `${ic('loop')}Loop ${esc(g.loop.every)}${g.loop.next ? `, next ${esc(g.loop.next)}` : ''}` : `${ic('pause')}No loop`}${g.due ? ` · due ${esc(g.due)}` : ''}</small></span>
    <span class="gl-prog">${g.standing ? '<em>Standing</em>' : `${goalMeter(g, true)}<em>${doneOf(g)} of ${g.criteria.length}</em>`}</span>
    <span class="gl-st">${n ? `<span class="st t-amber">${n} ${n === 1 ? 'waits' : 'wait'} on you</span>` : g.waits ? `<span class="t-muted">${esc(g.waits)}</span>` : '<span class="t-muted">Moving</span>'}</span>${ic('right')}</button>`;
}

/* ── The skeleton of the stage, rebuilt only when the page changes ── */
function layoutKey() {
  if (!P.length && isRoot()) return 'first';
  if (isRoot()) return `root|${S.p || ''}|${S.tab}|${S.tab === 'board' ? boardNow(scopeNow()) : ''}`;
  if (S.v === 'item') return `item|${S.key}`;
  if (S.v === 'thread') return `thread|${S.p || ''}|${S.t}`;
  if (S.v === 'goal') return `goal|${S.p}|${S.g}`;
  if (S.v === 'widget') return `widget|${S.w}`;
  return `${S.v}|${S.sub}`;
}
function skeleton() {
  if (S.v === 'item' || S.v === 'widget') return '<div id="detail" class="dtw enter"></div>';
  if (S.v === 'thread') return '<div class="th enter"><div class="th-main"><div id="scroll"><div id="content"></div></div><div id="dock"></div><div id="drawer"></div></div></div>';
  const wide = (isRoot() && S.tab === 'board' && P.length) || S.v === 'fleet';
  return `<div class="page enter ${wide ? 'wide' : ''}"><div id="page" class="page-in"></div></div>`;
}

function renderMain() {
  const main = $('#main');
  const key = layoutKey();
  const fresh = main.dataset.key !== key;
  if (fresh) { main.dataset.key = key; main.innerHTML = skeleton(); main.dataset.v = S.v; }
  const scope = scopeNow();
  if (!P.length && isRoot()) { setHTML($('#page'), firstRunHTML()); return; }
  if (isRoot()) setHTML($('#page'), S.tab === 'rules' ? rulesHTML(proj(S.p)) : boardPageHTML(scope, boardNow(scope)));
  else if (S.v === 'item') {
    /* Opening a draft or a file redraws the decision: what was being read stays where it was. */
    const old = $('#detail .dt-scroll'), top = old ? old.scrollTop : 0;
    if (setHTML($('#detail'), detailHTML(S.key)) && !fresh && $('#detail .dt-scroll')) $('#detail .dt-scroll').scrollTop = top;
  } else if (S.v === 'thread') renderThread(fresh);
  else if (S.v === 'widget') setHTML($('#detail'), widgetEditorHTML());
  else if (S.v === 'goal') setHTML($('#page'), goalHTML(proj(S.p), goalOf(proj(S.p), S.g)));
  else if (S.v === 'fleet') setHTML($('#page'), S.sub === 'machines' ? machinesHTML() : S.sub === 'accounts' ? accountsHTML() : connectionsHTML());
}
