/* ── What a decision's controls do ── */
function snooze(id, n) {
  const i = itemOf(id);
  if (!i || i.done) return;
  const choice = (S.snz || [])[n] || ['Tomorrow morning', '09:00', 'tomorrow at 09:00'];
  const auto = i.undoable && S.snzAuto;
  closeOverlays();
  snapshot();
  const scope = scopeNow(), at = openItems(scope).findIndex((x) => x.id === id);
  i.snoozed = choice[2]; i.autoTake = auto;
  advance(scope, at, id);
  render();
  toast(`<b>Snoozed</b> <span>It comes back ${esc(choice[2])}${auto ? `, and “${esc(i.opts[recOf(i)].label)}” is taken then if you have not answered` : ''}. It is under Snoozed in the list.</span>`, [['Undo', restore]]);
}
function askQuestion(id, text) {
  const i = itemOf(id), log = chatOf(i);
  log.push({ r: 'user', text }, { r: 'typing' });
  render();
  scrollChat();
  setTimeout(() => {
    const at = log.findIndex((m) => m.r === 'typing');
    if (at >= 0) log.splice(at, 1, { r: 'ai', text: replyFor(i, text) });
    render();
    scrollChat();
  }, 1100);
}
function scrollChat() {
  const under = $('#detail .dt-scroll');
  if (under && $('#disc')) under.scrollTop = under.scrollHeight;
  const side = $('#cvLog.about');
  if (side) side.scrollTop = side.scrollHeight;
}
function sizeWidget(id) {
  const scope = scopeNow(), key = `${boardKey(scope, boardNow(scope))}:${id}`;
  const order = ['s', 'l', 'xl'], now = sizeOf(scope, id, id);
  SIZES[key] = order[(order.indexOf(now === 'm' ? 's' : now) + 1) % order.length];
  render();
}
function hideWidget(id) {
  const scope = scopeNow(), board = boardNow(scope), list = boardList(scope, board), hidden = hiddenOf(scope, board);
  const at = list.indexOf(id);
  if (at < 0) return;
  list.splice(at, 1); hidden.push(id);
  render();
  toast(`<b>${esc(WIDGETS[id].title)} hidden</b>`, [['Undo', () => { hidden.splice(hidden.indexOf(id), 1); list.splice(at, 0, id); render(); }]]);
}
function showWidget(id) {
  const scope = scopeNow(), board = boardNow(scope), list = boardList(scope, board), hidden = hiddenOf(scope, board);
  const h = hidden.indexOf(id);
  if (h >= 0) hidden.splice(h, 1);
  if (!list.includes(id)) list.push(id);
  closeOverlays();
  render();
  const node = $(`.board [data-w="${id}"]`);
  if (node) { node.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' }); node.classList.add('flash'); }
}

Object.assign(A, {
  goBoard: () => go({ v: 'home', p: null, tab: 'board', board: 'today', t: null, g: null, key: null }),
  projectBoard: () => go({ v: 'project', tab: 'board', board: 'today', t: null, g: null, key: null }),
  board: (el, id) => go({ v: S.p ? 'project' : 'home', tab: 'board', board: id, t: null, g: null, key: null }),
  fold: (el, ...parts) => { const fallback = parts.pop() === '1'; const key = parts.join(':'); S.open[key] = !isOpen(key, fallback); render(); },
  wake: (el, id) => { const i = itemOf(id); i.snoozed = undefined; render(); toast(`<b>Back in Actions</b> <span>${esc(i.ask)}</span>`); },
  later: (el, id) => { const anchor = $('.snz-btn'); if (anchor) snoozeMenu(anchor, id); },
  snoozeMenu: (el, id) => snoozeMenu(el, id),
  snooze: (el, id, n) => snooze(id, +n),
  focusOpt: (el, id, n) => { S.focusAt[id] = +n; render(); },
  listOpt: (el, id, n) => { S.listAt[id] = +n; render(); },
  askQ: (el, id, q) => askQuestion(id, decodeURIComponent(q)),
  attachChat: (el, id) => { (S.attached || (S.attached = {}))[id] = true; render(); toast('<b>Added to your answer</b>'); },
  detachChat: (el, id) => { S.attached[id] = false; render(); },
  rethink: (el, id) => { const i = itemOf(id); i.rethinking = true; render(); toast('<b>Sent to the thread</b>'); },
  sizeWidget: (el, id) => sizeWidget(id),
  hideWidget: (el, id) => hideWidget(id),
  showWidget: (el, id) => showWidget(id),
  newWidget: () => widgetGallery(),
});
