/* ── The right column. It holds the conversation with the orchestrator of the list on screen: Echo at Home,
      the project's own orchestrator inside a project. On a thread's page it also holds what that thread made. ── */
const convoOf = (scope) => (CONVO[scope] || (CONVO[scope] = []));
const whoIs = (scope) => (scope === 'home' ? 'Echo' : 'Orchestrator');

function itemLink(id) {
  const i = itemOf(id);
  if (!i || i.hidden) return '';
  if (i.done) return `<div class="cv-item done">${ic('check')}<span class="trunc">${esc(i.ask)}</span><b>${esc(i.answer || 'Answered')}</b></div>`;
  return `<button class="cv-item ${S.v === 'item' && S.key === `i:${i.id}` ? 'on' : ''}" data-a="openItem:${i.id}">${kindTag(i.kind)}<span class="trunc">${esc(i.ask)}</span>${ic('right')}</button>`;
}
function decidedLink(id) {
  const d = DECIDED.find((x) => x.id === id);
  if (!d) return '';
  return `<div class="cv-dec">${eyeMark('xs')}<span>${d.undone ? 'Undone at your word' : 'Decided for you'}</span>${d.undone ? '' : `<button data-a="undoDecided:${d.id}">Undo</button>`}</div>`;
}
function msgHTML(m) {
  if (m.r === 'user') return `<div class="cv-user">${m.files ? attShown(m.files) : ''}<div class="bubble">${esc(m.text)}</div></div>`;
  if (m.r === 'typing') return `<div class="cv-ai typing">${eyeMark('sm', 'working')}<span class="shimmer">${esc(m.text)}</span></div>`;
  const to = m.to ? proj(m.to) : null;
  return `<div class="cv-ai"${m.key ? ` data-key="${m.key}"` : ''}>
    ${msgTag(m)}${to ? `<button class="cv-to" data-a="openProject:${to.id}">${ic('arrowRight')}${mono(to, 'm14')}${esc(to.name)}</button>` : ''}
    <p>${rich(m.text)}</p>
    ${m.chips ? `<ul class="cv-chips">${m.chips.map(([icon, label, where]) => `<li>${ic(icon, icon === 'loader' ? 'spin' : '')}<span class="trunc">${esc(label)}</span>${where ? `<em>${esc(where)}</em>` : ''}</li>`).join('')}</ul>` : ''}
    ${m.item ? itemLink(m.item) : ''}
    ${m.decided ? decidedLink(m.decided) : ''}
    <time>${esc(m.at)}</time></div>`;
}
function logHTML(scope) {
  const log = convoOf(scope);
  return log.length ? log.map(msgHTML).join('') : `<div class="cv-empty">${eyeMark('lg')}<b>${scope === 'home' ? 'Ask Echo anything' : 'Tell the orchestrator what you want done'}</b></div>`;
}

/* Where a message typed at Home would go. Read from the words, and always shown before it is sent. */
const LEXICON = { loftline: ['loftline', 'staging', 'rehearsal', 'viewer', 'bake', 'atrium', 'ci', 'runner'], lantern: ['lantern', 'mock', 'snapshot', 'notebook'], banter: ['banter', 'apple', 'testflight', 'tester'], books: ['vat', 'invoice', 'accounting', 'bank', 'tax'], mail: ['mail', 'reply', 'nda', 'contract', 'claire'], trip: ['madeira', 'flight', 'holiday', 'trip', 'funchal'] };
function routeOf(text) {
  const low = text.toLowerCase();
  const hit = Object.entries(LEXICON).find(([id, words]) => proj(id) && words.some((w) => new RegExp(`\\b${w}`).test(low)));
  return hit ? hit[0] : null;
}
function routePill(scope) {
  if (scope !== 'home') return `<button class="route rt-orch" data-a="routeMenu">${eyeMark('xs')}<span>Orchestrator</span>${ic('down', 'chev')}</button>`;
  const text = ($('#prompt') || {}).value || '';
  const to = S.route === undefined ? routeOf(text) : S.route;
  const p = to ? proj(to) : null;
  if (p) return `<button class="route rt-project" data-a="routeMenu">${mono(p, 'm14')}<span>${esc(p.name)}</span>${ic('down', 'chev')}</button>`;
  if (text.trim().length > 12 && S.route === undefined) return `<button class="route" data-a="routeMenu">${ic('message')}<span>No project</span>${ic('down', 'chev')}</button>`;
  return `<button class="route" data-a="routeMenu">${ic('sparkles', 'spark')}<span>Auto</span>${ic('down', 'chev')}</button>`;
}
/* Two composers exist: the orchestrator's, in the right column, and a thread's own, under its messages. */
function composerHTML(kind, scope) {
  const thread = kind === 'thread';
  const t = thread ? threadOf(S.p ? proj(S.p) : null, S.t) : null;
  const waits = thread && S.p ? itemFor(proj(S.p), t) : null;
  const hold = waits ? (waits.steps ? stepHold(waits) : 'Answer in your own words, or pick a choice above') : thread ? (S.p && proj(S.p).kind === 'life' ? 'Write to this thread. @ a document, / a command' : 'Write to this thread. @ files, $ skills, / commands') : scope === 'home' ? 'Ask anything. Echo finds the right project.' : 'Tell the orchestrator. @ a thread, / a command';
  const route = thread ? '' : `<span id="routeSlot">${routePill(scope)}</span>`;
  const running = thread && S.p && t.st === 'working';
  return `<div class="comp-shell ${thread ? '' : 'narrow'}"><div class="comp ${S.talk === 'listening' && talkTarget() === kind ? 'listening' : ''}">
    <div class="comp-att" data-for="${thread ? 'tprompt' : 'prompt'}"></div><textarea id="${thread ? 'tprompt' : 'prompt'}" class="prompt ${waits && waits.steps && stepNow(waits).kind === 'secret' ? 'masked' : ''}" rows="1" aria-label="Message" placeholder="${hold}"></textarea>
    <div class="comp-foot"><button class="cbtn attach" data-a="attach" data-tip="Attach files" aria-label="Attach files">${ic('clip')}</button>${route}<span class="grow"></span>
      <button class="cbtn model" data-a="modelMenu">${claudeMark}<b>${esc(thread ? t.model : (S.model || 'Opus 5.5'))}</b></button>
      <button class="cbtn mic" data-a="talk" data-tip="Hold Space to talk">${ic('mic')}</button>${running ? `<button class="send stop" data-a="stopThread:${S.p}:${t.id}" aria-label="Stop" data-tip="Stop the thread">${ic('stop')}</button>` : '<button class="send" data-a="send" aria-label="Send">' + ic('arrowUp') + '</button>'}</div>
  </div></div>`;
}

const sideTabs = (p) => (p && p.kind === 'life' ? [['doc', 'Document', 'file']] : [['diff', 'Changes', 'diff'], ['files', 'Files', 'folder'], ['browser', 'Preview', 'globe']]);
function sideMode() {
  if (S.v !== 'thread') return 'orch';
  const tabs = sideTabs(S.p ? proj(S.p) : null).map(([id]) => id);
  if (S.sideTab === 'orch') return 'orch';
  return tabs.includes(S.sideTab) ? S.sideTab : tabs[0];
}
/* Which composer a spoken sentence lands in. */
const talkTarget = () => (S.v === 'thread' && (!S.sideOpen || sideMode() !== 'orch') ? 'thread' : 'side');

/* Who the conversation is with. */
const sheetTitle = (p) => `<span class="sd-scope">${p ? mono(p) : ''}<b>${p ? esc(p.name) : 'All projects'}</b></span>`;
/* Whether answers are read aloud: one switch, where the conversation is. */
const speakToggle = () => `<button class="tb ${PREFS.speak ? '' : 'off'}" data-a="speakToggle" data-tip="${PREFS.speak ? 'Mute' : 'Unmute'}">${ic(PREFS.speak ? 'volume' : 'volumeX')}</button>`;
function renderSide() {
  const node = $('#side');
  const show = S.sideOpen && S.device === 'desktop';
  node.classList.toggle('hidden', !show);
  if (!show) return;
  const scope = scopeNow(), mode = sideMode(), orch = mode === 'orch';
  const frame = `${orch ? 'orch' : 'panel'}|${scope}`;
  if (node.dataset.frame !== frame) {
    node.dataset.frame = frame;
    node.innerHTML = orch ? '<div class="sd-head" id="sdHead"></div><div class="cv-log" id="cvLog"></div><div class="cv-comp" id="cvComp"></div>' : '<div class="sd-head" id="sdHead"></div><div class="panel-body" id="sdPanel"></div>';
  }
  const p = S.p ? proj(S.p) : null;
  const fold = `<button class="tb" data-a="toggleSide" data-tip="Fold  C">${ic('panelRight')}</button>`;
  if (S.v === 'thread' && !orch) {
    setHTML($('#sdHead'), `<div class="sd-tabs">${sideTabs(p).map(([id, label, icon]) => `<button class="${mode === id ? 'on' : ''}" data-a="sideTab:${id}">${ic(icon)}<span>${label}</span></button>`).join('')}</div><span class="grow"></span>
      <button class="tb" data-a="sideTab:orch" data-tip="Talk to ${p ? 'the orchestrator' : 'Echo'} here">${ic('message')}</button>${fold}`);
  } else {
    const first = sideTabs(p)[0];
    setHTML($('#sdHead'), `${sheetTitle(p)}<span class="grow"></span>
      ${S.v === 'thread' ? `<button class="hbtn" data-a="sideTab:${first[0]}" data-tip="Back to what this thread made">${ic(first[2])}${first[1]}</button>` : ''}${speakToggle()}${fold}`);
  }
  if (orch) {
    if (setHTML($('#cvLog'), logHTML(scope))) $('#cvLog').scrollTop = 1e6;
    setHTML($('#cvComp'), composerHTML('side', scope));
  } else setHTML($('#sdPanel'), panelHTML(p, threadOf(p, S.t), mode));
}

/* Sending. The reply is scripted: the mock-up has no model behind it. */
function say(scope, message) { convoOf(scope).push(message); }
function sendMessage(input) {
  const text = input ? input.value.trim() : '';
  if (!text) return;
  input.value = '';
  if (input.id === 'tprompt') { threadSay(text); return; }
  const scope = scopeNow();
  const to = scope === 'home' ? (S.route === undefined ? routeOf(text) : S.route) : null;
  S.route = undefined;
  say(scope, { r: 'user', at: NOW.time, text });
  say(scope, { r: 'typing', text: scope === 'home' ? (to ? `Passing it to ${proj(to).name}` : 'Thinking') : 'Splitting it into threads' });
  render();
  const title = text.length > 46 ? `${text.slice(0, 45)}…` : text;
  setTimeout(() => {
    const log = convoOf(scope);
    log.splice(log.findIndex((m) => m.r === 'typing'), 1);
    const reply = REPLIES[(uid += 1) % REPLIES.length];
    if (scope === 'home' && to) {
      const p = proj(to);
      startThread(p, null, title, ['Read what you asked', 'Look at what is there', 'Write the first change']);
      say('home', { r: 'echo', at: NOW.time, to, text: `Passed to ${p.name}. Its orchestrator has it.`, chips: [['plus', `Started · ${title}`, machine(p.machines[0]).name]] });
      say(to, { r: 'user', at: NOW.time, text });
      say(to, { r: 'echo', at: NOW.time, text: reply, chips: [['plus', `Started · ${title}`, machine(p.machines[0]).name]] });
    } else if (scope === 'home') {
      LOOSE.unshift({ id: `n${uid}`, title, st: 'done', model: 'Haiku 5.5', acct: 'agent', machine: 'pluto', ago: 'now' });
      say('home', { r: 'echo', at: NOW.time, text: 'That fits no project, so I answered it in a thread of its own. It is in the list under No project.', chips: [['message', `Thread · ${title}`, machine('pluto').name]] });
    } else {
      const p = proj(scope);
      startThread(p, null, title, ['Read what you asked', 'Look at what is there', 'Write the first change']);
      say(scope, { r: 'echo', at: NOW.time, text: reply, chips: [['plus', `Started · ${title}`, machine(p.machines[0]).name]] });
    }
    render();
  }, 900);
}
