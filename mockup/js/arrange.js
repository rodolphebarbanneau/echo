/* ── Arranging a board. While editing, each widget lies on a tile. The one under the pointer or in focus
      shows its bar, its sizes and the way off the board, and a handle on its right edge. A widget is carried under
      the pointer while the others dim and glide aside from the place it will take. Its right edge follows the
      pointer and the widget takes the nearest of its three sizes. The keyboard does the same. ── */
Object.assign(ICONS, {
  blocks: '<rect width="7" height="7" x="14" y="3" rx="1"/><path d="M10 21V8a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5a1 1 0 0 0-1-1H3"/>',
});
const GLIDE = 'cubic-bezier(.2,.8,.2,1)';
const arr = { drag: null, size: null, easing: null, lifted: null };
const editBoard = () => $('#main .board.edit');
const boardItems = (board) => [...board.children].filter((n) => n.matches('.w[data-w]'));
const pageScroller = () => $('#main .page') || document.scrollingElement;
const SIZE_CLASSES = ['w-s', 'w-m', 'w-l', 'w-xl'];
const sizeNow = (n) => (n.classList.contains('w-xl') ? 'xl' : n.classList.contains('w-l') ? 'l' : 's');
const sizeKey = (id) => `${boardKey(scopeNow(), boardNow(scopeNow()))}:${id}`;
const placeOf = (n) => `place ${boardItems(n.parentElement).indexOf(n) + 1} of ${boardItems(n.parentElement).length}`;

function announce(text) {
  let live = $('#arrLive');
  if (!live) { live = document.createElement('div'); live.id = 'arrLive'; live.className = 'sr-only'; live.setAttribute('aria-live', 'assertive'); document.body.append(live); }
  live.textContent = text;
}
const glideOn = (n) => { n.style.transition = calm ? 'none' : `transform 280ms ${GLIDE}, opacity 180ms`; n.style.transform = ''; };
/* One change to the board, drawn as movement: each widget starts where it was and glides to where it now is.
   Returns where each one now lies, untouched by the animation, to aim the next move at. */
function glide(board, change) {
  const nodes = boardItems(board), from = new Map(nodes.map((n) => [n, n.getBoundingClientRect()]));
  change();
  nodes.forEach((n) => { n.style.transition = 'none'; n.style.transform = 'none'; });
  const to = new Map(nodes.map((n) => [n, n.getBoundingClientRect()]));
  nodes.forEach((n) => { const a = from.get(n), b = to.get(n), dx = a.left - b.left, dy = a.top - b.top; n.style.transform = dx || dy ? `translate(${dx}px,${dy}px)` : ''; });
  board.getBoundingClientRect();
  nodes.forEach(glideOn);
  return to;
}
/* The same for a change that redraws the board: the widgets are matched by name across the redraw. */
function glideRedraw(change) {
  const before = editBoard(), from = before ? new Map(boardItems(before).map((n) => [n.dataset.w, n.getBoundingClientRect()])) : null;
  change();
  const board = editBoard();
  if (!from || !board) return;
  const moved = boardItems(board).filter((n) => {
    const a = from.get(n.dataset.w), b = n.getBoundingClientRect();
    if (!a) { n.classList.add('landed'); return false; }
    if (a.left === b.left && a.top === b.top) return false;
    n.style.transition = 'none'; n.style.transform = `translate(${a.left - b.left}px,${a.top - b.top}px)`;
    return true;
  });
  board.getBoundingClientRect();
  moved.forEach(glideOn);
}
function commitOrder(board) {
  const scope = scopeNow(), list = boardList(scope, boardNow(scope));
  list.splice(0, list.length, ...boardItems(board).map((n) => n.dataset.w));
}
/* Scrolls only the board's own page: scrollIntoView would also scroll whatever holds the app, a frame's parent included. */
function reveal(n) {
  const box = pageScroller(), r = n.getBoundingClientRect(), b = box.getBoundingClientRect(), pad = 40;
  const by = r.top < b.top + pad ? r.top - b.top - pad : r.bottom > b.bottom - pad ? r.bottom - b.bottom + pad : 0;
  if (by) box.scrollBy({ top: by, behavior: calm ? 'auto' : 'smooth' });
}
const refocus = (id) => { const n = $(`.board.edit [data-w="${id}"]`); if (n) n.focus({ preventScroll: true }); return n; };
function setSizeClass(n, k) {
  n.classList.remove(...SIZE_CLASSES); n.classList.add(`w-${k}`);
  [...n.querySelectorAll('.w-seg button')].forEach((b, at) => { const on = SIZE_ORDER[at] === k; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
}

/* ── Carrying ── */
function liftWidget(d) {
  const r = d.n.getBoundingClientRect(), box = d.board.getBoundingClientRect();
  const ghost = d.n.cloneNode(true);
  ghost.classList.add('w-ghost');
  ['data-w', 'tabindex', 'aria-label', 'aria-roledescription'].forEach((a) => ghost.removeAttribute(a));
  Object.assign(ghost.style, { left: `${r.left - box.left}px`, top: `${r.top - box.top}px`, width: `${r.width}px`, height: `${r.height}px`, transformOrigin: `${d.x0 - r.left}px ${d.y0 - r.top}px` });
  d.board.append(ghost);
  Object.assign(d, { live: true, ghost, rect: r, next0: d.n.nextElementSibling, scroll0: pageScroller().scrollTop, boardW: box.width, moved: 0 });
  d.n.classList.add('w-slot');
  d.board.classList.add('arranging');
  document.documentElement.classList.add('grabbing');
  d.rects = new Map(boardItems(d.board).map((n) => [n, n.getBoundingClientRect()]));
  d.scroll1 = d.scroll0;
  requestAnimationFrame(() => ghost.classList.add('up'));
  autoScroll(d);
  announce(`${WIDGETS[d.id].title} picked up.`);
}
function carry(d) {
  const shift = pageScroller().scrollTop - d.scroll0;
  d.ghost.style.transform = `translate(${d.x - d.x0}px,${d.y - d.y0 + shift}px) scale(1.025)`;
  const t = aimAt(d);
  if (t) placeSlot(d, t);
}
/* Which widget the pointer is over, read from where the widgets lie rather than where they are drawn mid-glide,
   so the board never chases itself. The far half of a widget puts the slot after it. */
function aimAt(d) {
  const shift = pageScroller().scrollTop - d.scroll1;
  let lowest = null;
  for (const [n, r] of d.rects) {
    const top = r.top - shift, bottom = r.bottom - shift;
    if (!lowest || bottom > lowest.bottom) lowest = { n, bottom };
    if (n === d.n || d.x < r.left - 14 || d.x > r.right + 14 || d.y < top - 16 || d.y > bottom + 16) continue;
    const wide = r.width > d.boardW * 0.66;
    return { n, after: wide ? d.y > (top + bottom) / 2 : d.x > (r.left + r.right) / 2 };
  }
  return lowest && d.y > lowest.bottom + 16 && lowest.n !== d.n ? { n: lowest.n, after: true } : null;
}
function placeSlot(d, t) {
  if (t.after ? t.n.nextElementSibling === d.n : t.n.previousElementSibling === d.n) return;
  const now = performance.now();
  if (now - d.moved < 90) return;
  d.moved = now;
  d.rects = glide(d.board, () => d.board.insertBefore(d.n, t.after ? t.n.nextElementSibling : t.n));
  d.scroll1 = pageScroller().scrollTop;
}
/* Near the top or the bottom of the page, the page scrolls under the widget, faster the closer it is. */
function autoScroll(d) {
  const step = () => {
    if (arr.drag !== d) return;
    const box = pageScroller(), r = box.getBoundingClientRect(), edge = 64;
    const v = d.y < r.top + edge ? -Math.ceil((r.top + edge - d.y) / 4) : d.y > r.bottom - edge ? Math.ceil((d.y - r.bottom + edge) / 4) : 0;
    if (v) { box.scrollTop += v; carry(d); }
    d.raf = requestAnimationFrame(step);
  };
  d.raf = requestAnimationFrame(step);
}
function settle(cancel) {
  const d = arr.drag;
  arr.drag = null;
  cancelAnimationFrame(d.raf);
  if (cancel) glide(d.board, () => d.board.insertBefore(d.n, d.next0));
  d.n.style.transition = 'none'; d.n.style.transform = 'none';
  const r = d.n.getBoundingClientRect(), shift = pageScroller().scrollTop - d.scroll0;
  d.ghost.classList.add('down');
  d.ghost.style.transition = calm ? 'none' : `transform 240ms ${GLIDE}`;
  d.ghost.style.transform = `translate(${r.left - d.rect.left}px,${r.top - d.rect.top + shift}px)`;
  arr.easing = d;
  setTimeout(() => {
    /* A redraw that changes nothing leaves the board as it is, so what the move added is taken off by hand. */
    d.ghost.remove(); d.n.classList.remove('w-slot'); d.board.classList.remove('arranging');
    document.documentElement.classList.remove('grabbing');
    if (!cancel) commitOrder(d.board);
    arr.easing = null; arr.pending = false;
    render();
    const n = refocus(d.id);
    if (n && !cancel) n.classList.add('landed');
    announce(cancel ? `${WIDGETS[d.id].title} put back.` : `${WIDGETS[d.id].title} moved to ${n ? placeOf(n) : 'its place'}.`);
  }, calm ? 0 : 250);
}

/* ── Sizing, by the right edge. The edge follows the pointer; each third of the board it crosses is one size.
      Past the smallest or the largest it gives a little, then holds. ── */
function startResize(event, board, n) {
  event.preventDefault();
  const had = SIZE_CLASSES.filter((c) => n.classList.contains(c)), widths = {};
  SIZE_ORDER.forEach((k) => { n.classList.remove(...SIZE_CLASSES); n.classList.add(`w-${k}`); widths[k] = n.getBoundingClientRect().width; });
  n.classList.remove(...SIZE_CLASSES); n.classList.add(...had);
  const start = sizeNow(n);
  arr.size = { board, n, id: n.dataset.w, x0: event.clientX, step: Math.max(120, (widths.xl - widths.s) / 2), at0: SIZE_ORDER.indexOf(start), now: start, start, rest: 0 };
  board.classList.add('arranging'); n.classList.add('sizing');
  document.documentElement.classList.add('resizing');
}
function resizeTo(x) {
  const z = arr.size, dx = x - z.x0, last = SIZE_ORDER.length - 1;
  const at = Math.max(0, Math.min(last, z.at0 + Math.round(dx / z.step)));
  let rest = dx - (at - z.at0) * z.step;
  if ((at === 0 && rest < 0) || (at === last && rest > 0)) rest = Math.sign(rest) * Math.min(14, Math.abs(rest) * 0.14);
  if (SIZE_ORDER[at] !== z.now) { z.now = SIZE_ORDER[at]; glide(z.board, () => setSizeClass(z.n, z.now)); }
  z.rest = rest;
  z.n.style.setProperty('--rz', `${rest}px`);
}
function endResize(cancel) {
  const z = arr.size;
  arr.size = null;
  document.documentElement.classList.remove('resizing');
  if (cancel && z.now !== z.start) glide(z.board, () => setSizeClass(z.n, z.start));
  if (!cancel) SIZES[sizeKey(z.id)] = z.now;
  let over = false;
  const done = () => { if (over) return; over = true; z.n.classList.remove('sizing'); z.n.style.removeProperty('--rz'); z.board.classList.remove('arranging'); arr.easing = null; arr.pending = false; render(); refocus(z.id); announce(`${WIDGETS[z.id].title}: ${SIZE_NAMES[cancel ? z.start : z.now]}.`); };
  if (calm || !z.rest) { done(); return; }
  arr.easing = z;
  const t0 = performance.now();
  const ease = () => {
    if (over) return;
    const p = Math.min(1, (performance.now() - t0) / 200);
    z.n.style.setProperty('--rz', `${z.rest * (1 - p) ** 3}px`);
    if (p < 1) requestAnimationFrame(ease); else done();
  };
  requestAnimationFrame(ease);
  setTimeout(done, 320);
}

/* ── The pointer ── */
document.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || arr.easing) return;
  const board = editBoard(), n = board && event.target.closest('.w[data-w]');
  if (!n || n.parentElement !== board) return;
  if (event.target.closest('.w-rz')) { startResize(event, board, n); return; }
  if (event.target.closest('button, a, input, textarea, select')) return;
  arr.drag = { board, n, id: n.dataset.w, x0: event.clientX, y0: event.clientY, x: event.clientX, y: event.clientY, live: false };
});
document.addEventListener('pointermove', (event) => {
  const d = arr.drag;
  if (d) {
    d.x = event.clientX; d.y = event.clientY;
    if (!d.live) { if (Math.hypot(d.x - d.x0, d.y - d.y0) < 5) return; liftWidget(d); }
    event.preventDefault();
    carry(d);
    return;
  }
  if (arr.size) resizeTo(event.clientX);
});
document.addEventListener('pointerup', () => { if (arr.drag) { if (arr.drag.live) settle(false); else arr.drag = null; } if (arr.size) endResize(false); });
document.addEventListener('pointercancel', () => { if (arr.drag) { if (arr.drag.live) settle(true); else arr.drag = null; } if (arr.size) endResize(true); });
/* While a widget is carried or sized, nothing redraws the board under it: a redraw waits for it to be put down. */
const renderBeforeArrange = render;
render = () => { if ((arr.drag && arr.drag.live) || arr.size || arr.easing) { arr.pending = true; return; } renderBeforeArrange(); };

/* ── The keyboard ── */
function kbDrop(board, n, id, back) {
  if (back) glide(board, () => board.insertBefore(n, arr.lifted.next0)); else commitOrder(board);
  arr.lifted = null;
  n.classList.remove('kb-lift'); board.classList.remove('arranging');
  if (!back) n.classList.add('landed');
  n.focus({ preventScroll: true });
  announce(back ? `${WIDGETS[id].title} put back.` : `${WIDGETS[id].title} put down, ${placeOf(n)}.`);
}
document.addEventListener('keydown', (event) => {
  const n = event.target.closest && event.target.closest('.board.edit > .w[data-w]');
  const stop = () => { event.preventDefault(); event.stopPropagation(); };
  if (event.key === 'Escape' && arr.drag && arr.drag.live) { stop(); settle(true); return; }
  if (event.key === 'Escape' && arr.size) { stop(); endResize(true); return; }
  if (!n || event.target !== n) {
    if (event.key === 'Escape' && S.edit && !arr.lifted && !$('#overlays').children.length && !event.target.closest('input,textarea')) { stop(); A.toggleEdit(); }
    return;
  }
  const board = n.parentElement, key = event.key, id = n.dataset.w, lifted = arr.lifted && arr.lifted.n === n, w = WIDGETS[id];
  if (key === ' ' || key === 'Enter') {
    stop();
    if (lifted) kbDrop(board, n, id, false);
    else { arr.lifted = { n, next0: n.nextElementSibling }; n.classList.remove('landed'); n.classList.add('kb-lift'); board.classList.add('arranging'); announce(`${w.title} picked up, ${placeOf(n)}. The arrows move it, Space puts it down, Escape puts it back.`); }
    return;
  }
  if (key === 'Escape' && lifted) { stop(); kbDrop(board, n, id, true); return; }
  if (lifted && ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(key)) {
    stop();
    const back = key === 'ArrowLeft' || key === 'ArrowUp', sib = back ? n.previousElementSibling : n.nextElementSibling;
    if (sib && sib.matches('.w[data-w]')) { glide(board, () => board.insertBefore(n, back ? sib : sib.nextElementSibling)); n.focus({ preventScroll: true }); reveal(n); announce(placeOf(n)); }
    return;
  }
  if (!lifted && event.shiftKey && (key === 'ArrowLeft' || key === 'ArrowRight')) {
    stop();
    const at = SIZE_ORDER.indexOf(sizeNow(n));
    A.setSize(null, id, SIZE_ORDER[Math.max(0, Math.min(SIZE_ORDER.length - 1, at + (key === 'ArrowRight' ? 1 : -1)))]);
    return;
  }
  if (!lifted && (key === 'Delete' || key === 'Backspace')) { stop(); if (w.builtin) A.hideWidget(null, id); else A.removeWidget(null, id); }
}, true);

const awayBefore = { hide: A.hideWidget, remove: A.removeWidget, show: A.showWidget, toggle: A.toggleEdit };
Object.assign(A, {
  /* A size picked in the bar: the board makes room as it does under the pointer, and the widget keeps the focus,
     so its bar stays where the next press is. */
  setSize: (el, id, k) => {
    const board = editBoard(), n = board && $(`[data-w="${id}"]`, board);
    SIZES[sizeKey(id)] = k;
    if (!n) { render(); return; }
    glide(board, () => setSizeClass(n, k));
    n.focus({ preventScroll: true });
    reveal(n);
    announce(`${WIDGETS[id].title}: ${SIZE_NAMES[k]}.`);
  },
  hideWidget: (el, id) => glideRedraw(() => awayBefore.hide(el, id)),
  removeWidget: (el, id) => glideRedraw(() => awayBefore.remove(el, id)),
  showWidget: (el, id) => glideRedraw(() => awayBefore.show(el, id)),
  toggleEdit: () => {
    arr.lifted = null;
    awayBefore.toggle();
    const board = editBoard();
    if (board) { board.classList.add('fresh'); setTimeout(() => board.classList.remove('fresh'), 700); }
  },
});

/* ── For the presets of the address: a widget under the pointer, mid-move, mid-resize, or lifted from the keyboard ── */
function arrangeDemo(kind) {
  S.edit = true; render();
  const board = editBoard(), from = $('[data-w="running"]', board), to = $('[data-w="landed"]', board);
  if (!board || !from || !to) return;
  const page = pageScroller();
  page.scrollTop = to.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop - 110;
  if (kind === 'hot') { to.classList.add('hot'); return; }
  if (kind === 'kb') { to.focus({ preventScroll: true }); to.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })); to.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); return; }
  if (kind === 'resize') { const edge = to.getBoundingClientRect().right + 14; startResize({ preventDefault() {}, clientX: edge }, board, to); resizeTo(edge + arr.size.step * 0.36); return; }
  const r = from.getBoundingClientRect(), x0 = r.left + 120, y0 = r.top + 30, t = to.getBoundingClientRect();
  arr.drag = { board, n: from, id: 'running', x0, y0, x: x0, y: y0, live: false };
  liftWidget(arr.drag);
  Object.assign(arr.drag, { x: t.left + 150, y: t.top + 150 });
  carry(arr.drag);
  cancelAnimationFrame(arr.drag.raf);
}
