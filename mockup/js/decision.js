/* ── A decision's page. The options take the layout their content needs; a side chat lets you ask
      before you answer; snoozing sets it aside until a time or a moment. ── */
const layoutOf = (i) => i.layout || 'tiles';
const recOf = (i) => Math.max(0, i.opts.findIndex((o) => o.rec));

/* Pictures an option can carry. */
const hourX = (h) => ((h - 6) / 18) * 100;
function dayVisual(n, big = false) {
  const d = FLIGHT_DAYS[n];
  const ticks = (big ? [6, 9, 12, 15, 18, 21, 24] : [6, 12, 18, 24]).map((h) => `<i class="dv-tick" style="left:${hourX(h)}%"><span>${String(h % 24).padStart(2, '0')}:00</span></i>`).join('');
  const legs = d.legs.map(([a, b, kind]) => `<i class="dv-leg ${kind}" style="left:${hourX(a)}%;width:${hourX(b) - hourX(a)}%"></i>`).join('');
  const late = d.land > 20;
  return `<div class="dv ${big ? 'big' : ''}"><div class="dv-top"><b>${esc(d.day)}</b><span class="${late ? 't-amber' : ''}">${esc(d.label)}${d.stop ? ` · ${esc(d.stop)}` : ''}</span></div>
    <div class="dv-track">${ticks}<i class="dv-desk" style="left:${hourX(20)}%"><span>Car desk closes</span></i>${legs}<i class="dv-land ${late ? 'late' : ''}" style="left:${hourX(d.land)}%"></i></div></div>`;
}
const ICON_ART = {
  room: '<rect width="100" height="100" rx="23" fill="#151216"/><path d="M30 78V44a20 20 0 0 1 40 0v34Z" fill="#f472b6"/><path d="M44 78V52a6 6 0 0 1 12 0v26Z" fill="#151216"/><path d="M76 40a16 16 0 0 1 0 22" fill="none" stroke="#f9a8d4" stroke-width="5" stroke-linecap="round"/>',
  waves: '<rect width="100" height="100" rx="23" fill="#f472b6"/><path d="M24 30h52a8 8 0 0 1 8 8v22a8 8 0 0 1-8 8H48l-13 11v-11H24a8 8 0 0 1-8-8V38a8 8 0 0 1 8-8Z" fill="#fff"/><path d="M38 42v14M50 38v22M62 44v10" stroke="#f472b6" stroke-width="4" stroke-linecap="round"/>',
  letter: '<rect width="100" height="100" rx="23" fill="#f472b6"/><path d="M30 18h14v26a20 20 0 1 1-14 19Zm14 45a9 9 0 1 0 18 0a9 9 0 1 0-18 0Z" fill="#151216" fill-rule="evenodd"/><path d="M26 64c8-7 14 7 22 0s14 7 22 0s10 4 12 2" fill="none" stroke="#f472b6" stroke-width="4" stroke-linecap="round"/>',
};
const iconSvg = (id, size) => `<svg class="appicon" width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true">${ICON_ART[id]}</svg>`;
const OTHER_ICONS = ['#3b82f6', '#10b981', '#f59e0b'];
const homeRow = (id, size, tone) => `<div class="homes ${tone}">${OTHER_ICONS.map((c) => `<span class="homes-app" style="--c:${c};width:${size}px;height:${size}px"></span>`).join('')}${iconSvg(id, size)}</div>`;
function iconVisual(id, big = false) {
  return big
    ? `<div class="iv big">${iconSvg(id, 148)}<div class="iv-homes"><small>On a light home screen</small>${homeRow(id, 56, 'light')}<small>On a dark one, at the smallest size</small>${homeRow(id, 40, 'dark')}</div></div>`
    : `<div class="iv">${iconSvg(id, 96)}<div class="iv-homes">${homeRow(id, 30, 'light')}${homeRow(id, 30, 'dark')}</div></div>`;
}
function visualOf(o, big = false) {
  if (!o.visual) return '';
  const [kind, arg] = o.visual.split(':');
  return kind === 'day' ? dayVisual(+arg, big) : kind === 'icon' ? iconVisual(arg, big) : kind === 'cover' ? coverVisual(arg, big) : '';
}
const longOf = (o) => (o.long || [o.hint]).map((p) => `<p>${rich(p)}</p>`).join('');
const factsOf = (o) => (o.facts ? `<dl class="ofacts">${o.facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : '');
const recTag = (o) => (o.rec ? `<em class="rec">${ic('sparkles')}Recommended</em>` : '');
const chooseBtn = (i, n, o) => `<button class="btn ${n === recOf(i) ? 'primary' : ''}" data-a="answer:${i.id}:${n}">Choose ${esc(o.label)}<kbd>${n + 1}</kbd></button>`;

/* The options, in the layout chosen for them. Tiles stay in the foot; the others are the page's content. */
function optionsHTML(i, layout) {
  if (i.done || layout === 'tiles') return '';
  if (layout === 'columns') return dsec('The options', `<div class="ocols n${Math.min(i.opts.length, 3)}">${i.opts.map((o, n) => `<div class="ocol ${o.rec ? 'rec' : ''}">
    ${o.visual ? `<div class="ocol-vis">${visualOf(o)}</div>` : ''}
    <div class="ocol-top"><kbd>${n + 1}</kbd><b>${esc(o.label)}</b></div>${recTag(o)}
    <div class="otext">${longOf(o)}</div>${factsOf(o)}<span class="grow"></span>${chooseBtn(i, n, o)}</div>`).join('')}</div>`);
  if (layout === 'focus') {
    const at = S.focusAt[i.id] ?? recOf(i), o = i.opts[at];
    return dsec('The options', `<div class="ofocus">
      <div class="of-tabs" role="tablist">${i.opts.map((x, n) => `<button role="tab" class="${n === at ? 'on' : ''}" data-a="focusOpt:${i.id}:${n}"><kbd>${n + 1}</kbd><span>${esc(x.label)}</span>${x.rec ? ic('sparkles') : ''}</button>`).join('')}</div>
      <div class="of-body">${o.visual ? `<div class="of-vis">${visualOf(o, true)}</div>` : ''}<div class="of-text"><h4>${esc(o.label)}</h4>${recTag(o)}<div class="otext">${longOf(o)}</div>${factsOf(o)}<div class="of-act">${chooseBtn(i, at, o)}<span class="grow"></span><button class="tb" data-a="focusOpt:${i.id}:${(at + i.opts.length - 1) % i.opts.length}" data-tip="Previous  ←">${ic('left')}</button><span class="of-n">${at + 1} of ${i.opts.length}</span><button class="tb" data-a="focusOpt:${i.id}:${(at + 1) % i.opts.length}" data-tip="Next  →">${ic('right')}</button></div></div></div></div>`);
  }
  const at = S.listAt[i.id] ?? recOf(i);
  return dsec('The options', `<div class="olist">${i.opts.map((o, n) => `<div class="orow ${n === at ? 'open' : ''} ${o.rec ? 'rec' : ''}">
    <button class="orow-head" data-a="listOpt:${i.id}:${n}"><kbd>${n + 1}</kbd><span><b>${esc(o.label)}</b><small>${esc(o.hint)}</small></span>${o.rec ? `<em class="rec">${ic('sparkles')}Recommended</em>` : ''}${ic(n === at ? 'down' : 'right')}</button>
    ${n === at ? `<div class="orow-body">${o.visual ? `<div class="orow-vis">${visualOf(o)}</div>` : ''}<div class="otext">${longOf(o)}</div>${factsOf(o)}${chooseBtn(i, n, o)}</div>` : ''}</div>`).join('')}</div>`);
}

/* ── Asking before answering. Under the card (A) or beside it (B) it is a side chat: a fork that starts from what the
      thread knows, so the thread keeps waiting and sees none of it unless you attach it. In the thread (C), it goes
      to the thread itself, which answers and asks again. ── */
function chatOf(i) {
  if (!S.chats[i.id]) S.chats[i.id] = (i.seed || []).flatMap((n) => [{ r: 'user', text: i.side[n][0] }, { r: 'ai', text: i.side[n][1] }]);
  return S.chats[i.id];
}
const askedAlready = (i) => new Set(chatOf(i).filter((m) => m.r === 'user').map((m) => m.text));
const GENERIC_QS = ['Why do you recommend this one?', 'What happens if I wait?'];
function suggestionsOf(i) {
  const done = askedAlready(i);
  return [...(i.side || []).map(([q]) => q), ...GENERIC_QS].filter((q) => !done.has(q)).slice(0, 3);
}
function replyFor(i, text) {
  const hit = (i.side || []).find(([q]) => q === text);
  if (hit) return hit[1];
  if (text === GENERIC_QS[0]) { const o = i.opts[recOf(i)]; return `${o.label}: ${o.hint} ${i.checks ? `It also passed what was checked: ${i.checks.filter((c) => c[0] === 'ok').map((c) => c[1].toLowerCase()).join(', ')}.` : ''}`.trim(); }
  if (text === GENERIC_QS[1]) return i.due ? `It is ${i.due.toLowerCase()}. Until then nothing moves, and the thread keeps waiting.` : (i.blocks ? `${i.blocks}, so that waits too. Nothing else is held up.` : 'Nothing else is held up. The thread keeps waiting, and the rest of the project carries on.');
  return `From what the thread found: ${i.line} It did not look into that directly; ask the thread to change the options if it should.`;
}
function chatHTML(i) {
  const log = chatOf(i);
  const msgs = log.map((m) => {
    if (m.r === 'user') return `<div class="cv-user"><div class="bubble">${esc(m.text)}</div></div>`;
    if (m.r === 'typing') return `<div class="cv-ai typing">${eyeMark('sm', 'working')}<span class="shimmer">Looking at what the thread knows</span></div>`;
    return `<div class="cv-ai disc-ai"><p>${rich(m.text)}</p><div class="disc-act"><button class="btn sm ghost" data-a="attachChat:${i.id}">${ic('clip')}Add to my answer</button><button class="btn sm ghost" data-a="rethink:${i.id}">${ic('reply')}Ask the thread to change the options</button></div></div>`;
  }).join('');
  const chips = suggestionsOf(i).map((q) => `<button class="disc-q" data-a="askQ:${i.id}:${encodeURIComponent(q)}">${esc(q)}</button>`).join('');
  return `<div class="disc-log">${msgs}</div>${chips ? `<div class="disc-qs ${log.length ? '' : 'first'}">${chips}</div>` : ''}`;
}
function discussionHTML(i) {
  if (i.done) return '';
  return `<section class="dsec disc" id="disc"><h3>${ic('reply')}Before you answer</h3>${chatHTML(i)}</section>`;
}

/* ── What waits on you, as T3 Code's pending input: a fold on top of the composer. Its row names the kind and,
      folded, the question; open, the choices, each taken by a click or its number. On a decision's page the
      question is the page's title, so the fold shows only its choices. ── */
const pqIsOpen = (i, where) => (S.pqOpen && S.pqOpen[i.id] !== undefined ? S.pqOpen[i.id] : where === 'thread' || layoutOf(i) === 'tiles');
/* The choices, in one of three layouts: side by side, one line of chips, or T3 Code's list. */
const optRows = (list, picked, action) => `<div class="pq-opts">${list.map((o, n) => `<button type="button" class="pq-opt ${picked === n ? 'on' : ''}" aria-pressed="${picked === n}" data-a="${action}:${n}"><span class="pq-rad"></span><span class="pq-txt"><b>${esc(o.label)}${o.rec ? `<em>${ic('sparkles')}<span>Recommended</span></em>` : ''}</b>${o.hint && o.hint !== o.label ? `<small>${esc(o.hint)}</small>` : ''}</span>${n < 9 ? `<kbd>${n + 1}</kbd>` : ''}</button>`).join('')}</div>`;
const pqActs = (i, where) => `${where === 'thread' ? `<span role="button" tabindex="0" class="pq-act" data-a="openItem:${i.id}" data-tip="See the proof">${ic('external')}</span>` : ''}<span role="button" tabindex="0" class="pq-act snz-btn" data-a="snoozeMenu:${i.id}" data-tip="Snooze  S">${ic('clock')}</span>`;
function pqHTML(i, where, note = '') {
  if (i.steps) return stepsFoldHTML(i, where, note);
  const open = pqIsOpen(i, where), picked = S.pqAt ? S.pqAt[i.id] : undefined;
  const row = `<button type="button" class="pq-row" data-a="pqToggle:${i.id}:${where}" title="${open ? 'Hide the choices' : 'Show the choices'}"><span class="pq-head">${esc(KIND[i.kind].label)}</span><i class="pq-sep"></i><span class="pq-q">${esc(i.ask)}</span><span class="grow"></span>${ic('up', 'pq-chev')}${pqActs(i, where)}</button>`;
  return `<div class="pq ${open ? 'open' : ''}">${row}${note}${open ? `<div class="pq-body">${where === 'thread' ? `<p class="pq-text">${esc(i.ask)}</p>` : ''}${optRows(i.opts, picked, `pqPick:${i.id}`)}</div>` : ''}</div>`;
}
/* Answering, or asking about it first: a mode of the one composer, switched as T3 Code switches chat and plan.
   The composer is one line, as T3 Code's; it grows only with what you write. */
const dcModeOf = (i) => (S.dcMode && S.dcMode[i.id]) || 'answer';
function callHTML(i) {
  if (i.done) return `<footer class="dt-call dk"><div class="comp-shell"><div class="dc-done"><span class="st t-emerald">${ic('check')}Answered</span><b>${esc(i.answer || '')}</b></div></div></footer>`;
  const asking = dcModeOf(i) === 'ask';
  const p = proj(i.p), t = i.t ? threadOf(p, i.t) : null;
  const attached = S.attached && S.attached[i.id];
  const w = i.steps ? wzOf(i) : null, s = i.steps && !asking ? stepNow(i) : null;
  const last = !!s && w.at === i.steps.length - 1;
  const hold = asking ? 'Ask about it first. The thread keeps waiting' : s ? stepHold(i) : 'Answer in your own words, or pick a choice';
  const label = asking ? 'Ask about it' : s ? s.q : 'Answer in your own words';
  const saved = s ? w.vals[s.id] : undefined;
  const field = s && s.kind === 'secret'
    ? `<span class="dc-secret">${ic('lock')}<input class="dc-prompt" type="password" autocomplete="off" spellcheck="false" aria-label="${esc(label)}" placeholder="${esc(hold)}"><button type="button" class="cbtn eye" data-a="wzReveal" data-tip="Show what you pasted">${ic('eye')}</button></span>`
    : s && s.kind === 'value' ? `<input class="dc-prompt" type="text" autocomplete="off" spellcheck="false" aria-label="${esc(label)}" placeholder="${esc(hold)}" value="${esc(saved || '')}">`
    : `<textarea class="dc-prompt" rows="1" aria-label="${esc(label)}" placeholder="${esc(hold)}">${s && s.kind === 'text' ? esc(saved || s.draft) : ''}</textarea>`;
  const send = asking ? 'Ask' : last ? `Send all ${COUNT[i.steps.length].toLowerCase()}` : s ? 'Next' : 'Answer';
  const rethink = i.rethinking ? `<p class="pq-note">${ic('loader', 'spin')}<span><b>The thread is looking again.</b> It asks you again when it has; you can still answer now.</span></p>` : '';
  return `<footer class="dt-call dk"><div class="comp-shell">${pqHTML(i, 'item', rethink)}
    <form class="comp dc-comp ${asking ? 'asking' : ''} ${s ? `step-${s.kind}` : ''}" data-form="dc" data-item="${i.id}">
      ${attached ? `<span class="att">${ic('clip')}Side chat added<button type="button" data-a="detachChat:${i.id}" aria-label="Remove">${ic('x')}</button></span>` : ''}
      <div class="dc-one">${s && w.at > 0 ? `<button type="button" class="cbtn back" data-a="wzBack:${i.id}" data-tip="Previous step">${ic('left')}</button>` : ''}<button type="button" class="cbtn mode" data-a="dcMode:${i.id}" data-tip="${asking ? 'Answer instead  R' : 'Ask about it first  A'}">${ic(asking ? 'message' : 'reply')}<b>${asking ? 'Ask' : 'Answer'}</b></button>${field}<button type="button" class="cbtn mic" data-a="talk" data-tip="Hold Space to talk">${ic('mic')}</button><button class="send ${last ? 'wide' : ''}" type="submit" aria-label="${send}" data-tip="${send}  Enter">${last ? `<span>Send</span>` : ''}${ic('arrowUp')}</button></div>
    </form>
    <div class="comp-strip"><span class="s-item s-to">${t ? ic('message') : mono(p)}<span class="trunc">${esc(t ? t.title : p.name)}</span></span><span class="grow"></span>${i.rule ? `<label class="s-item s-rule"><input type="checkbox" data-rule="${i.id}" ${i.ruleOn ? 'checked' : ''}><span>Do this yourself next time: <b>${esc(i.rule)}</b></span></label>` : ''}</div>
  </div></footer>`;
}

function itemDetail(i) {
  const p = proj(i.p), t = i.t ? threadOf(p, i.t) : null;
  const layout = layoutOf(i);
  const ev = layout === 'tiles' ? i.ev : i.ev.filter((e) => e.type !== 'compare');
  return `<article class="dt" data-item="${i.id}"><div class="dt-scroll"><div class="dt-in ${layout === 'columns' || layout === 'focus' ? 'wide' : ''}">
    <div class="dt-facts top">${i.due ? `<span class="fact due">${ic('flag')}${esc(i.due)}</span>` : ''}${i.blocks ? `<span class="fact">${ic('layers')}${esc(i.blocks)}</span>` : ''}<span class="fact plain">${ic('clock')}${esc(i.age.includes(':') ? `Since ${i.age}` : `Waiting ${i.age}`)}</span>${t ? `<span class="fact plain">${ic(machine(t.machine).icon)}${ranOn(t)}</span>` : ''}${i.snoozed ? `<span class="fact plain">${ic('clock')}Snoozed, back ${esc(i.snoozed)}</span>` : ''}</div>
    <h1 class="dt-ask">${esc(i.ask)}</h1>
    <p class="dt-line">${rich(i.line)}</p>
    ${i.asked ? `<blockquote class="asked"><small>You asked</small>${esc(i.asked)}</blockquote>` : ''}
    ${i.steps ? stepsListHTML(i) : optionsHTML(i, layout)}
    ${evidenceHTML({ ...i, ev })}
    ${i.steps ? rawHTML(i) : ''}
    ${i.note ? `<p class="dt-note">${ic('shield')}${esc(i.note)}</p>` : ''}
    ${discussionHTML(i)}
  </div></div>${callHTML(i)}</article>`;
}

/* ── Snoozing: T3 Code's choices, and two of Echo's own: before a due date, and the next time you open the project. ── */
const clockPlus = (time, hours) => { const [h, m] = time.split(':').map(Number); const t = (h + hours) % 24; return `${String(t).padStart(2, '0')}:${String(m).padStart(2, '0')}`; };
function snoozeChoices(i) {
  const now = NOW.time, hour = +now.split(':')[0];
  const list = [['In 1 hour', clockPlus(now, 1), `at ${clockPlus(now, 1)}`], ['In 3 hours', clockPlus(now, 3), `at ${clockPlus(now, 3)}`]];
  if (hour < 18) list.push(['This evening', '18:00', 'at 18:00']);
  list.push(['Tomorrow morning', '09:00', 'tomorrow at 09:00'], ['Next Monday', '09:00', 'on Monday at 09:00']);
  const when = [];
  if (i.due) when.push(['Before it is due', i.due.includes('today') ? 'Today 16:00' : 'Tue 08:00', 'before it is due']);
  if (i.p !== 'system') when.push([`When I next open ${proj(i.p).name}`, '', `when you open ${proj(i.p).name}`]);
  return { list, when };
}
const WHY_NOT = { vat: 'it pays money', flight: 'it buys tickets', replies: 'it sends mail', nda: 'it sends a contract', push: 'it publishes your commits', domain: 'it pays money', ci2: 'it runs on a server', limit: 'it starts work on another account', undoplan: 'it starts three threads', alllimit: 'it changes accounts' };
function snoozeMenu(anchor, id) {
  const i = itemOf(id), { list, when } = snoozeChoices(i), first = i.opts[recOf(i)];
  closeOverlays();
  S.snz = [...list, ...when];
  const r = anchor.getBoundingClientRect(), width = 300;
  const left = Math.max(8, Math.min(r.right - width, innerWidth - width - 8));
  const row = (x, n) => `<button data-a="snooze:${id}:${n}"><span>${esc(x[0])}</span><em>${esc(x[1])}</em></button>`;
  $('#overlays').innerHTML = `<div class="scrim clear" data-a="closeOverlays"></div><div class="menu snz-menu" style="left:${left}px;bottom:${innerHeight - r.top + 6}px;width:${width}px">
    <h6>Snooze until</h6>${list.map(row).join('')}<h6>Or until</h6>${when.map((x, n) => row(x, list.length + n)).join('')}<button data-a="soon:Pick a day and a time, or a number of hours"><span>Custom…</span></button>
    <label class="snz-auto ${i.undoable ? '' : 'off'}"><input type="checkbox" ${i.undoable ? '' : 'disabled'} data-snzauto="${id}" ${S.snzAuto ? 'checked' : ''}><span>${i.undoable ? `Then take <b>${esc(first.label)}</b> if I have not answered` : `Never taken for you: ${WHY_NOT[id] || 'it cannot be undone'}`}</span></label></div>`;
}
