/* ── Presets: `do=<name>` in the address opens the page in a state that takes a hand to reach, to show it or to
      photograph it. ── */
function seedChat(i) {
  const log = chatOf(i), asked = log.filter((m) => m.r === 'user').length;
  suggestionsOf(i).slice(0, Math.max(0, 2 - asked)).forEach((q) => log.push({ r: 'user', text: q }, { r: 'ai', text: replyFor(i, q) }));
}
const openCard = () => (S.key && S.key.startsWith('i:') ? itemOf(S.key.slice(2)) : S.v === 'thread' && S.p ? itemFor(proj(S.p), threadOf(proj(S.p), S.t)) : null);
const PRESETS = {
  edit: () => { S.edit = true; render(); },
  hot: () => arrangeDemo('hot'), drag: () => arrangeDemo('drag'), resize: () => arrangeDemo('resize'), kb: () => arrangeDemo('kb'),
  widgets: () => A.openWidgets(), heartbeat: () => openSetup('heartbeat'), bredit: () => { openSetup('heartbeat'); S.brEdit = 'evening'; render(); },
  say: () => sayDemo('prs'), peek: () => peekDemo(),
  pqopen: () => { const i = openCard(); if (i) { (S.pqOpen || (S.pqOpen = {}))[i.id] = true; render(); } },
  askmode: () => { const i = openCard(); if (!i) return; (S.dcMode || (S.dcMode = {}))[i.id] = 'ask'; seedChat(i); render(); scrollChat(); },
  read: () => { const box = $('.dt-scroll') || $('#scroll'); if (box) box.scrollTop = (box.scrollHeight - box.clientHeight) * (Number(LAUNCH.get('at')) || 0.4); },
  wz: () => { const i = openCard(); if (i && i.steps) { wzFill(i, (Number(LAUNCH.get('n')) || 1) - 1); render(); } },
  raw: () => { S.wzRaw = true; render(); const box = $('.dt-scroll'); if (box) box.scrollTop = box.scrollHeight; },
  wzdone: () => { const i = openCard(); if (i && i.steps) { wzFill(i, i.steps.length); wzFinish(i); } },
};
if (PRESETS[LAUNCH.get('do')]) setTimeout(PRESETS[LAUNCH.get('do')], 80);
