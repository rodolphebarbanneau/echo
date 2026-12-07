/* ── Machines, accounts and connections: what the work runs on ── */
const runningOn = (m) => P.flatMap((p) => p.threads.filter((t) => t.st === 'working' && t.machine === m.id).map((t) => ({ p, t })));
const pageHead = (title, sub, action = '') => `<div class="ph"><div><h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</div>${action}</div>`;
const mrow = (label, value, state = '', action = '') => `<li><span>${label}</span><b>${value}</b>${state}${action}</li>`;
const okTag = (text) => `<em class="ws ok">${ic('check')}${text}</em>`;
const warnTag = (text) => `<em class="ws wait">${ic('alert')}${text}</em>`;

function machineCard(m) {
  const run = runningOn(m);
  const signed = ACCOUNTS.map((a) => `<span class="sig ${m.signed[a.id] ? 'in' : ''}" data-tip="${a.name}: ${m.signed[a.id] ? 'signed in' : 'not signed in here'}">${a.provider === 'codex' ? codexMark : claudeMark}${esc(a.name)}</span>`).join('');
  const missing = ACCOUNTS.filter((a) => !a.out && !m.signed[a.id]);
  return `<article class="mc"><header>${ic(m.icon)}<span><b>${esc(m.name)}</b><small>${esc(m.os)}</small></span><span class="grow"></span><span class="ws ok"><i class="dot"></i>Online · ${esc(m.via)}</span></header>
    <p class="mc-note">${esc(m.note)}</p>
    <ul class="mrows">
      ${mrow('T3 Code server', m.t3, m.update ? warnTag(`${m.update} is ready`) : okTag('Up to date'), m.update ? `<button class="btn sm" data-a="updateMachine:${m.id}">Update</button>` : '')}
      ${mrow('Signed in', `<span class="sigs">${signed}</span>`, '', missing.length ? `<button class="btn sm" data-a="signIn:${m.id}:${missing[0].id}">Sign in ${esc(missing[0].name)}</button>` : '')}
      ${!m.repos[1] ? '' : mrow('Repositories', `${m.repos[0]} of ${m.repos[1]} cloned`, m.repos[0] < m.repos[1] ? '' : okTag('All here'), m.repos[0] < m.repos[1] ? `<button class="btn sm" data-a="cloneRest:${m.id}">Clone the rest</button>` : '')}
      ${!m.secrets[1] ? '' : mrow('Secrets', `${m.secrets[0]} of ${m.secrets[1]} from Bitwarden`, m.secrets[0] < m.secrets[1] ? '' : okTag('In sync'), m.secrets[0] < m.secrets[1] ? `<button class="btn sm" data-a="syncSecrets:${m.id}">Sync</button>` : '')}
      ${mrow('Disk', esc(m.free))}
      ${mrow('Running now', run.length ? word(run.length, 'thread') : 'Nothing', '', run.length ? `<span class="mc-run">${run.map(({ p }) => mono(p, 'm14')).join('')}</span>` : '')}
    </ul>
    <footer><button class="btn sm" data-a="soon:Opens a terminal on ${esc(m.name)}">${ic('terminal')}Terminal</button><button class="btn sm ghost" data-a="soon:Removes this machine from Echo. Its repositories stay on it.">Remove</button></footer></article>`;
}
function machinesHTML() {
  const always = MACHINES.filter((m) => m.always).length;
  const active = P.filter((p) => !p.quiet);
  const cell = (p, m) => { const n = p.threads.filter((t) => t.machine === m.id && t.st === 'working').length; return p.machines.includes(m.id) ? (n ? `<b class="cell on" style="--c:${p.color}">${n}</b>` : '<span class="cell can">Ready</span>') : '<span class="cell">—</span>'; };
  return `<div class="fleet">${pageHead(`${countWord(MACHINES.length, 'machine')}. ${always ? `${always === 1 ? 'One is' : `${always} are`} always on.` : 'None is always on.'}`, '', `<button class="btn primary" data-a="addMachine">${ic('plus')}Add a machine</button>`)}
    <div class="mcs">${MACHINES.map(machineCard).join('')}</div>
    ${dsec('What runs where', `<table class="cmp where"><thead><tr><th>Project</th>${MACHINES.map((m) => `<th>${ic(m.icon)}${esc(m.name)}</th>`).join('')}</tr></thead><tbody>${active.map((p) => `<tr><td><span class="tdp">${mono(p)}<b>${esc(p.name)}</b></span></td>${MACHINES.map((m) => `<td>${cell(p, m)}</td>`).join('')}</tr>`).join('')}</tbody></table>`)}
  </div>`;
}

function accountsHTML() {
  const live = ACCOUNTS.filter((a) => !a.out), full = live.filter((a) => a.session >= 100);
  const usedBy = (a) => P.flatMap((p) => p.threads.filter((t) => t.st === 'working' && t.acct === a.id)).length;
  return `<div class="fleet">${pageHead(`${countWord(live.length, 'account')} signed in. ${paused() ? 'All are at their limit until 19:00.' : full.length ? `${full.length === 1 ? 'One is' : `${full.length} are`} at its limit until ${full[0].resets}.` : 'All have room.'}`, '', `<button class="btn" data-a="addAccount">${ic('plus')}Sign in another account</button>`)}
    <table class="cmp acct-t"><thead><tr><th>Account</th><th>This session</th><th>This week</th><th>Signed in on</th><th>Working now</th></tr></thead><tbody>
    ${ACCOUNTS.map((a) => `<tr class="${a.out ? 'out' : ''}"><td><span class="tdp">${a.provider === 'codex' ? codexMark : claudeMark}<span class="col"><b>${esc(a.name)}</b><small>${esc(a.plan)}</small></span></span></td>
      ${a.out ? `<td colspan="2"><span class="t-muted">Not signed in on any machine</span></td>` : `<td><span class="ubar"><span class="bar ${a.session >= 100 ? 'full' : a.session >= 80 ? 'high' : ''}" style="--v:${a.session}%"><i></i></span><span class="pct">${a.session >= 100 ? 'At its limit' : `${a.session}% used`}</span></span><small>resets ${a.resets}</small></td><td><span class="ubar"><span class="bar ${a.week >= 80 ? 'high' : ''}" style="--v:${a.week}%"><i></i></span><span class="pct">${a.week}% used</span></span><small>resets ${a.weekResets}</small></td>`}
      <td>${MACHINES.filter((m) => m.signed[a.id]).map((m) => `<span class="ochip">${ic(m.icon)}${esc(m.name)}</span>`).join('') || `<button class="btn sm" data-a="addAccount">Sign in</button>`}</td><td>${a.out ? '' : usedBy(a) ? word(usedBy(a), 'thread') : '<span class="t-muted">—</span>'}</td></tr>`).join('')}</tbody></table>
    ${dsec('When an account runs out', `<div class="order"><span>Use them in this order</span>${live.map((a) => `<span class="ochip">${claudeMark}${esc(a.name)}</span>`).join(ic('right'))}</div>
      <label class="rrow"><span class="sw on" data-a="soon:A running thread would stop instead of moving" role="switch" aria-checked="true" tabindex="0"><i></i></span><span><b>Move a running thread to the next account</b><small>It resumes from its last step. You are told under Decided for you.</small></span></label>
      <label class="rrow"><span class="sw ${S.moveKids ? 'on' : ''}" data-a="moveKids" role="switch" aria-checked="${!!S.moveKids}" tabindex="0"><i></i></span><span><b>Move helper threads too</b><small>${S.moveKids ? 'On: helpers follow their main thread.' : 'Off: helpers stop, and you are asked.'}</small></span></label>`)}
    ${dsec('Today', `<ol class="runs">${WHO.accountLog.map(([at, text]) => `<li><time>${at}</time><span>${esc(text)}</span></li>`).join('')}</ol>`)}
  </div>`;
}

function connectionsHTML() {
  const bad = CONNECTIONS.filter((c) => c.state === 'error');
  const users = (c) => P.filter((p) => p.connections.includes(c.id));
  const stateOf = (c) => (c.state === 'ok' ? okTag('Connected') : c.state === 'expiring' ? warnTag(esc(c.note)) : `<em class="ws bad">${ic('x')}${esc(c.note)}</em>`);
  return `<div class="fleet">${pageHead(`${countWord(CONNECTIONS.length, 'connection')}. ${bad.length ? `${bad.length === 1 ? 'One needs' : `${bad.length} need`} you to sign in again.` : 'All are working.'}`, '', `<button class="btn primary" data-a="addConnection">${ic('plus')}Add your own</button>`)}
    <ul class="conns">${CONNECTIONS.map((c) => { const open = S.open[`conn:${c.id}`]; return `<li class="${open ? 'open' : ''}">
      <button class="conn-top" data-a="toggle:conn:${c.id}"><span class="conn-ic">${ic(c.icon)}</span><span class="conn-name"><b>${esc(c.name)}</b><small>${esc(c.account)}</small></span><span class="conn-by">${esc(c.by)}</span><span class="conn-use">${users(c).slice(0, 4).map((p) => mono(p, 'm14')).join('') || '<small>No project</small>'}${users(c).length > 4 ? `<small>+${users(c).length - 4}</small>` : ''}</span>${stateOf(c)}${ic(open ? 'up' : 'down')}</button>
      ${open ? `<div class="conn-body"><dl><div><dt>May read</dt><dd>${esc(c.read)}</dd><em>Without asking</em></div><div><dt>May write</dt><dd>${esc(c.write)}</dd><em class="ask">Asks every time</em></div><div><dt>Tools</dt><dd>${c.tools} tools from this server</dd><button class="btn sm ghost" data-a="soon:Lists every tool, each marked as reading or writing">See them</button></div></dl>
        <div class="conn-proj"><span>Projects that may use it</span>${P.filter((p) => !p.quiet).map((p) => `<button class="pchip ${p.connections.includes(c.id) ? 'on' : ''}" data-a="allow:${c.id}:${p.id}">${mono(p, 'm14')}${esc(p.name)}</button>`).join('')}</div>
        <div class="call-row">${c.state === 'error' || c.state === 'expiring' ? `<button class="btn sm primary" data-a="reconnect:${c.id}">Sign in again</button>` : ''}<button class="btn sm ghost" data-a="soon:Disconnects it. Widgets and projects that use it stop working.">Disconnect</button></div></div>` : ''}</li>`; }).join('')}</ul>
    ${dsec('From the directory', `<div class="d-input bare">${ic('search')}<input id="dirSearch" placeholder="Search servers" autocomplete="off" aria-label="Search the directory" value="${esc(S.dir || '')}"></div><div class="dir" id="dirGrid">${dirHTML()}</div>`)}
  </div>`;
}
const dirHTML = () => { const q = (S.dir || '').toLowerCase(); const list = DIRECTORY.filter(([n, d]) => !q || `${n} ${d}`.toLowerCase().includes(q)); return list.map(([name, what, by]) => `<div class="dir-c"><span class="conn-ic">${esc(name[0])}</span><span><b>${esc(name)}</b><small>${esc(what)}</small></span><button class="btn sm" data-a="connect:${esc(name)}">Connect</button></div>`).join('') || `<p class="l-empty">Nothing called “${esc(S.dir)}”.</p>`; };

/* Adding a machine, step by step. Each step is what really has to happen on a new machine. */
const WIZ = ['Where it is', 'Install', 'Sign in', 'Repositories and secrets', 'Ready'];
const INSTALL = ['Connecting to alex@mini over SSH', 'Found Ubuntu 24.04, 8 cores, 16 GB of memory', 'Installing T3 Code server 0.1.11', 'Starting it as a service that survives a restart', 'Pairing it with your hub on pluto', 'Paired. The server answers.'];
function wizardHTML() {
  const w = S.wizard;
  const steps = `<ol class="wiz-steps">${WIZ.map((s, n) => `<li class="${n === w.step ? 'on' : n < w.step ? 'done' : ''}"><i>${n < w.step ? ic('check') : n + 1}</i>${s}</li>`).join('')}</ol>`;
  let body = '';
  if (w.step === 0) body = `<h2>Where is the machine?</h2>
    <div class="wiz-opts"><label class="wopt ${w.how === 'ssh' ? 'on' : ''}" data-a="wizHow:ssh"><b>I can reach it over SSH</b><small>Echo does the install from here.</small></label><label class="wopt ${w.how === 'paste' ? 'on' : ''}" data-a="wizHow:paste"><b>I am sitting at it</b><small>You paste one command in its terminal.</small></label></div>
    ${w.how === 'ssh' ? `<div class="d-input">${ic('terminal')}<input id="wizHost" value="${WHO.login}@mini" aria-label="SSH address" autocomplete="off"></div><p class="dnote">Uses the SSH key of This PC.</p>` : `<div class="cmd"><pre><i>$</i> curl -fsSL https://get.echo.example/install | sh -s -- --pair 4F7K-92QM</pre><p>The pairing code works once and for ten minutes.</p></div>`}`;
  if (w.step === 1) body = `<h2>Installing on mini</h2><p>This takes about a minute.</p><ol class="wiz-log">${INSTALL.slice(0, w.log).map((line, n) => `<li>${n === w.log - 1 && w.log < INSTALL.length ? ic('loader', 'spin') : ic('check')}${line}</li>`).join('')}</ol>`;
  if (w.step === 2) body = `<h2>Sign in on mini</h2>
    <ul class="wiz-list">${ACCOUNTS.map((a) => `<li>${a.provider === 'codex' ? codexMark : claudeMark}<span><b>${esc(a.name)}</b><small>${esc(a.plan)}</small></span>${w.signed[a.id] ? okTag('Signed in') : `<button class="btn sm" data-a="wizSign:${a.id}">Sign in</button>`}</li>`).join('')}</ul>`;
  if (w.step === 3) body = `<h2>What should it hold?</h2>
    <ul class="wiz-list">${P.filter((p) => !p.quiet && p.kind === 'code').map((p) => `<li><label><input type="checkbox" ${w.projects.includes(p.id) ? 'checked' : ''} data-wizp="${p.id}">${mono(p)}<span><b>${esc(p.name)}</b><small>${word(p.repos.length, 'repository', 'repositories')}</small></span></label></li>`).join('')}
    <li><label><input type="checkbox" checked>${ic('key')}<span><b>Secrets from Bitwarden</b><small>4 secrets, read when a thread needs one</small></span></label></li></ul>`;
  if (w.step === 4) body = `<div class="wiz-done"><span class="clear-ic">${ic('check')}</span><h2>mini is ready</h2><p>${word(w.projects.length, 'project')} can run on it now. It appears in each project’s rules, after the machines already there.</p></div>`;
  const canNext = w.step !== 1 || w.log >= INSTALL.length;
  return `<div class="wiz">${steps}<div class="wiz-body">${body}</div><div class="wiz-foot"><button class="btn ghost" data-a="closeOverlays">${w.step === 4 ? 'Close' : 'Cancel'}</button><span class="grow"></span>${w.step > 0 && w.step < 4 ? `<button class="btn" data-a="wizBack">Back</button>` : ''}${w.step < 4 ? `<button class="btn primary" data-a="wizNext" ${canNext ? '' : 'disabled'}>${w.step === 0 ? 'Install' : 'Continue'}</button>` : `<button class="btn primary" data-a="wizFinish">Show the machine</button>`}</div></div>`;
}
function customConnectionHTML() {
  const c = S.connect;
  return `<h2>Add your own connection</h2>
    <div class="seg"><button class="${c.kind === 'url' ? 'on' : ''}" data-a="connKind:url">A web address</button><button class="${c.kind === 'cmd' ? 'on' : ''}" data-a="connKind:cmd">A command on a machine</button></div>
    <div class="d-input">${ic(c.kind === 'url' ? 'globe' : 'terminal')}<input id="connAddr" value="${c.kind === 'url' ? 'https://mcp.example.com/mcp' : 'npx -y @acme/mcp-server'}" aria-label="Server" autocomplete="off"></div>
    ${c.tested ? `<div class="conn-test">${okTag('It answers. 12 tools found.')}<ul><li><b>7 read</b><span>search, list, get…</span><em>Without asking</em></li><li><b>5 write</b><span>create, update, delete…</span><em class="ask">Ask every time</em></li></ul></div>` : ''}
    <div class="wiz-foot"><button class="btn ghost" data-a="closeOverlays">Cancel</button><span class="grow"></span>${c.tested ? `<button class="btn primary" data-a="connAdd">Add it</button>` : `<button class="btn primary" data-a="connTest">Test it</button>`}</div>`;
}
