/* ── A thread's title opens what can be done to it; a decision is answered from one composer over the page ── */

/* T3 Code's thread menu: what left the page's top, then setting the thread aside. */
function threadMenu(anchor) {
  const p = S.p ? proj(S.p) : null, t = threadOf(p, S.t);
  const id = `${p ? p.id : 'loose'}.${t.id}`, held = settleHold('t', id);
  menu(anchor, [
    ...(p && t.st === 'waiting' ? [{ label: 'Start now', icon: 'play', hint: 'Without waiting', run: () => { closeOverlays(); A.startNow(null, p.id, t.id); } }] : []),
    { label: 'Rename', icon: 'pen', run: () => { closeOverlays(); A.soon(null, 'Renames the thread in place, as a double click on its title does'); } },
    { label: 'Open in T3 Code', icon: 'external', run: () => { closeOverlays(); A.soon(null, 'Opens the same thread in T3 Code'); } },
    { label: 'Terminal', icon: 'terminal', on: S.drawer, run: () => { closeOverlays(); A.toggleDrawer(); } },
    { sep: true },
    { label: 'Snooze', icon: 'alarm', run: () => rowSnoozeMenu(anchor, 't', id) },
    { label: 'Settle', icon: 'check', hint: held ? held.charAt(0).toUpperCase() + held.slice(1) : '', run: () => { closeOverlays(); A.rowSettle(null, 't', id); } },
  ], { width: 260 });
  anchor.setAttribute('aria-expanded', 'true');
}
const closeOverlaysOnce = closeOverlays;
closeOverlays = () => { closeOverlaysOnce(); const title = $('.th-name[aria-expanded=true]'); if (title) title.setAttribute('aria-expanded', 'false'); };

/* The decision's composer: answer in your own words, or ask about it first, by its mode. */
function dcFocus(id, mode) {
  (S.dcMode || (S.dcMode = {}))[id] = mode;
  render();
  const box = $(`[data-form=dc][data-item="${id}"] .dc-prompt`);
  if (box) box.focus();
}
function dcSubmit(form) {
  const id = form.dataset.item, box = $('.dc-prompt', form), text = box.value.trim();
  const step = itemOf(id);
  if (step.steps && dcModeOf(step) !== 'ask') { box.value = ''; stepSubmit(step, text); return; }
  if (!text) { box.focus(); return; }
  box.value = '';
  if (dcModeOf(itemOf(id)) === 'ask') { askQuestion(id, text); return; }
  const attached = S.attached && S.attached[id];
  answer(id, 0, text);
  if (attached) toast('<b>Sent back</b>', [['Undo', restore]]);
}
/* A choice that asks for your own words opens the composer in its answering mode. */
function askReply(id) {
  if (S.device !== 'phone' && !(S.v === 'item' && S.key === `i:${id}`)) A.openItem(null, id);
  dcFocus(id, 'answer');
}
document.addEventListener('submit', (event) => {
  const form = event.target.closest('[data-form=dc]');
  if (form) { event.preventDefault(); dcSubmit(form); }
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || !event.target.matches || !event.target.matches('.dc-prompt')) return;
  event.preventDefault();
  event.stopPropagation();
  dcSubmit(event.target.closest('form'));
}, true);

/* While something waits on you in a thread, what you type there answers it, as in T3 Code. */
const sendOnce = sendMessage;
sendMessage = (input) => {
  const p = S.p ? proj(S.p) : null;
  const i = input && input.id === 'tprompt' && p ? itemFor(p, threadOf(p, S.t)) : null;
  const text = input ? input.value.trim() : '';
  if (i && i.steps && dcModeOf(i) !== 'ask') { input.value = ''; stepSubmit(i, text); return; }
  if (!i || !text) { sendOnce(input); return; }
  input.value = '';
  answer(i.id, 0, text);
};

/* The page scrolls on behind the composer: it keeps room under its end for the composer's height. */
function grow(field) { field.style.height = 'auto'; field.style.height = `${Math.min(field.scrollHeight, 160)}px`; }
document.addEventListener('input', (event) => { if (event.target.matches && event.target.matches('textarea.dc-prompt, textarea.prompt')) grow(event.target); });
const renderBeforeFoot = render;
render = () => {
  renderBeforeFoot();
  $$('textarea.dc-prompt').forEach(grow);
  const foot = $('#detail .dt-call.dk'), scroll = $('#detail .dt-scroll');
  if (foot && scroll) scroll.style.setProperty('--foot', `${foot.offsetHeight + 20}px`);
  const dock = $('#dock .dock-in');
  if (dock && $('#scroll')) $('#scroll').style.setProperty('--dock', `${dock.offsetHeight + 40}px`);
};

Object.assign(A, {
  threadMenu: (el) => threadMenu(el),
  /* While you read up the page the fold keeps to one line; pressing it takes you back to the end, where it opens. */
  pqToggle: (el, id, where) => {
    const reading = el && el.closest('.reading');
    if (reading) { const box = $('.dt-scroll', reading) || $('#scroll', reading); if (box) box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' }); return; } (S.pqOpen || (S.pqOpen = {}))[id] = !pqIsOpen(itemOf(id), where); render(); },
  /* As T3 Code's single choice: the click shows, then answers. */
  pqPick: (el, id, n) => { (S.pqAt || (S.pqAt = {}))[id] = +n; render(); setTimeout(() => { S.pqAt[id] = undefined; answer(id, +n); }, 200); },
  dcMode: (el, id) => dcFocus(id, dcModeOf(itemOf(id)) === 'ask' ? 'answer' : 'ask'),
});
