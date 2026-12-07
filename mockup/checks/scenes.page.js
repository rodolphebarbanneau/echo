const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = { demo: S.demo, scenario: S.scenario, scenes: 0, bad: [] };
const box = (el) => { const r = el.getBoundingClientRect(), l = el.closest('#obList'), c = l ? l.getBoundingClientRect() : null; return c ? [r.left, Math.max(r.top, c.top), r.right, Math.min(r.bottom, c.bottom)] : [r.left, r.top, r.right, r.bottom]; };
const hit = (a, b, pad = 0) => a[0] < b[2] - pad && b[0] < a[2] - pad && a[1] < b[3] - pad && b[1] < a[3] - pad;
/* A body is a disc: a name lies over it only when it comes nearer its middle than its edge. */
const onDisc = (a, d) => { const cx = (d[0] + d[2]) / 2, cy = (d[1] + d[3]) / 2, r = (d[2] - d[0]) / 2 - 1.5; return Math.hypot(Math.max(a[0] - cx, 0, cx - a[2]), Math.max(a[1] - cy, 0, cy - a[3])) < r; };
const seen = (sel) => [...document.querySelectorAll(sel)].filter((el) => { const n = el.closest('.ob-n'); return el.getClientRects().length && (!n || +n.style.opacity > 0.5) && getComputedStyle(el).opacity !== '0' && box(el)[3] - box(el)[1] > 1; });
const say = (el) => el.textContent.trim().slice(0, 22);
const check = async (name, run) => {
  try { run(); await wait(50); obStep(16); } catch (e) { out.bad.push(`${name}: ${e.message}`); return; }
  out.scenes += 1;
  const s = box(document.querySelector('#orbit'));
  const off = [...ORB.nodes.entries()].filter(([k, e]) => !e.gone && e.near && !e.list && !k.startsWith('p:') && (e.tx < 0 || e.ty < 0 || e.tx > ORB.W || e.ty > ORB.H)).map(([k]) => k);
  if (off.length) out.bad.push(`${name}: outside ${off.join(',')}`);
  const odd = document.querySelector('#orbit').innerText.match(/undefined|NaN|\[object/);
  if (odd) out.bad.push(`${name}: “${odd[0]}”`);
  seen('.ob-nm, .ob-l.always').forEach((el) => { const b = box(el); if (b[0] < s[0] - 1 || b[2] > s[2] + 1 || b[1] < s[1] - 1 || b[3] > s[3] + 1) out.bad.push(`${name}: off the screen “${say(el)}”`); });
  const names = seen('.ob-nm, .ob-proj .ob-l.always, .ob-tag .ob-l, .ob-goal.row .ob-l, .ob-row .ob-l, .ob-goal.tab .ob-l, .ob-wk .ob-l, .ob-cx .ob-l'), discs = seen('.ob-act:not(.ob-row) .ob-b, .ob-proj:not(.corner) .ob-b, .ob-eye .ob-b, .ob-stack .ob-b, .ob-tag .ob-b'), fixed = seen('#obVoice > *, .ob-brief, .ob-pbrief, .ob-crumb');
  names.forEach((a, i) => {
    names.slice(i + 1).forEach((b) => { if (hit(box(a), box(b), 1)) out.bad.push(`${name}: “${say(a)}” over “${say(b)}”`); });
    discs.forEach((d) => { if (d.closest('.ob-n') !== a.closest('.ob-n') && onDisc(box(a), box(d))) out.bad.push(`${name}: “${say(a)}” over the body of ${d.closest('.ob-n').dataset.id}`); });
    fixed.forEach((b) => { if (hit(box(a), box(b), 1)) out.bad.push(`${name}: “${say(a)}” over ${b.className || b.tagName}`); });
  });
};
await check('home', () => A.orbGo(null, 'home'));
for (const p of obActive()) { await check(`home, ${p.id} in focus`, () => { ORB.hot = p.id; orbRender(); }); if (ORB.hot !== p.id) out.bad.push(`home: ${p.id} did not take the focus, ${ORB.hot} has it`); }
await check('home, nothing in focus', () => A.orbCalm());
if (ORB.hot !== null || document.querySelector('.ob-proj.hot')) out.bad.push('home: something is still in focus');
if (obIdle().length) { await check('inside the idle cluster', () => A.orbGroup(null, 'g-idle')); A.orbGroup(null, ''); }
for (const g of obGroups()) { await check('inside ' + g.name, () => A.orbGroup(null, g.id)); for (const q of g.group) await check('inside ' + g.name + ', ' + q.id + ' in focus', () => { ORB.hot = q.id; orbRender(); }); A.orbGroup(null, ''); }
for (const p of P.filter((x) => !x.settled)) {
  await check(`project ${p.id}`, () => A.orbGo(null, 'project', p.id));
  if (ORB.level !== 'project') out.bad.push(`project ${p.id}: level ${ORB.level}`);
  if (!document.querySelector('.ob-crumb button[data-a="orbGo:home"]')) out.bad.push(`project ${p.id}: no way back`);
  const marks = document.querySelectorAll('.ob-act:not(.ob-row)').length, open = openItems(p.id).length;
  if (marks !== Math.min(open, 14)) out.bad.push(`project ${p.id}: ${marks} marks drawn for ${open} actions`);
  for (const tab of obTabsOf(p)) {
    await check(`project ${p.id}, ${tab}`, () => A.orbTab(null, p.id, tab));
    if (document.querySelector('.ob-pgr')) out.bad.push(`project ${p.id}, ${tab}: a "more" button is still there`);
    const L = ORB.list, room = L ? L.bottom - L.top : 0, most = L ? Math.max(0, L.height - room) : 0;
    if (!L) out.bad.push(`project ${p.id}, ${tab}: no list`);
    if (L && (most > 0.5) !== document.querySelector('#obBar').classList.contains('on')) out.bad.push(`project ${p.id}, ${tab}: the thumb shows ${document.querySelector('#obBar').classList.contains('on')} for ${Math.round(most)} px to scroll`);
    for (let n = 0; L && n < 4 && ORB.syTo < most - 0.5; n += 1) await check(`project ${p.id}, ${tab}, scrolled ${n + 1}`, () => { ORB.syTo = Math.min(most, ORB.syTo + room * 0.85); });
    if (L && most > 0.5) { const last = [...ORB.nodes.values()].filter((e) => e.list && !e.gone && e.hit).sort((a, b) => b.ty - a.ty)[0]; if (Math.abs(ORB.sy - most) > 1 || last.y + last.hit[3] > L.bottom) out.bad.push(`project ${p.id}, ${tab}: the last row is not in sight at the end`); ORB.syTo = 0; obStep(16); }
  }
  for (const g of p.goals) {
    await check(`goal ${p.id}/${g.id}`, () => A.orbGo(null, 'goal', p.id, g.id));
    if (ORB.level !== 'goal') out.bad.push(`goal ${g.id}: level ${ORB.level}`);
    if (document.querySelectorAll('.ob-row').length !== g.criteria.length) out.bad.push(`goal ${g.id}: ${document.querySelectorAll('.ob-row').length} rows for ${g.criteria.length} checks`);
    const lit = [...ORB.dials.entries()].filter(([, d]) => !d.gone && !d.t.mute).map(([k]) => k);
    /* On a small, tall page a goal is its checks alone: the project and its rings are not drawn there. */
    if (!(ORB.turn && ORB.small) && lit.join() !== `d:${p.id}.${g.id}`) out.bad.push(`goal ${g.id}: lit rings ${lit.join()}`);
  }
}
for (const i of openItems('home')) {
  await check(`action ${i.id}`, () => { A.orbGo(null, 'home'); A.orbGo(null, 'item', i.id); });
  if (ORB.level !== 'action') { out.bad.push(`action ${i.id}: level ${ORB.level}`); continue; }
  const sc = document.querySelector('.ob-sc'), st = document.querySelector('#obStage');
  /* On a tall page the words scroll over the answers, which keep their place under them. */
  if (!ORB.turn && Math.abs(sc.getBoundingClientRect().height - st.getBoundingClientRect().height) > 2) out.bad.push(`action ${i.id}: the content does not scroll over the whole height`);
}
A.orbGo(null, 'home'); await wait(30);
let answered = 0;
for (let n = 0; n < 24 && openItems('home').length; n += 1) {
  const i = openItems('home')[0];
  A.orbGo(null, 'item', i.id); await wait(30);
  if (i.steps) { for (let k = 0; k < i.steps.length && !i.done; k += 1) { const s = stepNow(i); if (s.kind === 'choice') { A.wzPick(null, i.id, 0); await wait(260); } else stepSubmit(i, s.kind === 'text' ? '' : 'abc'); await wait(40); } }
  else { const at = i.opts.findIndex((o) => !o.ask && !o.later); A.orbPick(null, i.id, Math.max(0, at)); await wait(50); if (!i.done) { answer(i.id, 0, 'ok'); await wait(40); } }
  if (i.done) answered += 1; else { out.bad.push(`could not answer ${i.id}`); break; }
}
const head = document.querySelector('.ob-brief h1');
out.answered = `${answered} answered one after the other, ${openItems('home').length} left, ends on ${ORB.level}, headline “${head ? head.textContent : ''}”`;
return out;
