/* ── Previous and next, on an action's page: where this action sits among those that wait, then both arrows as
      one outlined control. The card an arrow leads to shows under it on hover. ── */
function pagerHTML(list, at) {
  if (at < 0 || list.length < 2) return '';
  const n = list.length;
  const step = (d, item, icon, label, key) => `<button class="pg-step" data-a="step:${d}" ${item ? `data-peek="${item.id}" data-peek-label="${label}" data-peek-key="${key}"` : 'disabled'} aria-label="${label} action${item ? `: ${esc(item.ask)}` : ''}" aria-keyshortcuts="${key}">${ic(icon)}</button>`;
  return `<div class="pager" role="group" aria-label="Action ${at + 1} of ${n}">${step(-1, list[at - 1], 'left', 'Previous', 'K')}<span class="pg-count"><b>${at + 1}</b><i>/</i>${n}</span>${step(1, list[at + 1], 'right', 'Next', 'J')}</div>`;
}

/* The card an arrow leads to, as the list shows it. */
const peek = { x: -1, y: -1 };
function peekShow(el) {
  const item = itemOf(el.dataset.peek);
  let box = $('#peek');
  if (!item) { if (box) box.classList.remove('on'); return; }
  if (!box) { box = document.createElement('div'); box.id = 'peek'; box.setAttribute('aria-hidden', 'true'); document.body.append(box); }
  box.innerHTML = `<div class="peek-head"><span>${esc(el.dataset.peekLabel)}</span>${el.dataset.peekKey ? `<kbd>${el.dataset.peekKey}</kbd>` : ''}</div><ul class="rows tiles">${needCard(item, scopeNow())}</ul>`;
  box.classList.add('on');
  const r = el.getBoundingClientRect(), w = box.offsetWidth;
  box.style.left = `${Math.max(8, Math.min(r.right - w, innerWidth - w - 8))}px`;
  box.style.top = `${r.bottom + 6}px`;
}
const peekHide = () => { const box = $('#peek'); if (box) box.classList.remove('on'); };
document.addEventListener('pointerover', (event) => {
  const el = event.target.closest('[data-peek]');
  if (el && !el.disabled) peekShow(el); else peekHide();
});
document.addEventListener('pointermove', (event) => { peek.x = event.clientX; peek.y = event.clientY; }, { passive: true });
/* Pressed again and again, the arrow stays under the pointer: what it leads to now shows in its place. */
const renderBeforePager = render;
render = () => {
  renderBeforePager();
  const under = peek.x >= 0 ? document.elementFromPoint(peek.x, peek.y) : null, el = under && under.closest('[data-peek]');
  if (el && !el.disabled) peekShow(el); else peekHide();
};

/* For the presets of the address: an arrow as it is when pointed at. */
function peekDemo() {
  const el = $('#header .pg-step:not([disabled]):last-child') || $('#header .pg-step:not([disabled])');
  if (el) peekShow(el);
}
