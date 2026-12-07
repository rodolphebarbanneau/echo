/* ── While you read up the page, the fold over the composer keeps to its one line; at the end it opens again ── */
document.addEventListener('scroll', (event) => {
  const box = event.target;
  if (!box.classList || !(box.classList.contains('dt-scroll') || box.id === 'scroll')) return;
  const holder = box.closest('.dt') || box.closest('.th-main');
  if (holder) holder.classList.toggle('reading', box.scrollHeight - box.scrollTop - box.clientHeight > 140);
}, true);

Object.assign(A, {
  /* As T3 Code's single choice: the click shows, then the next step comes. */
  wzPick: (el, id, n) => {
    const i = itemOf(id), s = stepNow(i);
    (S.pqAt || (S.pqAt = {}))[id] = +n;
    render();
    setTimeout(() => { S.pqAt[id] = undefined; if (stepNow(i) === s) wzNext(i, s.opts[+n].label); }, 200);
  },
  wzBack: (el, id) => { const w = wzOf(itemOf(id)); w.at = Math.max(0, w.at - 1); render(); focusStep(itemOf(id)); },
  wzGo: (el, id, n) => { wzOf(itemOf(id)).at = +n; render(); focusStep(itemOf(id)); },
  wzRaw: () => { S.wzRaw = !S.wzRaw; render(); },
  wzReveal: (el) => { const field = el.closest('.dc-secret').querySelector('input'); field.type = field.type === 'password' ? 'text' : 'password'; el.innerHTML = ic(field.type === 'password' ? 'eye' : 'eyeOff'); },
});
