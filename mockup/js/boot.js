/* ── Address, situations, events and what keeps moving ── */
const HASH_KEYS = ['v', 'p', 't', 'g', 'key', 'tab', 'board', 'sub', 'device', 'theme', 'scenario', 'sb', 'w', 'wtab', 'demo', 'view', 'grp', 'fold', 'face', 'sheet', 'lay'];
/* The page is always written to the address, so an address without one means "open as the app would". */
const DEFAULTS = { tab: 'board', board: 'today', sub: 'machines', device: 'desktop', theme: 'dark', scenario: 'day', wtab: 'preview', demo: 'builder', view: 'orbit', grp: '', fold: '', face: 'orbit', sheet: '', lay: '' };
function writeHash() {
  const h = new URLSearchParams();
  HASH_KEYS.forEach((k) => { if (S[k] && S[k] !== DEFAULTS[k]) h.set(k, S[k]); });
  try { history.replaceState(null, '', `#${h}`); } catch { /* Some file views refuse it. */ }
}
function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  HASH_KEYS.forEach((k) => { if (h.get(k)) S[k] = h.get(k); });
  return h.has('v');
}
function checkRoute() {
  let p = S.p ? proj(S.p) : null;
  if (!['home', 'project', 'item', 'thread', 'goal', 'fleet', 'widget'].includes(S.v)) S.v = 'home';
  if (S.v === 'widget' && !(WIDGETS[S.w] && !WIDGETS[S.w].builtin)) S.v = 'home';
  if (S.v !== 'widget') { S.w = null; S.wtab = null; }
  if (S.p && (!p || p.id === 'system')) { S.p = null; p = null; }
  if (S.v === 'home' || S.v === 'fleet') { S.p = null; p = null; }
  if (S.v === 'project' && !p) S.v = 'home';
  if (S.v === 'goal' && !(p && goalOf(p, S.g))) S.v = p ? 'project' : 'home';
  if (S.v === 'thread' && !threadOf(p, S.t)) S.v = p ? 'project' : 'home';
  if (S.v === 'item') {
    const type = (S.key || '').slice(0, 1), id = (S.key || '').slice(2);
    const found = type === 'i' ? (itemOf(id) && !itemOf(id).hidden) : type === 'l' ? LANDED.some((l) => l.id === id) : type === 'd' ? DECIDED.some((d) => d.id === id) : false;
    if (!found) { S.v = p ? 'project' : 'home'; S.key = null; S.tab = 'board'; }
  } else S.key = null;
  if (isRoot() && !(S.v === 'home' ? ['board'] : ['board', 'rules']).includes(S.tab)) S.tab = 'board';
  if (!boardsOf(scopeNow()).some(([id]) => id === S.board)) S.board = 'today';
}

/* The five situations. Each one changes the world before the first drawing. */
function applyScenario() {
  if (!DEMOS[S.demo]) S.demo = 'builder';
  if (S.demo !== 'builder') { applyDemoScenario(); return; }
  const y = proj('loftline'), m = proj('mail');
  const night = S.scenario === 'night';
  ITEMS.forEach((i) => { if (i.night && !night) i.hidden = true; });
  if (!night) {
    Object.assign(threadOf(y, 'ci2'), { st: 'working', elapsed: 50, steps: ['Run df -h on build-2 over SSH', 'Read journalctl for the runner', 'List the build cache by size'] });
    goalOf(y, 'rehearsal').criteria.find((c) => c.t === 'ci2').state = 'working';
    Object.assign(threadOf(m, 'nda'), { st: 'working', elapsed: 62, steps: ['Second read of clause 4, term', 'Second read of clause 2, exclusions', 'Compare with the two NDAs you signed before'] });
    goalOf(m, 'nda').criteria[1].state = 'working';
  }
  if (night) {
    Object.assign(NOW, { day: 'Tuesday 24 November', short: 'Tue 24 Nov', time: '08:05', since: '19:10 yesterday', away: '12 h 55 min',
      next: [['Today', 'VAT return due'], ['Today 16:00', 'Holidays loop: fares read again'], ['Tomorrow', 'The 08:15 fare to Funchal stops being held'], ['Tomorrow 07:30', 'Accounting loop'], ['9 Dec', 'Workshop at Atelier Nord']] });
    itemOf('limit').hidden = true;
    ['share', 'cidocs'].forEach((id) => { const t = threadOf(proj('banter'), id); t.st = 'done'; t.landed = 'Done'; goalOf(proj('banter'), 'testflight').criteria.find((c) => c.t === id).done = true; });
    ACCOUNTS.forEach((a) => { if (!a.out) { a.session = { ai: 18, io: 9, agent: 31 }[a.id]; a.full = false; } });
    Object.assign(itemOf('vat'), { due: 'Due today', age: '14h' }); itemOf('perf').age = '14h'; itemOf('export').age = '15h'; itemOf('push').age = '16h'; Object.assign(itemOf('flight'), { due: 'Fare held until tomorrow', age: '16h' });
    itemOf('replies').line = '36 new mails since last night. 33 needed nothing from you and are filed; 3 need an answer.';
    goalOf(y, 'rehearsal').criteria.find((c) => c.t === 'ci2').state = 'you';
    goalOf(m, 'nda').criteria[1].state = 'you';
    goalOf(m, 'replies').criteria = [{ text: 'Today: 36 new mails read, 33 filed', done: true, t: 'morning' }, { text: 'Today: 3 replies drafted and sent', t: 'morning', state: 'you' }];
    threadOf(m, 'morning').landed = undefined; threadOf(m, 'morning').title = 'Replies of Tuesday 24 November';
    LANDED.forEach((l) => { l.fresh = false; l.at = `Mon ${l.at}`; });
    LANDED.unshift({ id: 'n1', p: 'banter', t: 'share', verb: 'Done', title: 'banter: share and invite pages', at: '23:40', by: 'echo', note: 'Resumed at 19:00 when claude-two started a new session. Passed review at 23:40.', fresh: true },
      { id: 'n2', p: 'banter', t: 'cidocs', verb: 'Done', title: 'banter: CI and the contributor guide', at: '21:15', by: 'echo', note: 'Resumed at 19:00. CI runs on every push now, and the project has its contributor guide.', fresh: true },
      { id: 'n3', p: 'books', t: 'chase', verb: 'Done', title: 'Chase invoices more than 15 days late', at: '07:36', by: 'echo', note: 'One invoice is still late. Its reminder is drafted and waits in Accounting.', fresh: true },
      { id: 'n4', p: 'trip', t: 'flights', verb: 'Done', what: 'fares read', title: 'Flights to Funchal', at: 'Mon 16:20', by: 'echo', note: 'The direct fare is unchanged at €412.', fresh: true });
    DECIDED.find((d) => d.id === 'd4').text = 'Filed 33 mails that needed no answer.';
    CONVO.mail = [{ r: 'echo', at: 'Mon 16:40', text: 'Claire sent the NDA for the workshop. Two clauses are unusual, and a second read agrees. It is ready for you.', item: 'nda' }, { r: 'echo', at: '08:02', text: '36 new mails since last night. 33 are filed. Three need your voice.', decided: 'd4', item: 'replies' }];
    CONVO.home = [{ r: 'echo', at: '08:05', brief: 'Morning', key: 'b0', text: 'Good morning. The night went to plan: both Banter helpers finished after the 19:00 reset, and nothing failed.' }, { r: 'echo', at: '08:05', text: 'One thing is due today.', item: 'vat' }];
  }
  if (S.scenario === 'many') addManyProjects();
  if (S.scenario === 'clear') { ITEMS.forEach((i) => { i.hidden = true; }); P.forEach((p) => p.goals.forEach((g) => g.criteria.forEach((c) => { if (c.state === 'you') c.state = 'working'; }))); CONVO.home = [{ r: 'echo', at: NOW.time, text: 'Nothing is waiting on you. Five threads are working, and I will bring you the first one that needs a call.' }]; }
  if (S.scenario === 'limit') {
    itemOf('limit').hidden = true;
    ACCOUNTS.forEach((a) => { if (!a.out) { a.session = 100; a.resets = '19:00'; } });
    ITEMS.push({ id: 'alllimit', p: 'system', g: null, t: null, kind: 'stopped', age: '6m', rank: -1, ask: 'Every account is at its limit. Wait until 19:00?', line: 'Five threads are paused. Nothing is lost: each one resumes from its last step.', ev: [{ type: 'accounts' }],
      opts: [{ label: 'Wait until 19:00', hint: 'All five resume by themselves.', rec: true, does: 'Waiting' }, { label: 'Sign in another account', hint: 'Paused threads move to it at once.', does: 'Opened' }, { label: 'Later', hint: 'Same as waiting, and this stays in your list.', later: true }] });
    CONVO.home.push({ r: 'echo', at: '17:36', text: 'claude-one and claude-team reached their limits within a minute of each other. I paused everything rather than drop a step.', item: 'alllimit' });
  }
  if (S.scenario === 'first') {
    P.length = 0; LOOSE.length = 0; LANDED.length = 0; DECIDED.length = 0; MACHINES.length = 1; CONNECTIONS.length = 0;
    ITEMS.forEach((i) => { i.hidden = true; }); Object.keys(CONVO).forEach((k) => { CONVO[k] = []; });
    ACCOUNTS.forEach((a) => { if (a.id !== 'ai') { a.out = true; a.plan = 'Not signed in'; MACHINES[0].signed[a.id] = false; } });
    Object.assign(MACHINES[0], { repos: [0, 0], secrets: [0, 0], note: 'The only machine so far. Add one that stays on for long runs.' });
  }
}
function firstRunHTML() {
  return `<div class="firstrun">${eyeMark('xl')}<h1>Echo is ready on ${esc(MACHINES[0].name)}.</h1><p>It found Claude Code signed in as ${esc(ACCOUNTS[0].name)}. Two things are left.</p>
    <ol class="first-steps"><li class="done"><i>${ic('check')}</i><span><b>${esc(MACHINES[0].name)} can run agents</b><small>T3 Code server 0.1.11 · ${esc(ACCOUNTS[0].name)} signed in</small></span></li>
      <li class="now"><i>2</i><span><b>Add your first project</b><small>A repository, several of them, or a folder of documents.</small></span><span class="first-act"><button class="btn primary" data-a="newProject">${ic('folderPlus')}New project</button></span></li>
      <li><i>3</i><span><b>Say what you want done</b></span></li></ol>
    ${WHO.t3 ? `<div class="found">${ic('search')}<span><b>T3 Code is installed here with 18 projects and 412 threads.</b></span><button class="btn" data-a="importT3">Bring them in</button></div>` : ''}</div>`;
}
const reloadAs = (scenario) => { const h = new URLSearchParams(); if (scenario !== 'day') h.set('scenario', scenario); ['device', 'theme', 'demo', 'view', 'fold'].forEach((k) => { if (S[k] !== DEFAULTS[k]) h.set(k, S[k]); }); try { history.replaceState(null, '', `#${h}`); } catch { location.hash = `${h}`; } location.reload(); };
A.importT3 = () => reloadAs('day');

function syncMock() {
  $$('#mockbar [data-opt]').forEach((group) => { const key = group.dataset.opt; $$('button', group).forEach((b) => b.classList.toggle('on', b.dataset.v === S[key])); });
  $('#mockbar').dataset.device = S.device; $('#mockbar').dataset.view = S.view;
  const root = document.documentElement;
  root.classList.toggle('phone-view', S.device === 'phone');
  if (root.classList.contains('small-screen')) $('#viewport').setAttribute('content', S.device === 'phone' ? 'width=device-width, initial-scale=1' : 'width=1440');
}

document.addEventListener('click', (event) => {
  const toastButton = event.target.closest('[data-toast]');
  if (toastButton) { const [id, i] = toastButton.dataset.toast.split(':'); const entry = toastActions.get(id); if (entry) { entry.actions[+i][1](); entry.node.remove(); toastActions.delete(id); } return; }
  const item = event.target.closest('[data-menu]');
  if (item) { const run = menuActions[+item.dataset.menu]; if (run) run(); return; }
  const seg = event.target.closest('#mockbar [data-opt] button');
  if (seg) {
    const key = seg.parentElement.dataset.opt;
    if (key === 'scenario') { reloadAs(seg.dataset.v); return; }
    if (key === 'demo') { S.demo = seg.dataset.v; reloadAs('day'); return; }
    S[key] = seg.dataset.v;
    render();
    return;
  }
  const el = event.target.closest('[data-a]');
  if (!el || el.disabled) return;
  const [name, ...args] = el.dataset.a.split(':');
  if (name === 'openProject' && args[0] === 'system') { A.openFleet(el, 'accounts'); return; }
  if (A[name]) { if (el.tagName !== 'LABEL') event.preventDefault(); event.stopPropagation(); A[name](el, ...args); }
});

document.addEventListener('submit', (event) => {
  const form = event.target.closest('[data-form]');
  if (!form) return;
  event.preventDefault();
  const input = $('input:not([type=checkbox])', form);
  const value = input ? input.value.trim() : '';
  const kind = form.dataset.form;
  if (!value) return;
  if (kind === 'criterion') { goalOf(proj(form.dataset.p), form.dataset.g).criteria.push({ text: value }); render(); }
  if (kind === 'goal') { const p = proj(S.p); const g = { id: `g${uid += 1}`, name: value, repo: p.repos[0] ? p.repos[0].id : '', loop: { on: false }, waits: 'Not started', criteria: [{ text: 'The orchestrator is writing the checks…' }] }; p.goals.push(g); closeOverlays(); go({ v: 'goal', p: p.id, g: g.id });
    setTimeout(() => { g.criteria = [{ text: `What “${value}” means is written down and agreed with you` }, { text: 'The work is split into threads and each result is reviewed' }, { text: 'Every check passes on the machines it must run on' }]; render(); }, 900); }
  if (kind === 'project') { const life = form.dataset.kind === 'life'; const name = $('#projName').value.trim() || value; const where = $('#projWhere').value.trim(); const id = `p${uid += 1}`;
    P.unshift({ id, name, mono: name.slice(0, 2).toUpperCase(), color: '#22d3ee', kind: life ? 'life' : 'code', ago: 'now', folder: where || `OneDrive/${name}`, repos: life ? [] : (where || name.toLowerCase()).split(/[ ,]+/).filter(Boolean).map((r) => ({ id: r.replace(/.*\//, ''), name: r.includes('/') ? r : `you/${r}` })), machines: ['pc'], connections: life ? [] : (CONNECTIONS.length ? ['github'] : []), goals: [], threads: [] });
    CONVO[id] = []; closeOverlays(); go({ v: 'project', p: id, tab: 'board', board: 'today', t: null, g: null, key: null }); }
  if (kind === 'widget') { const [scope, board] = S.setup === 'widgets' ? libTarget() : [scopeNow(), boardNow(scopeNow())]; closeOverlays(); const id = `w${uid += 1}`; WIDGETS[id] = { title: value.length > 30 ? `${value.slice(0, 29)}…` : value, icon: 'sparkles', src: 'Being built', size: 'm', body: () => `<div class="w-build">${ic('loader', 'spin')}<b>A thread is building it</b></div>` };
    boardList(scope, board).unshift(id); go({ v: scope === 'home' ? 'home' : 'project', p: scope === 'home' ? null : scope, tab: 'board', board, t: null, g: null, key: null });
    setTimeout(() => { WIDGETS[id].src = 'Built just now'; WIDGETS[id].body = () => `<div class="stat"><b>Ready</b><span>${esc(value)}</span></div>`; render(); }, 2600); }
});

document.addEventListener('pointerover', (event) => {
  const tipped = event.target.closest('[data-tip]');
  const tip = $('#tip');
  if (!tipped) { tip.classList.remove('on'); return; }
  { const [, said, keys] = /^(.*?)(?:  (\S{1,6}(?: \S{1,6})?))?$/.exec(tipped.dataset.tip); tip.textContent = said; (keys ? keys.split(' ') : []).forEach((key) => { const cap = document.createElement('kbd'); cap.textContent = key; tip.append(cap); }); }
  const r = tipped.getBoundingClientRect();
  tip.classList.add('on');
  const w = tip.offsetWidth;
  tip.style.left = `${Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8))}px`;
  tip.style.top = `${r.top - tip.offsetHeight - 6 < 8 ? r.bottom + 6 : r.top - tip.offsetHeight - 6}px`;
});

document.addEventListener('input', (event) => {
  const target = event.target;
  if (target.id === 'palInput') { S.palAt = 0; renderPalette(target.value); }
  if (target.id === 'dirSearch') { S.dir = target.value; $('#dirGrid').innerHTML = dirHTML(); }
  if (target.matches('textarea.prompt')) { const send = $('.send', target.closest('.comp')); if (send) send.classList.toggle('ready', !!target.value.trim()); if (target.id === 'prompt' && scopeNow() === 'home') $('#routeSlot').innerHTML = routePill('home'); }
  if (target.dataset.wizp) { const list = S.wizard.projects, at = list.indexOf(target.dataset.wizp); if (target.checked && at < 0) list.push(target.dataset.wizp); if (!target.checked && at >= 0) list.splice(at, 1); }
  if (target.dataset.rule) itemOf(target.dataset.rule).ruleOn = target.checked;
  if (target.dataset.snzauto) S.snzAuto = target.checked;
});

document.addEventListener('keydown', (event) => {
  const key = event.key;
  if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === 'k') { event.preventDefault(); openPalette(); return; }
  const overlay = $('#overlays').children.length > 0;
  if (key === 'Escape') {
    if (overlay) closeOverlays(); else if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    return;
  }
  if (event.target.id === 'palInput') {
    if (key === 'Enter') { event.preventDefault(); const run = menuActions[S.palAt || 0]; if (run) run(); }
    if (key === 'ArrowDown' || key === 'ArrowUp') { event.preventDefault(); S.palAt = Math.max(0, Math.min(menuActions.length - 1, (S.palAt || 0) + (key === 'ArrowDown' ? 1 : -1))); renderPalette(event.target.value); }
    return;
  }
  if (event.target.matches && event.target.matches('textarea.prompt') && key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendMessage(event.target); return; }
  const typing = event.target.closest && event.target.closest('input,textarea,[contenteditable]');
  if ((key === 'Enter' || key === ' ') && event.target.matches && event.target.matches('.sw[data-a],.rad[data-a]')) { event.preventDefault(); event.target.click(); return; }
  if (typing || event.ctrlKey || event.metaKey || event.altKey || overlay || S.device === 'phone') return;
  const low = key.toLowerCase();
  const onButton = event.target.closest && event.target.closest('button,a,[role=button]');
  if (key === '?') { shortcutsDialog(); return; }
  if (key === '/') { event.preventDefault(); focusPrompt(); return; }
  if (key === ' ' && !event.repeat && !onButton) { event.preventDefault(); listen(true); return; }
  if (low === 'c') { A.toggleSide(); return; }
  if (!P.length) return;
  if (low === 't' || low === 'b') { if (S.p) A.projectBoard(); else A.goBoard(); return; }
  if (low === 'j' || key === 'ArrowDown') { event.preventDefault(); moveSelection(1); return; }
  if (low === 'k' || key === 'ArrowUp') { event.preventDefault(); moveSelection(-1); return; }
  if (isRoot() && S.tab === 'board' && boardNow(scopeNow()) === 'today' && key === 'Enter' && !onButton) { const first = openItems(scopeNow())[0]; if (first) { event.preventDefault(); A.openItem(null, first.id); } return; }
  const i = S.v === 'thread' && S.p ? itemFor(proj(S.p), threadOf(proj(S.p), S.t)) : shownItemNow();
  if (!i || i.done) return;
  const n = Number.parseInt(key, 10);
  if (i.steps && (!Number.isNaN(n) || key === 'Enter')) {
    const s = stepNow(i);
    if (!Number.isNaN(n) && s.kind === 'choice' && s.opts[n - 1]) A.wzPick(null, i.id, n - 1);
    if (key === 'Enter' && !onButton) { event.preventDefault(); focusStep(i); }
    return;
  }
  if (!Number.isNaN(n) && i.opts[n - 1]) { answer(i.id, n - 1); return; }
  if (S.v !== 'item') return;
  if (low === 'o' && i.t) { A.openThread(null, i.p, i.t); return; }
  if (key === 'Enter' && !onButton) { event.preventDefault(); answer(i.id, 0); return; }
  if (low === 'e' || low === 's') { A.later(null, i.id); return; }
  if (low === 'a' || low === 'r') { event.preventDefault(); dcFocus(i.id, low === 'a' ? 'ask' : 'answer'); return; }
  if ((key === 'ArrowLeft' || key === 'ArrowRight') && layoutOf(i) === 'focus') { const at = S.focusAt[i.id] ?? recOf(i); S.focusAt[i.id] = (at + (key === 'ArrowRight' ? 1 : i.opts.length - 1)) % i.opts.length; render(); }
});
document.addEventListener('keyup', (event) => { if (event.key === ' ' && S.talk === 'listening') listen(false); });

/* What keeps moving is changed in place, so nothing else on the page is drawn again. */
setInterval(() => {
  if (paused()) return;
  tick += 1;
  const find = (id) => { const [pid, tid] = id.split('.'); const p = proj(pid); return p ? threadOf(p, tid) : null; };
  $$('[data-step]').forEach((n) => { const t = find(n.dataset.step); if (t && t.st === 'working') n.textContent = stepOf(t); });
  $$('[data-elapsed]').forEach((n) => { const t = find(n.dataset.elapsed); if (t && t.st === 'working') n.textContent = elapsedOf(t); });
  $$('[data-steps]').forEach((n) => { const t = find(n.dataset.steps); if (!t || t.st !== 'working') return; const steps = Array.from({ length: Math.min(4, t.steps.length) }, (_, k) => t.steps[(tick + t.title.length - k + t.steps.length * 9) % t.steps.length]); n.innerHTML = steps.map((s, k) => `<li class="${k === 0 ? 'now' : ''}">${k === 0 ? ic('loader', 'spin') : ic('check')}<code>${esc(s)}</code></li>`).join(''); });
}, 2600);
