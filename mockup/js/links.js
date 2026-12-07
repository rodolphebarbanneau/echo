/* ── Threads and goals, linked. A link joins a thread to a check of a goal; a thread may have several,
      in its own project or another, or none. A check is met by proof: a thread's result, a document, a message,
      or the person's own word, and some checks only the person can call met. A goal is achieved when every check
      is met, or when the person says so. ── */
const SUGGESTED = { 'banter.icon': 'testflight' };
/* The icon thread was asked for by hand, so it starts with no goal and one suggested. */
{ const br = P.find((x) => x.id === 'banter'), icon = br && br.threads.find((t) => t.id === 'icon'); if (icon) icon.g = null; }
/* The builder's world, with a check only the person can call met, a proof that is a letter or a scan, and a
   thread of one project that works for a goal of another. */
{
  const at = (pid, gid, text) => { const p = P.find((x) => x.id === pid), g = p && goalOf(p, gid); return (g && g.criteria.find((c) => c.text.startsWith(text))) || {}; };
  Object.assign(at('loftline', 'viewer', 'ADR review'), { by: 'you' });
  Object.assign(at('loftline', 'resize', 'Quota for'), { x: ['mail.morning'], proof: 'The host’s answer, by mail' });
  Object.assign(at('mail', 'nda', 'Signed copy'), { by: 'you', proof: 'A scan of the signed copy' });
  Object.assign(at('lantern', 'engine', 'The owner picks'), { by: 'you', ev: { icon: 'user', text: 'You said so', at: 'Sat' } });
  Object.assign(at('books', 'close', 'VAT return filed'), { proof: 'The tax office’s receipt and the bank line' });
}

const ownGoals = (t) => t.goals || (t.goals = t.g ? [t.g] : []);
/* Every goal a thread works for, each with the checks it is named on. */
function goalsOf(p, t) {
  const key = `${p.id}.${t.id}`, out = [];
  const add = (q, g, c) => { let row = out.find((r) => r.g === g); if (!row) out.push(row = { p: q, g, checks: [] }); if (c) row.checks.push(c); };
  P.forEach((q) => q.goals.forEach((g) => g.criteria.forEach((c) => { if ((q === p && c.t === t.id) || (c.x || []).includes(key)) add(q, g, c); })));
  ownGoals(t).forEach((id) => { const g = goalOf(p, id); if (g) add(p, g, null); });
  return out.sort((a, b) => (b.p === p) - (a.p === p));
}
const proofOf = (p, t) => { const l = LANDED.find((x) => x.p === p.id && x.t === t.id); return l ? `${l.verb}${l.what ? ` ${l.what}` : ''}` : t.pr ? `Merged #${t.pr}` : 'Done'; };
const threadsOn = (p, c) => [...(c.t && threadOf(p, c.t) ? [[p, threadOf(p, c.t)]] : []), ...(c.x || []).map((k) => { const [pid, tid] = k.split('.'), q = proj(pid); return q && threadOf(q, tid) ? [q, threadOf(q, tid)] : null; }).filter(Boolean)];

/* One check of a goal: what must be true; under it, the threads that work for it, the proof it was met by, or
   the proof it waits for. */
function criterionRow(p, g, c, n) {
  const st = c.done ? '' : CSTATE[c.state], ref = `${p.id}:${g.id}:${n}`;
  const mark = c.done ? markOf('ok') : c.state === 'working' ? `<i class="mk run">${ic('loader', 'spin')}</i>` : c.state === 'you' ? '<i class="mk you"></i>' : c.state === 'stopped' ? markOf('warn') : markOf('');
  const lines = threadsOn(p, c).map(([q, t]) => {
    const s = threadState(t), how = c.done ? (c.ev ? '' : proofOf(q, t)) : s.key === 'done' ? 'Finished' : s.label;
    return `<button class="c-by" data-a="openThread:${q.id}:${t.id}">${q !== p ? mono(q, 'm14') : ic('message')}${t.title === c.text && how ? '' : `<span class="trunc">${esc(t.title)}</span>`}${how ? `<em>${esc(how)}</em>` : ''}</button>`;
  }).join('');
  const proof = c.done && c.ev ? `<span class="c-ev">${ic(c.ev.icon)}<span>${esc(c.ev.text)}</span>${c.ev.at ? `<em>${esc(c.ev.at)}</em>` : ''}</span>`
    : !c.done && c.proof ? `<span class="c-ev">${ic('file')}<span>Proof</span><em>${esc(c.proof)}</em></span>` : '';
  const yours = !c.done && c.by === 'you' && !c.proof ? `<span class="c-ev">${ic('user')}<span>Yours to say</span></span>` : '';
  const state = c.done ? '<span class="st t-muted">Met</span>' : st ? `<span class="st ${st[0]}">${st[1]}</span>` : c.by === 'you' ? `<button class="btn sm" data-a="markMet:${ref}">Mark as met</button>` : '<span class="st t-muted">Not yet</span>';
  return `<li class="${c.done ? 'done' : ''}">${mark}<span class="c-main"><span class="c-text">${esc(c.text)}</span>${lines}${proof}${yours}</span>${state}<button class="tb c-more" data-a="checkMenu:${ref}" data-tip="Options" aria-label="Options for this check" aria-haspopup="menu">${ic('dots')}</button></li>`;
}
/* Under the checks: when the goal counts as achieved. */
function goalCloseRow(p, g) {
  if (g.standing) return '';
  const all = doneOf(g) === g.criteria.length, mode = g.close === 'you' ? 'you' : 'auto', ref = `${p.id}:${g.id}`;
  const seg = `<span class="w-seg we-seg" role="group" aria-label="Achieved">${[['auto', 'When every check is met'], ['you', 'When I say']].map(([k, label]) => `<button class="${mode === k ? 'on' : ''}" data-a="goalClose:${ref}:${k}" aria-pressed="${mode === k}">${label}</button>`).join('')}</span>`;
  const state = g.achieved ? `<span class="st t-emerald">${ic('check')}Achieved ${esc(g.achieved)}</span><button class="btn sm ghost" data-a="goalReopen:${ref}">Reopen</button>`
    : mode === 'you' ? `<button class="btn sm ${all ? 'primary' : ''}" data-a="goalAchieve:${ref}">Mark as achieved</button>` : all ? `<span class="st t-emerald">${ic('check')}Achieved</span>` : '';
  return `<div class="crit-close"><span class="cc-l">Achieved</span>${seg}<span class="grow"></span>${state}</div>`;
}

/* The top of a thread's page: every goal it works for, each with its check. */
function threadGoalNote(p, t) {
  const groups = goalsOf(p, t), key = `${p.id}.${t.id}`;
  const goal = (q, g) => `<button class="th-goal" data-a="openGoal:${q.id}:${g.id}">${q !== p ? mono(q, 'm14') : ic('target')}<b class="trunc">${esc(g.name)}</b></button>`;
  const more = `<button class="tb th-more" data-a="pickGoal:${p.id}:${t.id}" data-tip="Goals" aria-label="Goals of this thread" aria-haspopup="menu">${ic('dots')}</button>`;
  if (groups.length) return `<div class="th-note th-goals">${eyeMark('sm')}<span class="th-for">For</span>${groups.map(({ p: q, g, checks }) => `<span class="th-link">${goal(q, g)}${checks.length ? `<i>/</i><span class="trunc">${checks.length === 1 ? esc(checks[0].text) : `${checks.length} checks`}</span>` : ''}</span>`).join('')}<span class="grow"></span>${more}</div>`;
  const s = SUGGESTED[key] && goalOf(p, SUGGESTED[key]);
  if (s) return `<div class="th-note">${ic('target')}<span class="th-for">No goal</span><span class="grow"></span><span class="th-for">Suggested</span>${goal(p, s)}<button class="btn sm" data-a="linkGoal:${p.id}:${t.id}:${s.id}">Link</button><button class="btn sm ghost" data-a="dismissGoal:${p.id}:${t.id}">Dismiss</button></div>`;
  return `<div class="th-note">${ic('target')}<span class="th-for">No goal</span><span class="grow"></span>${p.goals.length ? `<button class="btn sm" data-a="pickGoal:${p.id}:${t.id}" aria-haspopup="menu">Link to a goal</button>` : ''}</div>`;
}
/* Under the composer, beside where the thread runs: its goal, or how many. */
function threadGoalItem(p, t) {
  const groups = goalsOf(p, t);
  if (groups.length === 1) return `<button class="s-item s-goal" data-a="openGoal:${groups[0].p.id}:${groups[0].g.id}" data-tip="${esc(groups[0].checks[0] ? groups[0].checks[0].text : groups[0].g.name)}">${ic('target')}<span class="trunc">${esc(groups[0].g.name)}</span></button>`;
  if (groups.length) return `<button class="s-item s-goal" data-a="pickGoal:${p.id}:${t.id}" aria-haspopup="menu">${ic('target')}<span>${groups.length} goals</span>${ic('down', 'chev')}</button>`;
  if (!p.goals.length) return '';
  return `<button class="s-item s-goal" data-a="pickGoal:${p.id}:${t.id}" aria-haspopup="menu">${ic('target')}<span>No goal${SUGGESTED[`${p.id}.${t.id}`] ? ' · 1 suggested' : ''}</span>${ic('down', 'chev')}</button>`;
}

const checkAt = (pid, gid, n) => { const p = proj(pid), g = goalOf(p, gid); return [p, g, g.criteria[+n]]; };
function unlinkGoal(p, t, q, g) {
  const key = `${p.id}.${t.id}`;
  g.criteria.forEach((c) => { if (q === p && c.t === t.id) delete c.t; if (c.x) c.x = c.x.filter((k) => k !== key); });
  if (q === p) { t.goals = ownGoals(t).filter((id) => id !== g.id); if (t.g === g.id) t.g = t.goals[0] || null; }
}
Object.assign(A, {
  linkGoal: (el, pid, tid, gid) => { const p = proj(pid), t = threadOf(p, tid); if (!ownGoals(t).includes(gid)) t.goals.push(gid); if (!t.g) t.g = gid; delete SUGGESTED[`${pid}.${tid}`]; closeOverlays(); render(); },
  dismissGoal: (el, pid, tid) => { delete SUGGESTED[`${pid}.${tid}`]; render(); },
  /* The goals of a thread: those it works for are ticked; pressing one links or unlinks it. */
  pickGoal: (el, pid, tid) => {
    const p = proj(pid), t = threadOf(p, tid), groups = goalsOf(p, t), first = SUGGESTED[`${pid}.${tid}`];
    const own = [...p.goals].sort((a, b) => (b.id === first) - (a.id === first)).map((g) => [p, g]);
    const others = groups.filter((r) => r.p !== p).map((r) => [r.p, r.g]);
    menu(el, [{ head: 'Goals' }, ...[...own, ...others].map(([q, g]) => { const on = groups.some((r) => r.g === g); return { label: g.name, ...(q !== p ? { mono: q } : { icon: 'target' }), on, hint: !on && g.id === first ? 'Suggested' : '', run: () => { closeOverlays(); if (on) { unlinkGoal(p, t, q, g); render(); } else A.linkGoal(null, pid, tid, g.id); } }; })], { width: 360, up: !!el.closest('.comp-strip') });
  },
  markMet: (el, pid, gid, n) => {
    const [, , c] = checkAt(pid, gid, n), was = { done: c.done, state: c.state, ev: c.ev };
    Object.assign(c, { done: true, state: undefined, ev: { icon: 'user', text: 'You said so', at: NOW.time } });
    closeOverlays(); render();
    toast(`<b>Met</b> <span>${esc(c.text)}</span>`, [['Undo', () => { Object.assign(c, was); render(); }]]);
  },
  unmet: (el, pid, gid, n) => { const [, g, c] = checkAt(pid, gid, n); Object.assign(c, { done: false, ev: undefined }); g.achieved = null; closeOverlays(); render(); },
  onlyMe: (el, pid, gid, n) => { const [, , c] = checkAt(pid, gid, n); c.by = c.by === 'you' ? undefined : 'you'; closeOverlays(); render(); },
  dropCheck: (el, pid, gid, n) => { const [, g, c] = checkAt(pid, gid, n); g.criteria.splice(+n, 1); closeOverlays(); render(); toast(`<b>Removed</b> <span>${esc(c.text)}</span>`, [['Undo', () => { g.criteria.splice(+n, 0, c); render(); }]]); },
  checkMenu: (el, pid, gid, n) => {
    const [, , c] = checkAt(pid, gid, n), go1 = (name) => () => A[name](null, pid, gid, n);
    menu(el, [
      ...(c.done ? [{ label: 'Not met after all', icon: 'undo', run: go1('unmet') }] : c.state === 'you' ? [] : [{ label: 'Mark as met', icon: 'check', run: go1('markMet') }]),
      { label: 'Only I can say', icon: 'user', on: c.by === 'you', run: go1('onlyMe') },
      { sep: true }, { label: 'Remove', icon: 'trash', run: go1('dropCheck') }], { width: 220 });
  },
  goalClose: (el, pid, gid, mode) => { goalOf(proj(pid), gid).close = mode; render(); },
  goalAchieve: (el, pid, gid) => { const g = goalOf(proj(pid), gid); g.achieved = `today at ${NOW.time}`; render(); toast(`<b>Achieved</b> <span>${esc(g.name)}</span>`, [['Undo', () => { g.achieved = null; render(); }]]); },
  goalReopen: (el, pid, gid) => { goalOf(proj(pid), gid).achieved = null; render(); },
});
