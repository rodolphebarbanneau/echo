/* ── A thread's own page: T3 Code's conversation in the stage, and what the thread made in the right column ── */
function threadMessages(p, t) {
  if (t.msgs) return t.msgs;
  const item = p ? ITEMS.find((i) => i.p === p.id && i.t === t.id && !i.hidden) : null;
  const asked = item && item.asked ? item.asked : `${t.title}.`;
  t.msgs = [{ r: 'user', text: asked }];
  if (t.st !== 'waiting') t.msgs.push({ r: 'work', text: `Worked for ${t.elapsed ? `${t.elapsed}m` : '6m 40s'}` });
  if (t.st === 'waiting') t.msgs.push({ r: 'ai', text: t.waits ? `${t.waits}. I will start by myself when that happens.` : 'Waiting.' });
  else if (item) t.msgs.push({ r: 'result', item: item.id });
  else if (t.st !== 'working') t.msgs.push({ r: 'ai', text: `Done. The orchestrator has the summary, and what changed is in the ${p && p.kind === 'life' ? 'document' : 'changes'} on the right.` });
  return t.msgs;
}
function threadMsgHTML(m, p, t) {
  if (m.r === 'reply') return `<div class="m-ai">${replyHTML(m)}</div>`;
  if (m.r === 'user') return `<div class="m-user"><div class="bubble">${esc(m.text)}</div></div>`;
  if (m.r === 'work') return `<button class="m-work" data-a="soon:Shows every step of this run">${esc(m.text)}${ic('right')}</button>`;
  if (m.r === 'result') {
    const i = itemOf(m.item);
    const change = i.ev.find((e) => e.type === 'change');
    return `<div class="m-ai"><p>${rich(i.line)}</p>${i.changed ? `<ul>${i.changed.map((d) => `<li>${rich(d)}</li>`).join('')}</ul>` : ''}
      ${i.checks ? `<table><thead><tr><th>Check</th><th>Result</th></tr></thead><tbody>${i.checks.map(([, k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</tbody></table>` : ''}</div>
      ${change ? `<div class="changed"><div><b>${change.files.length + change.more[0]} changed files</b><span class="diffn"><b>+${change.add}</b> <em>−${change.del}</em></span><span class="grow"></span><button data-a="openDiff:${p.id}:${t.id}">${ic('diff')}See the changes</button></div><p>${ic('right')}${ic('folder')}<code>src/viewer</code><span class="grow"></span><span class="diffn"><b>+${change.add}</b> <em>−${change.del}</em></span></p></div>` : ''}`;
  }
  return `<div class="m-ai">${rich(m.text)}</div>`;
}
const DIFF = [['h', 'src/snapshots.ts'], ['c', 'export function takeSnapshot(notebook: Notebook) {'], ['a', '  const snapshot = captureFiles(notebook.folder)'], ['a', '  store.append({ type: "snapshot", snapshot })'], ['d', '  return notebook.id'], ['a', '  return snapshot.id'], ['c', '}']];
const TERMINAL = ['$ pnpm check', '  typecheck   ok   8.2 s', '  lint        ok   2.1 s', '  tests       214 passed', '$ git status --short', ' M src/viewer/furniture/instancing.ts', ' M src/viewer/core/frame-loop.ts', '$ _'];

/* The right column on a thread's page: its changes, files and preview, or its document when it is not code. */
function panelHTML(p, t, tab) {
  const item = p ? ITEMS.find((i) => i.p === p.id && i.t === t.id && !i.hidden) : null;
  const change = item && item.ev.find((e) => e.type === 'change');
  const hunk = change ? change.hunk : DIFF;
  const files = change ? change.files : [['src/snapshots.ts', 4, 1], ['src/history.ts', 12, 3], ['src/snapshots.test.ts', 28, 0]];
  if (tab === 'diff') return `<div class="pn-top">${ic('branch')}<code class="trunc">${esc(t.branch || 'main')}</code><span class="grow"></span>${t.diff ? `<span class="diffn"><b>+${t.diff[0]}</b> <em>−${t.diff[1]}</em></span>` : '<span class="t-muted">No change yet</span>'}</div><pre class="diffv">${hunk.map(([k, line]) => `<span class="l-${k}">${k === 'h' ? '@@ ' : k === 'a' ? '+ ' : k === 'd' ? '− ' : '  '}${esc(line)}${k === 'h' ? ' @@' : ''}</span>`).join('')}</pre>`;
  if (tab === 'files') return `<ul class="files">${files.map(([f, a, d]) => `<li>${ic('file')}<code class="trunc">${esc(f)}</code><span class="grow"></span><span class="diffn"><b>+${a}</b> <em>−${d}</em></span></li>`).join('')}</ul>`;
  if (tab === 'browser') return `<div class="browserv"><div class="urlbar">${ic('globe')}localhost:5173</div><div class="fake-page"><b>Preview</b></div></div>`;
  return `<div class="panel-doc">${item ? item.ev.filter((e) => ['doc', 'redline', 'mails', 'compare', 'pay'].includes(e.type)).map((e) => EVIDENCE[e.type](e, item)).join('') || '<p class="tl-none">No document yet.</p>' : `<div class="paper"><div class="paper-top">${ic('file')}<b>${esc(t.file || 'Document')}</b></div></div>`}</div>`;
}

function renderThread(fresh) {
  const p = S.p ? proj(S.p) : null;
  const t = threadOf(p, S.t);
  const item = p ? itemFor(p, t) : null;
  const st = threadState(t), run = st.key === 'working';
  const id = p ? `${p.id}.${t.id}` : '';
  const steps = run ? Array.from({ length: Math.min(4, t.steps.length) }, (_, n) => t.steps[(tick + t.title.length - n + t.steps.length * 9) % t.steps.length]) : [];
  if (setHTML($('#content'), `<div class="chat">
    ${p ? threadGoalNote(p, t) : ''}
    ${threadMessages(p, t).map((m) => threadMsgHTML(m, p, t)).join('')}
    ${run ? `<ol class="steps live" data-steps="${id}">${steps.map((s, n) => `<li class="${n === 0 ? 'now' : ''}">${n === 0 ? ic('loader', 'spin') : ic('check')}<code>${esc(s)}</code></li>`).join('')}</ol>` : ''}
    ${st.key === 'paused' ? `<div class="th-note warn">${ic('pause')}<span>Paused at the session limit. It resumes from this step at 19:00.</span></div>` : ''}
    ${t.kids && t.kids.length ? `<div class="kids"><h4>Helper threads</h4><ul class="checks boxed">${t.kids.map((k) => `<li>${markOf(k.st === 'failed' ? 'warn' : k.st === 'done' ? 'ok' : '')}<span>${esc(k.title)}</span><em>${k.st === 'failed' ? 'Stopped' : k.st === 'working' ? 'Working' : 'Done'}</em></li>`).join('')}</ul></div>` : ''}
    ${t.st === 'failed' ? `<div class="err"><p>${ic('alert')}Usage limit reached for this session. It resets at 19:00.</p></div>` : ''}</div>`) || fresh) $('#scroll').scrollTop = 1e6;
  if (fresh) $('#dock').innerHTML = '<div class="dock-in"><div id="pending"></div><div id="dockComp"></div><div class="comp-strip" id="compStrip"></div></div>';
  setHTML($('#pending'), item ? pqHTML(item, 'thread') : '');
  $('#scroll').style.setProperty('--dock', item ? `${200 + item.opts.length * 52}px` : '176px');
  setHTML($('#dockComp'), composerHTML('thread', scopeNow()));
  setHTML($('#compStrip'), `<button class="s-item" data-a="machineMenu" data-tip="Runs on">${ic(machine(t.machine).icon)}${esc(machine(t.machine).name)}${ic('down', 'chev')}</button>${p && p.kind === 'code' ? `<span class="s-item">${ic('branch')}${esc(t.branch)}</span>` : p ? `<span class="s-item">${ic('folder')}${esc(p.folder)}</span>` : ''}<span class="s-item">${esc(account(t.acct).name)}</span><span class="grow"></span>${p ? threadGoalItem(p, t) : ''}`);
  $('#drawer').classList.toggle('hidden', !S.drawer);
  if (S.drawer) setHTML($('#drawer'), `<div class="drawer-head">${ic('terminal')}<b>Terminal</b><span>${esc(machine(t.machine).name)}</span><span class="grow"></span><button class="tb" data-a="toggleDrawer">${ic('x')}</button></div><pre class="termv">${TERMINAL.map(esc).join('\n')}</pre>`);
}
function threadSay(text) {
  const p = S.p ? proj(S.p) : null;
  const t = threadOf(p, S.t);
  threadMessages(p, t).push({ r: 'user', text }, { r: 'ai', text: 'Understood. I am on it, and the orchestrator has been told.' });
  render();
}
