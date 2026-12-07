/* ── Settings open as one dialog over the page, drawn as T3 Code's: its sections listed on the left under a
      search, the section on the right under its path, each part a titled group of rows, each row a title, a
      sentence and a control. Every way in (your menu, Search, a notice) opens it at its section. ── */
const PREFS = { alertAsks: 'Alert with sound', toastLanded: false, needsOrder: 'By urgency', showIdle: true, openAtLogin: false, reopen: true, confirmSettle: true, confirmStop: true, quit: 'Hold',
  density: 'Comfortable', eye: true, speak: true, wake: true, voice: 'Warm', mic: 'System default', model: 'Opus 5.5', effort: 'High', codex: false, moveRunning: true };
const SETTINGS_NAV = [
  [null, [['general', 'sliders', 'General'], ['appearance', 'palette', 'Appearance'], ['voice', 'mic', 'Voice'], ['keys', 'keyboard', 'Keybindings']]],
  ['Orchestrator', [['heartbeat', 'activity', 'Heartbeat']]],
  ['Boards', [['widgets', 'blocks', 'Widgets']]],
  ['Agents', [['accounts', 'gauge', 'Accounts and limits'], ['models', 'sparkles', 'Models']]],
  ['Where it runs', [['machines', 'server', 'Machines'], ['connections', 'plug', 'Connections']]],
  [null, [['about', 'layers', 'About']]],
];
const sectionName = (id) => SETTINGS_NAV.flatMap(([, items]) => items).find(([key]) => key === id)[2];

const settingRow = (title, sub, control) => `<div class="st-row"><div class="st-txt"><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</div><div class="st-ctl">${control}</div></div>`;
const settingGroup = (title, rows, extra = '') => `<section class="st-sec"><div class="st-sec-h"><h3>${title}</h3>${extra}</div><div class="st-grp">${rows.join('')}</div></section>`;
const settingSwitch = (key) => `<button class="tg ${PREFS[key] ? 'on' : ''}" role="switch" aria-checked="${!!PREFS[key]}" data-a="prefToggle:${key}"><i></i></button>`;
const settingChoice = (key, choices) => `<button class="st-sel" data-a="prefPick:${key}:${choices.map(encodeURIComponent).join('|')}">${esc(PREFS[key])}${ic('down')}</button>`;
const settingState = (tone, text) => `<span class="st-state ${tone}">${tone === 'ok' ? ic('check') : tone === 'bad' ? ic('x') : ic('alert')}${esc(text)}</span>`;

function settingsSection(id) {
  if (id === 'heartbeat') return heartbeatSection();
  if (id === 'widgets') return widgetsSection();
  if (id === 'general') return [
    settingGroup('Notifications', [
      settingRow('When something waits on you', 'A system alert when a thread needs your input, an approval or a review. Applies to this device while Echo is open.', settingChoice('alertAsks', ['Alert with sound', 'Alert', 'Off'])),
      settingRow('When work lands', 'A toast when a thread finishes on its own while Echo has focus.', settingSwitch('toastLanded'))]),
    settingGroup('The list', [
      settingRow('Actions order', 'How your actions are sorted at the top of the list.', settingChoice('needsOrder', ['By urgency', 'By kind', 'By age'])),
      settingRow('Idle projects', 'List projects with nothing running under Idle. Off, they are only found with Search.', settingSwitch('showIdle'))]),
    settingGroup('Starting', [
      settingRow('Open Echo when you sign in', 'Threads keep running on the machines either way.', settingSwitch('openAtLogin')),
      settingRow('Reopen where you left', 'The page and the conversation you had open.', settingSwitch('reopen'))]),
    settingGroup('Confirmations', [
      settingRow('Before settling a project', 'Ask once more before a project and its threads leave the list.', settingSwitch('confirmSettle')),
      settingRow('Before stopping a thread', 'Ask before a running thread is stopped.', settingSwitch('confirmStop')),
      settingRow('Quit shortcut', 'Ctrl Q quits at once, or only when held.', settingChoice('quit', ['Hold', 'Press']))])].join('');
  if (id === 'appearance') return [
    settingGroup('Look', [
      settingRow('Theme', '', `<span class="st-seg">${[['dark', 'Dark'], ['light', 'Light']].map(([key, label]) => `<button class="${S.theme === key ? 'on' : ''}" data-a="setupTheme:${key}">${label}</button>`).join('')}</span>`),
      settingRow('Density', 'How much room the list and the pages leave around things.', settingChoice('density', ['Comfortable', 'Compact'])),
      settingRow('Echo’s eye', 'The mark that shows when Echo listens, thinks or speaks.', settingSwitch('eye'))])].join('');
  if (id === 'voice') return [
    settingGroup('Speaking', [
      settingRow('Say aloud', 'Briefings, and answers when you spoke first.', settingSwitch('speak')),
      settingRow('Voice', 'Spoken on this computer, by the local voice.', settingChoice('voice', ['Warm', 'Clear', 'Low']))]),
    settingGroup('Listening', [
      settingRow('Listen for “Echo”', 'Heard on this computer only; nothing leaves it until you have spoken to Echo.', settingSwitch('wake')),
      settingRow('Microphone', 'The input Echo listens to.', settingChoice('mic', ['System default', 'Headset', 'Built-in']))])].join('');
  if (id === 'keys') return settingGroup('Shortcuts', [['Search', 'Ctrl K'], ['New thread', '/'], ['Next ask', 'J'], ['Previous ask', 'K'], ['Hide or show the list', 'Ctrl B'], ['Hide or show the conversation', 'C'], ['Settings', 'Ctrl ,'], ['Quit', 'Ctrl Q']].map(([label, keys]) => settingRow(label, '', `<span class="st-keys">${keys.split(' ').map((k) => `<kbd>${esc(k)}</kbd>`).join('')}</span>`)));
  if (id === 'accounts') {
    const live = ACCOUNTS.filter((a) => !a.out);
    return [
      settingGroup('Accounts', ACCOUNTS.map((a) => settingRow(`<span class="st-name">${a.provider === 'codex' ? codexMark : claudeMark}${esc(a.name)}</span>`, a.out ? 'Not signed in on any machine.' : `${esc(a.plan)} · this session ${a.session}%, this week ${a.week}% · a new session at ${esc(a.resets)}`,
        a.out ? `<button class="btn sm" data-a="addAccount">Sign in</button>` : `<span class="st-use"><span class="bar ${a.session >= 100 ? 'full' : a.session >= 80 ? 'high' : ''}" style="--v:${a.session}%"><i></i></span>${a.session >= 100 ? settingState('warn', 'At its limit') : settingState('ok', 'Room left')}</span>`)),
        `<button class="btn sm" data-a="addAccount">${ic('plus')}Add an account</button>`),
      settingGroup('When an account runs out', [
        settingRow('Order', `${live.map((a) => esc(a.name)).join(', then ')}.`, `<button class="btn sm" data-a="soon:Drag the accounts into the order you want">Change</button>`),
        settingRow('Move a running thread to the next account', 'It resumes from its last step.', settingSwitch('moveRunning')),
        settingRow('Move helper threads too', 'Off, helpers stop with their account and are started again when it has room.', `<button class="tg ${S.moveKids ? 'on' : ''}" role="switch" aria-checked="${!!S.moveKids}" data-a="moveKids"><i></i></button>`)])].join('');
  }
  if (id === 'models') return settingGroup('Defaults for a new thread', [
    settingRow('Model', 'Each thread can change it.', settingChoice('model', ['Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5'])),
    settingRow('Effort', 'How long a thread thinks before it acts.', settingChoice('effort', ['High', 'Medium', 'Low'])),
    settingRow('Codex', 'Offer Codex as an engine. It needs an account signed in on a machine.', settingSwitch('codex'))]);
  if (id === 'machines') return [
    settingGroup('Machines', MACHINES.map((m) => settingRow(`<span class="st-name">${ic(m.icon)}${esc(m.name)}</span>`, `${esc(m.os)} · T3 Code ${esc(m.t3)} · ${esc(m.via)}${m.always ? ' · always on' : ''}`,
      `${m.update ? `<button class="btn sm" data-a="soon:Updates T3 Code on ${esc(m.name)} once its threads are idle">Update to ${esc(m.update)}</button>` : ''}${m.state === 'online' ? settingState('ok', `Online · ${word(runningOn(m).length, 'thread')}`) : settingState('bad', 'Offline')}`)),
      `<button class="btn sm" data-a="addMachine">${ic('plus')}Add a machine</button>`),
    settingGroup('What runs where', P.filter((p) => !p.quiet && p.machines).slice(0, 8).map((p) => settingRow(`<span class="st-name">${mono(p)}${esc(p.name)}</span>`, '', `<span class="st-keys">${p.machines.map((id) => `<span class="ochip">${ic(machine(id).icon)}${esc(machine(id).name)}</span>`).join('')}</span>`)))].join('');
  if (id === 'connections') return settingGroup('Connections', CONNECTIONS.map((c) => settingRow(`<span class="st-name">${ic(c.icon)}${esc(c.name)}</span>`, `${esc(c.account)} · ${esc(c.by)} · used by ${word(P.filter((p) => p.connections.includes(c.id)).length, 'project')}`,
    c.state === 'error' ? `${settingState('bad', c.note)}<button class="btn sm primary" data-a="reconnect:${c.id}">Sign in again</button>` : c.state === 'expiring' ? `${settingState('warn', c.note)}<button class="btn sm" data-a="reconnect:${c.id}">Renew</button>` : settingState('ok', 'Connected'))),
    `<button class="btn sm" data-a="soon:Pick a server from the directory, or add your own">${ic('plus')}Add a connection</button>`);
  return [
    settingGroup('Echo', [
      settingRow('Version', '0.1.0-alpha.2, built 25 November.', `<button class="btn sm" data-a="soon:Echo checks for a newer build">Check for updates</button>`),
      settingRow('What’s new', 'What changed in this version.', `<button class="btn sm" data-a="soon:What changed in this version">Open</button>`),
      settingRow('Licences', 'The open-source parts Echo is made of.', `<button class="btn sm" data-a="soon:The licences of the libraries Echo uses">Open</button>`)])].join('');
}
/* Search finds a section by its name or by anything written in it: "microphone" finds Voice. */
const sectionText = (id) => `${sectionName(id)} ${settingsSection(id).replace(/<[^>]+>/g, ' ')}`.toLowerCase();
function settingsNav(q) {
  const f = footState(), tone = { machines: f.tone('server'), accounts: f.tone('gauge'), connections: f.tone('plug') };
  const low = (q || '').trim().toLowerCase();
  return SETTINGS_NAV.map(([head, items]) => {
    const shown = items.filter(([id]) => !low || sectionText(id).includes(low));
    return shown.length ? `${head ? `<h6>${head}</h6>` : '<i class="st-gap"></i>'}${shown.map(([id, icon, label]) => `<button class="${S.setup === id ? 'on' : ''}" data-a="setupGo:${id}">${ic(icon)}<span>${label}</span>${tone[id] ? `<i class="sqm ${tone[id]}"></i>` : ''}</button>`).join('')}` : '';
  }).join('') || `<p class="st-none">No section is called “${esc(q.trim())}”.</p>`;
}
function setupInner() {
  return `<nav class="st-nav" aria-label="Settings"><label class="st-search">${ic('search')}<input id="stSearch" placeholder="Search" autocomplete="off" aria-label="Search settings"><kbd>/</kbd></label>
      <div class="st-list" id="stList">${settingsNav('')}</div>
      <div class="st-me"><span class="avatar">${WHO.initial}</span><span>${esc(WHO.name)}</span></div></nav>
    <div class="st-main"><div class="st-top"><span class="st-path">Settings<i>/</i><b>${sectionName(S.setup)}</b></span><span class="grow"></span>
      ${['general', 'appearance', 'voice', 'keys', 'models'].includes(S.setup) ? `<button class="st-reset" data-a="soon:Every setting of this section back as it came">${ic('undo')}Restore defaults</button>` : ''}
      <button class="tb" data-a="closeSetup" data-tip="Close  Esc">${ic('x')}</button></div>
      <div class="st-in" id="suIn"><div class="st-body">${settingsSection(S.setup)}</div></div></div>`;
}
function openSetup(sec) {
  closeOverlays();
  S.setup = SETTINGS_NAV.some(([, items]) => items.some(([id]) => id === sec)) ? sec : 'general';
  $('#overlays').innerHTML = `<div class="scrim" data-a="closeSetup"></div><div class="setup t3" role="dialog" aria-modal="true" aria-label="Settings">${setupInner()}</div>`;
}
/* What is pressed inside the dialog redraws it in place, keeping where it was scrolled and what was searched. */
const renderPage = render;
render = () => {
  renderPage();
  const box = $('#overlays .setup');
  if (!S.setup || !box) return;
  const top = $('#suIn') ? $('#suIn').scrollTop : 0, q = $('#stSearch') ? $('#stSearch').value : '';
  box.innerHTML = setupInner();
  $('#stSearch').value = q;
  $('#stList').innerHTML = settingsNav(q);
  $('#suIn').scrollTop = top;
};
const closeAll = closeOverlays;
closeOverlays = () => { S.setup = null; closeAll(); };
document.addEventListener('input', (event) => { if (event.target.id === 'stSearch') $('#stList').innerHTML = settingsNav(event.target.value); });
/* While the dialog is open, / goes to its search, and Escape closes an open choice before the dialog. */
document.addEventListener('keydown', (event) => {
  if (!S.setup) return;
  const pop = $('#overlays .st-pop');
  if (event.key === 'Escape' && pop) { pop.remove(); event.stopPropagation(); return; }
  if (event.key === '/' && !event.target.closest('input,textarea')) { event.preventDefault(); event.stopPropagation(); $('#stSearch').focus(); }
}, true);
document.addEventListener('pointerdown', (event) => { const pop = $('#overlays .st-pop'); if (pop && !pop.contains(event.target)) pop.remove(); }, true);
Object.assign(A, {
  openFleet: (el, sub) => openSetup(sub),
  setupGo: (el, sec) => { S.setup = sec; render(); $('#suIn').scrollTop = 0; },
  setupTheme: (el, theme) => { S.theme = theme; render(); },
  closeSetup: () => closeOverlays(),
  prefToggle: (el, key) => { PREFS[key] = !PREFS[key]; render(); },
  speakToggle: () => { PREFS.speak = !PREFS.speak; if (!PREFS.speak && S.talk === 'speaking') sayAloud('', S.sayKey); else render(); toast(`<b>${PREFS.speak ? 'Said aloud' : 'Written only'}</b> <span>${PREFS.speak ? 'Briefings, and answers when you spoke first.' : 'Briefings and answers stay written; Echo still listens.'}</span>`); },
  prefPick: (el, key, list) => {
    const choices = list.split('|').map(decodeURIComponent);
    const run = (value) => () => { PREFS[key] = value; $('#overlays .st-pop')?.remove(); render(); };
    const r = el.getBoundingClientRect(), pop = document.createElement('div');
    pop.className = 'menu st-pop';
    pop.style.cssText = `left:${r.right - 220}px;top:${r.bottom + 4}px;width:220px`;
    choices.forEach((value) => { const b = document.createElement('button'); b.innerHTML = `<span>${esc(value)}</span>${PREFS[key] === value ? ic('check', 'chk') : ''}`; b.addEventListener('click', run(value)); pop.append(b); });
    $('#overlays').append(pop);
  },
});
