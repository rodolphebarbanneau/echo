/* ── A decision made of steps: asked one at a time over the composer, as T3 Code asks several questions in one
      pending input (its count, then Previous and Next). Each step takes the input it needs. ── */
const wzOf = (i) => { const all = S.wz || (S.wz = {}); return all[i.id] || (all[i.id] = { at: 0, vals: {} }); };
const stepNow = (i) => i.steps[Math.min(wzOf(i).at, i.steps.length - 1)];
const STEP_WORD = { value: 'A value to paste', secret: 'A secret, kept in Bitwarden', choice: 'A choice', text: 'A text to check' };
function stepShown(i, s) {
  const v = wzOf(i).vals[s.id];
  if (v === undefined) return STEP_WORD[s.kind];
  return s.kind === 'secret' ? '•••••••••••• saved to Bitwarden' : v;
}
function stepHold(i) {
  const s = stepNow(i);
  if (s.kind === 'choice') return 'Or answer in your own words';
  if (s.kind === 'text') return 'Write it, or press Enter to keep the draft';
  return wzOf(i).vals[s.id] !== undefined && s.kind === 'secret' ? 'Saved to Bitwarden. Paste a new one to replace it' : s.hold;
}
const focusStep = (i) => { const field = $(`[data-form=dc][data-item="${i.id}"] .dc-prompt`) || $('#tprompt'); if (field) field.focus(); };
/* Each answer moves on to the next step still open; the last one sends them all. */
function wzNext(i, value) {
  const w = wzOf(i);
  w.vals[stepNow(i).id] = value;
  const first = i.steps.findIndex((x) => w.vals[x.id] === undefined);
  if (first < 0) { wzFinish(i); return; }
  const after = i.steps.findIndex((x, n) => n > w.at && w.vals[x.id] === undefined);
  w.at = after >= 0 ? after : first;
  render();
  focusStep(i);
}
function wzFinish(i) {
  answer(i.id, 0);
  i.answer = `All ${COUNT[i.steps.length].toLowerCase()} sent to the thread`;
  render();
}
function stepSubmit(i, text) {
  const s = stepNow(i), saved = wzOf(i).vals[s.id];
  const value = text || (saved !== undefined ? saved : s.kind === 'text' ? s.draft : '');
  if (!value) { focusStep(i); return; }
  if (s.kind === 'secret' && text) toast('<b>Saved to Bitwarden</b> <span>banter/asc-api-key</span>');
  wzNext(i, value);
}
/* For the presets of the address: answers already given to the steps before the n-th. */
function wzFill(i, upto) {
  const w = wzOf(i);
  i.steps.slice(0, upto).forEach((s) => { w.vals[s.id] = s.kind === 'choice' ? s.opts[0].label : s.kind === 'text' ? s.draft : s.sample; });
  w.at = Math.min(upto, i.steps.length - 1);
}

/* The fold over the composer: the step's short header and, folded, its question; open, its question, a line on
   where to find the answer, and its choices when it has some. */
function stepsFoldHTML(i, where, note) {
  const w = wzOf(i), s = stepNow(i), open = pqIsOpen(i, where);
  const picked = S.pqAt ? S.pqAt[i.id] : undefined;
  const row = `<button type="button" class="pq-row" data-a="pqToggle:${i.id}:${where}" title="${open ? 'Hide the step' : 'Show the step'}"><span class="pq-head">${esc(s.head)}</span><i class="pq-sep"></i><span class="pq-q">${esc(s.q)}</span><span class="grow"></span><span class="pq-count">${w.at + 1}/${i.steps.length}</span>${ic('up', 'pq-chev')}${pqActs(i, where)}</button>`;
  const prog = `<div class="wz-prog" aria-hidden="true">${i.steps.map((x, n) => `<i class="${w.vals[x.id] !== undefined ? 'done' : ''} ${n === w.at ? 'now' : ''}"></i>`).join('')}</div>`;
  const body = `<div class="pq-body"><p class="pq-text">${esc(s.q)}</p><p class="pq-help">${esc(s.help)}</p>
    ${s.kind === 'choice' ? optRows(s.opts, picked, `wzPick:${i.id}`) : ''}
    ${s.link || s.safe ? `<div class="wz-extra">${s.link ? `<button type="button" class="wz-link" data-a="soon:Opens App Store Connect in your browser">${ic('external')}${esc(s.link)}</button>` : ''}${s.safe ? `<p class="wz-safe">${ic('lock')}<span>${esc(s.safe)}</span></p>` : ''}</div>` : ''}</div>`;
  return `<div class="pq steps ${open ? 'open' : ''}">${row}${prog}${note}${open ? body : ''}</div>`;
}
/* On the decision's page: the steps as a list you can go back to, and what the thread said, folded. */
function stepsListHTML(i) {
  const w = wzOf(i);
  const rows = i.steps.map((s, n) => {
    const done = w.vals[s.id] !== undefined, now = n === w.at && !i.done;
    return `<li class="${done ? 'done' : ''} ${now ? 'now' : ''}"><button data-a="wzGo:${i.id}:${n}" ${i.done ? 'disabled' : ''}><span class="wz-n">${done ? ic('check') : n + 1}</span><span class="wz-t"><b>${esc(s.q)}</b><small class="${s.kind === 'value' && done ? 'mono-v' : ''}">${esc(stepShown(i, s))}</small></span>${now ? '<em>Now</em>' : ''}</button></li>`;
  }).join('');
  return dsec(`${COUNT[i.steps.length]} steps, read from the thread’s answer`, `<ol class="wz-list">${rows}</ol>`);
}
const replyHTML = (m) => `${m.paras.map((x) => `<p>${rich(x)}</p>`).join('')}<ol>${m.list.map((x) => `<li>${rich(x)}</li>`).join('')}</ol>${m.after ? `<p>${rich(m.after)}</p>` : ''}`;
function rawHTML(i) {
  const t = threadOf(proj(i.p), i.t), m = (t.msgs || []).find((x) => x.r === 'reply');
  if (!m) return '';
  return dsec('What the thread said', `<div class="wz-raw ${S.wzRaw ? 'open' : ''}">${S.wzRaw ? replyHTML(m) : `<p>${rich(m.paras[0])}</p>`}<button class="wz-more" data-a="wzRaw">${S.wzRaw ? 'Fold it' : `Read its whole answer, ${m.list.length} points`}</button></div>`, `<span class="wz-src">${ic('message')}${esc(t.title)}, ${esc(t.ago)} ago</span>`);
}
