/* ── Speaking and briefings. A widget's speaker asks the orchestrator for a few sentences about what it
      shows: they are said aloud and written in the conversation. Briefings belong to the heartbeat: at the times
      you set, a short account of what changed lands in the conversation, and is said aloud when the speaker at the
      top of the conversation is on. ── */

/* What each widget comes to, in words that fit being heard: a summary, never the widget read out. */
const counted = (rows, st) => rows.filter((r) => r[3] === st).length;
const firstCap = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const SPOKEN = {
  brief: (scope) => { const [a, b] = briefLine(scope), first = openItems(scope)[0]; return `${a} ${b}${first ? ` The first one: ${first.ask}` : ''}`; },
  byproject: () => {
    const busy = P.filter((x) => !x.quiet && openItems(x.id).length).sort((a, b) => openItems(b.id).length - openItems(a.id).length).slice(0, 3);
    return `${busy.map((x) => `${x.name} has ${word(openItems(x.id).length, 'thing')} waiting${working(x.id).length ? ` and ${word(working(x.id).length, 'thread')} at work` : ''}`).join('; ')}. The other projects need nothing from you.`;
  },
  landed: (scope) => { const l = landed(scope), mine = l.filter((x) => x.by === 'you').length; return l.length ? `${word(l.length, 'thing')} landed since ${NOW.since}. The latest is ${l[0].title}. ${mine === 1 ? 'One was your call; the rest' : mine ? `${mine} were your calls; the rest` : 'All of them'} landed within your rules.` : 'Nothing landed yet.'; },
  running: (scope) => { const w = working(scope), wait = waiting(scope); return w.length || wait.length ? `${word(w.length, 'thread')} ${w.length === 1 ? 'is' : 'are'} working${wait.length ? `, and ${wait.length} ${wait.length === 1 ? 'waits' : 'wait'} on other work` : ''}.${w[0] ? ` ${w[0].t.title} has been at it the longest.` : ''}` : 'Nothing is running.'; },
  decided: (scope) => { const d = decided(scope).filter((x) => !x.undone); return d.length ? `I made ${word(d.length, 'small call')} without asking. The biggest: ${d[0].text} Each one can be undone.` : 'Nothing was decided for you today.'; },
  next: () => `Next, at ${NOW.next[0][0]}, ${NOW.next[0][1]}. Tomorrow the VAT return is due.`,
  prs: (scope) => { const rows = PRS.filter((r) => scope === 'home' || r[6] === scope); return rows.length ? `${word(rows.length, 'pull request')} ${rows.length === 1 ? 'is' : 'are'} open. ${counted(rows, 'ok')} passed ${counted(rows, 'ok') === 1 ? 'its' : 'their'} checks${counted(rows, 'run') ? `, ${counted(rows, 'run')} ${counted(rows, 'run') === 1 ? 'is' : 'are'} still running` : ''}${counted(rows, 'wait') ? `, and ${counted(rows, 'wait')} ${counted(rows, 'wait') === 1 ? 'waits' : 'wait'} behind the offline runner build-2` : ''}.` : 'No pull request is open.'; },
  ci: (scope) => { const rows = CI.filter((r) => scope === 'home' || r[5] === scope); const bad = rows.filter((r) => r[2] === 'wait'); return `${rows.filter((r) => r[2] === 'ok').length} of ${rows.length} builds passed.${bad.length ? ` The rehearsal on ${bad[0][1]} is queued because build-2 is offline.` : ''}`; },
  usage: () => { const [a, b] = ACCOUNTS; return `${a.name} has used ${a.session}% of its session, and ${b.name} ${b.session}%. A new session starts at ${a.resets}.`; },
  calendar: () => 'Padel at 19:00 on court 3 is next. Tomorrow, the VAT return is due.',
  mail: () => 'No mail needs your answer. Three were answered today, 38 were filed with no answer needed, and five wait on others.',
  dates: () => 'The VAT return is due tomorrow. The held fare to Funchal ends on Wednesday, and the Atelier Nord workshop is on 9 December.',
  sentry: () => (S.fixed ? 'Two new errors in the last day, and eleven resolved this week.' : 'The Sentry sign-in expired yesterday, so this widget shows nothing until you sign in again.'),
  radio: () => (S.radio ? 'FIP is playing.' : 'FIP is paused. Press play to hear it live.'),
  cash: () => 'The business account holds €21,652 today, and €18,412 once the VAT is paid. It is down about €450 over the month.',
  invoices: () => 'One invoice is late: Northwind’s €1,850, by 21 days. Two from Atelier Nord are not due yet, and Meridian paid on 19 November.',
  vat: () => '€3,240 of VAT is due tomorrow. The return is ready to file.',
  lines: () => '38 new bank lines since 1 November. 31 are matched to a document, and the other 7 are being matched now.',
  frame: () => 'A frame takes 12.8 milliseconds now, down from 21.4 before the fixes.',
  issues: () => 'The next approved issue is #84, undo a sync. #83 is built but not pushed.',
  store: () => 'Before testers can install, export compliance waits on you, and the share pages stopped. The developer enrollment is done.',
  countdown: () => 'Madeira is in 82 days. One of the four bookings is done.',
  fare: () => 'The direct fare for two is €412, held until Wednesday. It was €398 a week ago.',
  hosts: () => 'Every staging host is up. The runner build-2 has been offline since 16:52.',
  goals: (scope) => { const p = proj(scope), g = leadGoal(p); return p.goals.length ? `${word(p.goals.length, 'goal')}.${g ? ` ${g.name}: ${doneOf(g)} of ${g.criteria.length} done.` : ''}` : 'No goal yet.'; },
  places: (scope) => { const p = proj(scope); return `It works in ${p.kind === 'code' ? p.repos.map((r) => r.name.split('/').pop()).join(' and ') : p.folder}, on ${p.machines.map((m) => machine(m).name).join(' and ')}.`; },
  rules: () => 'It prepares the work, then asks you to land it. Money, mail and deleting always ask.',
};
function spokenOf(id, scope) {
  const w = WIDGETS[id];
  if (SPOKEN[id]) return SPOKEN[id](scope);
  return w.src === 'Being built' ? `${w.title} is still being built.` : `${w.title}: ${w.about || `from ${w.src}`}.`;
}

/* One voice at a time. Pressing what is speaking stops it. */
function sayAloud(text, key) {
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  if (S.talk === 'speaking' && S.sayKey === key) { S.talk = 'idle'; S.sayKey = null; render(); return; }
  const run = (uid += 1), started = Date.now();
  Object.assign(S, { talk: 'speaking', sayKey: key, sayRun: run });
  render();
  /* A browser with no voice ends at once: the eye still speaks long enough to be seen. */
  const end = () => { if (S.sayRun !== run || S.talk !== 'speaking') return; const left = 1500 - (Date.now() - started); if (left > 0) { setTimeout(end, left); return; } S.talk = 'idle'; S.sayKey = null; render(); };
  if (S.quietSpeech !== true && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined') { const u = new SpeechSynthesisUtterance(text); u.rate = 1.02; u.onend = end; u.onerror = end; speechSynthesis.speak(u); }
  setTimeout(end, Math.min(22000, 2400 + text.length * 60));
}
const speak = () => sayAloud(briefLine(scopeNow()).join(' '), 'brief');

/* A message about a widget, or a briefing, says so above its text, with a speaker to hear it again. */
function msgTag(m) {
  if (!m.brief && !m.about) return '';
  const w = m.about ? WIDGETS[m.about] : null, on = S.talk === 'speaking' && S.sayKey === `m:${m.key}`;
  return `<div class="cv-tag">${ic(w ? w.icon : 'activity')}<b>${w ? esc(w.title) : `${esc(m.brief)} briefing`}</b><span>${w ? 'summed up' : 'Heartbeat'}</span>
    ${m.key ? `<button class="cv-say ${on ? 'on' : ''}" data-a="sayMsg:${m.key}" data-tip="${on ? 'Stop' : 'Hear it again'}" aria-label="${on ? 'Stop' : 'Hear it again'}">${ic(on ? 'stop' : 'volume')}</button>` : ''}</div>`;
}
const msgByKey = (key) => Object.values(CONVO).flat().find((m) => m.key === key);

/* ── The briefings, in Settings, Heartbeat. Each has a moment, what it covers, a length and whether it is heard. ── */
const BRIEFINGS = [
  { id: 'morning', name: 'Morning', on: true, when: 'first', after: '06:00', days: 'Every day', scope: 'home', length: 'short', voice: 'speaker', last: '08:05' },
  { id: 'midday', name: 'Midday', on: true, when: 'at', at: '13:00', days: 'Weekdays', scope: 'home', length: 'line', voice: 'speaker', last: '13:10' },
  { id: 'back', name: 'Coming back', on: true, when: 'away', away: '2 hours', days: 'Every day', scope: 'home', length: 'short', voice: 'speaker', last: '17:42' },
  { id: 'evening', name: 'End of the day', on: true, when: 'at', at: '18:30', days: 'Weekdays', scope: 'home', length: 'long', voice: 'speaker', next: 'today at 18:30' },
  { id: 'standup', name: 'Loftline stand-up', on: true, when: 'at', at: '09:20', days: 'Weekdays', scope: 'loftline', length: 'long', voice: 'always', next: 'tomorrow at 09:20' },
  { id: 'hours', name: 'Through the day', on: false, when: 'every', every: '2 hours', from: '09:00', to: '18:00', days: 'Weekdays', scope: 'home', length: 'line', voice: 'never', changed: true },
];
const WHEN = [['first', 'First open of the day'], ['away', 'Coming back'], ['every', 'Every few hours'], ['at', 'At a time']];
const LENGTHS = [['line', 'One sentence'], ['short', 'About 30 seconds'], ['long', 'About a minute']];
const VOICES = [['speaker', 'When the speaker is on'], ['always', 'Always aloud'], ['never', 'Written only']];
const named = (list, key) => (list.find(([k]) => k === key) || list[0])[1];
const scopeName = (scope) => (scope === 'home' ? 'All projects' : proj(scope).name);
function whenText(b) {
  const days = b.days === 'Every day' ? 'every day' : b.days === 'Weekdays' ? 'on weekdays' : `on ${b.days.toLowerCase()}`;
  if (b.when === 'first') return `The first time you open Echo each day, after ${b.after}`;
  if (b.when === 'away') return `When you come back after ${b.away} or more away`;
  if (b.when === 'every') return `Every ${b.every} from ${b.from} to ${b.to}, ${days}${b.changed ? ', only when something changed' : ''}`;
  return `At ${b.at}, ${days}`;
}
function briefingText(b) {
  const scope = b.scope, [a, c] = briefLine(scope), first = openItems(scope)[0];
  if (b.length === 'line') return `${a} ${c}`;
  const lead = b.when === 'away' ? `You were away ${NOW.away}. ` : b.when === 'first' ? 'Good morning. ' : '';
  const start = first ? ` Start with this: ${first.ask}` : '';
  if (b.length === 'short') return `${lead}${a} ${c}${start}`;
  const run = working(scope);
  return `${lead}${a} ${c}${start} ${run.length ? `${word(run.length, 'thread')} ${run.length === 1 ? 'is' : 'are'} still working, and ${run[0].t.title} is the longest.` : 'Nothing is running.'} ${decided(scope).length ? `I made ${word(decided(scope).length, 'small call')} for you; each can be undone.` : ''}`.trim();
}
/* A briefing is a message from Echo, or from the project's orchestrator, and is heard as its setting says. */
function runBriefing(b, { quiet = false } = {}) {
  const key = `b${uid += 1}`, text = briefingText(b), first = openItems(b.scope)[0];
  say(b.scope, { r: 'echo', at: NOW.time, brief: b.name, key, text, item: b.length === 'line' || !first ? undefined : first.id });
  b.last = NOW.time;
  const aloud = !quiet && (b.voice === 'always' || (b.voice === 'speaker' && PREFS.speak));
  if (aloud) sayAloud(text, `m:${key}`); else render();
  return { key, aloud };
}

/* A choice drawn as a list under its button, inside the settings, which stay open. */
function stPick(el, choices, current, done) {
  $('#overlays .st-pop')?.remove();
  const r = el.getBoundingClientRect(), pop = document.createElement('div'), width = Math.max(200, r.width);
  pop.className = 'menu st-pop';
  pop.style.cssText = `left:${Math.min(r.left, innerWidth - width - 8)}px;top:${r.bottom + 4}px;width:${width}px`;
  choices.forEach((value) => { const b = document.createElement('button'); b.innerHTML = `<span>${esc(value)}</span>${current === value ? ic('check', 'chk') : ''}`; b.addEventListener('click', () => { pop.remove(); done(value); }); pop.append(b); });
  $('#overlays').append(pop);
}
const brById = (id) => BRIEFINGS.find((b) => b.id === id);
const brSeg = (b, field, list) => `<span class="st-seg">${list.map(([key, label]) => `<button class="${b[field] === key ? 'on' : ''}" data-a="brSet:${b.id}:${field}:${key}">${label}</button>`).join('')}</span>`;
const brSel = (b, field, choices) => `<button class="st-sel sm" data-a="brPick:${b.id}:${field}:${choices.map(encodeURIComponent).join('|')}">${esc(b[field])}${ic('down')}</button>`;
function briefingEditor(b) {
  const moment = { first: ['after', brSel(b, 'after', ['05:00', '06:00', '07:00', '08:00'])], away: ['after', brSel(b, 'away', ['1 hour', '2 hours', '4 hours', 'a night'])],
    every: ['every', `${brSel(b, 'every', ['1 hour', '2 hours', '3 hours', '4 hours'])}<span class="br-w">from</span>${brSel(b, 'from', ['08:00', '09:00', '10:00'])}<span class="br-w">to</span>${brSel(b, 'to', ['17:00', '18:00', '19:00', '20:00'])}<button class="br-check ${b.changed ? 'on' : ''}" data-a="brFlip:${b.id}:changed">${ic('check')}Only when something changed</button>`],
    at: ['at', `${brSel(b, 'at', ['08:30', '09:20', '12:30', '13:00', '18:30', '21:00'])}<span class="br-w">on</span>${brSel(b, 'days', ['Every day', 'Weekdays', 'Mondays', 'Fridays'])}`] }[b.when];
  const scopes = ['All projects', ...P.filter((x) => !x.quiet && x.id !== 'system').map((x) => x.name)];
  return `<div class="br-edit">
    <label>Name</label><div class="br-ctl"><input class="br-name" data-br="${b.id}" value="${esc(b.name)}" aria-label="Name of the briefing" autocomplete="off"></div>
    <label>When</label><div class="br-ctl">${brSeg(b, 'when', WHEN)}</div>
    <label></label><div class="br-ctl">${b.when === 'away' ? '<span class="br-w">after</span>' : b.when === 'first' ? '<span class="br-w">not before</span>' : ''}${moment[1]}</div>
    <label>About</label><div class="br-ctl"><button class="st-sel sm" data-a="brScope:${b.id}:${scopes.map(encodeURIComponent).join('|')}">${esc(scopeName(b.scope))}${ic('down')}</button><span class="br-w">${b.scope === 'home' ? 'In the conversation of All projects' : `In ${esc(proj(b.scope).name)}’s conversation, from its orchestrator`}</span></div>
    <label>Length</label><div class="br-ctl">${brSeg(b, 'length', LENGTHS)}</div>
    <label>Heard</label><div class="br-ctl">${brSeg(b, 'voice', VOICES)}</div>
    <div class="br-foot"><button class="btn sm" data-a="brRun:${b.id}">${ic('play')}Brief me now</button><button class="btn sm ghost t-red" data-a="brDel:${b.id}">${ic('trash')}Delete</button><span class="grow"></span><button class="btn sm primary" data-a="brEdit:${b.id}">Done</button></div></div>`;
}
function briefingRow(b) {
  const open = S.brEdit === b.id;
  const when = b.on ? (b.next ? `Next ${b.next}` : b.last ? `Last at ${b.last}` : 'Not yet') : 'Off';
  const sub = `${esc(whenText(b))}. ${esc(scopeName(b.scope))} · ${named(LENGTHS, b.length).toLowerCase()} · ${named(VOICES, b.voice).toLowerCase()}`;
  return `<div class="br-row ${open ? 'open' : ''} ${b.on ? '' : 'off'}">${settingRow(`<span class="st-name">${b.scope === 'home' ? ic('activity') : mono(proj(b.scope))}${esc(b.name)}<em class="br-when">${esc(when)}</em></span>`, sub,
    `<button class="btn sm ghost" data-a="brEdit:${b.id}" aria-expanded="${open}">${open ? 'Close' : 'Edit'}</button><button class="tg ${b.on ? 'on' : ''}" role="switch" aria-checked="${b.on}" aria-label="${esc(b.name)}" data-a="brToggle:${b.id}"><i></i></button>`)}${open ? briefingEditor(b) : ''}</div>`;
}
function heartbeatSection() {
  return [
    settingGroup('Heartbeat', [
      settingRow('Look at every thread', 'How often the orchestrators read every thread.', settingChoice('beat', ['Every 15 minutes', 'Every 5 minutes', 'Every 30 minutes', 'Every hour'])),
      settingRow('Last look', `At 17:40: read ${word(working('home').length + waiting('home').length, 'thread')}, made one action and decided one thing for you.`, '<button class="btn sm" data-a="beatNow">Look now</button>'),
      settingRow('Quiet hours', 'No briefing is said aloud and no sound plays. Actions still collect, and briefings are still written.', settingChoice('quiet', ['22:00 to 07:30', '23:00 to 08:00', 'Off']))]),
    settingGroup('Briefings', BRIEFINGS.map(briefingRow), `<button class="btn sm" data-a="brAdd">${ic('plus')}Add a briefing</button>`),
    settingGroup('Where briefings go', [
      settingRow('In the conversation', 'Each briefing is also written as a message.', '<button class="btn sm" data-a="brShow">Show the last one</button>'),
      settingRow('Said aloud', 'For briefings set to “When the speaker is on”.', settingSwitch('speak'))])].join('');
}
Object.assign(PREFS, { beat: 'Every 15 minutes', quiet: '22:00 to 07:30' });

/* The name is kept when it is left, not at each key, so the field keeps its focus while it is typed. */
document.addEventListener('change', (event) => { const b = event.target.dataset && event.target.dataset.br && brById(event.target.dataset.br); if (b) { b.name = event.target.value.trim() || b.name; render(); } });
Object.assign(A, {
  sayWidget: (el, id) => {
    const key = `w:${id}`;
    if (S.talk === 'speaking' && S.sayKey === key) { sayAloud('', key); return; }
    const scope = scopeNow(), text = spokenOf(id, scope), log = convoOf(scope), last = log[log.length - 1];
    if (!(last && last.about === id)) say(scope, { r: 'echo', at: NOW.time, about: id, key: `s${uid += 1}`, text });
    sayAloud(text, key);
    if (!S.sideOpen) toast(`<b>${esc(WIDGETS[id].title)}</b> <span>${esc(text)}</span>`, [['Show in the conversation', () => { S.sideOpen = true; render(); }]]);
  },
  sayMsg: (el, key) => { const m = msgByKey(key); if (m) sayAloud(m.text, `m:${key}`); },
  beatNow: () => toast('<b>Looked at every thread</b> <span>Nothing new since 17:40: no action to add.</span>'),
  brEdit: (el, id) => { S.brEdit = S.brEdit === id ? null : id; render(); },
  brToggle: (el, id) => { const b = brById(id); b.on = !b.on; render(); },
  brSet: (el, id, field, value) => { const b = brById(id); b[field] = value; if (field === 'when') Object.assign(b, { after: b.after || '06:00', away: b.away || '2 hours', every: b.every || '2 hours', from: b.from || '09:00', to: b.to || '18:00', at: b.at || '12:30', days: b.days || 'Weekdays' }); render(); },
  brFlip: (el, id, field) => { const b = brById(id); b[field] = !b[field]; render(); },
  brPick: (el, id, field, list) => { const b = brById(id); stPick(el, list.split('|').map(decodeURIComponent), b[field], (value) => { b[field] = value; render(); }); },
  brScope: (el, id, list) => { const b = brById(id); stPick(el, list.split('|').map(decodeURIComponent), scopeName(b.scope), (value) => { b.scope = value === 'All projects' ? 'home' : P.find((x) => x.name === value).id; render(); }); },
  brAdd: () => { const b = { id: `br${uid += 1}`, name: 'New briefing', on: true, when: 'at', at: '12:30', days: 'Weekdays', scope: 'home', length: 'short', voice: 'speaker' }; BRIEFINGS.push(b); S.brEdit = b.id; render(); },
  brDel: (el, id) => { const at = BRIEFINGS.findIndex((b) => b.id === id), [b] = BRIEFINGS.splice(at, 1); S.brEdit = null; render(); toast(`<b>Deleted</b> <span>${esc(b.name)}</span>`, [['Undo', () => { BRIEFINGS.splice(at, 0, b); render(); }]]); },
  brRun: (el, id) => { const b = brById(id), { aloud } = runBriefing(b); toast(`<b>${esc(b.name)} briefing</b> <span>In ${b.scope === 'home' ? 'the conversation of All projects' : `${esc(proj(b.scope).name)}’s conversation`}${aloud ? ', and said aloud' : ''}.</span>`, [['Show it', () => A.brShow(null, b.scope)]]); },
  brShow: (el, scope = 'home') => {
    closeOverlays();
    const view = scope === 'home' ? { v: 'home', p: null } : { v: 'project', p: scope };
    if (scopeNow() !== scope) go({ ...view, tab: 'board', board: 'today', t: null, g: null, key: null });
    S.sideOpen = true; render();
    const all = $$('#cvLog [data-key]').filter((n) => /^b/.test(n.dataset.key) || msgByKey(n.dataset.key)?.brief), last = all[all.length - 1];
    if (last) { last.scrollIntoView({ block: 'center' }); last.classList.add('flash'); }
  },
});

/* For the presets of the address: a widget summed up, written and drawn as speaking, without a voice. */
function sayDemo(id) {
  S.quietSpeech = true;
  const page = $('#main .page'), n = $(`[data-w="${id}"]`);
  if (page && n) page.scrollTop += n.getBoundingClientRect().top - page.getBoundingClientRect().top - 80;
  A.sayWidget(null, id);
}

/* The briefing of 17:42 says what the board says, in whichever situation the mock-up opens on. */
CONVO.home.filter((m) => m.key === 'b2').forEach((m) => {
  let text = null;
  Object.defineProperty(m, 'text', { enumerable: true, configurable: true, get: () => text || (text = briefingText(brById('back'))), set: (value) => { text = value; } });
});
