/* ── A goal's page, and a project's rules ── */
const RUNS = {
  viewer: [['17:30', 'The second review of per-frame performance came back clean. Brought it to you.'], ['14:05', 'You merged #144. Marked “Fix resources and lifecycle” as done.'], ['13:52', 'Answered a question from the lifecycle thread itself, and listed it under Decided for you.'], ['09:12', 'Three reviews ended with 14 findings. Started three fix threads.']],
  rehearsal: [['16:58', 'The rehearsal is queued behind build-2, which stopped taking jobs. Started a thread to find out why.'], ['16:00', 'Nothing to do: the release was still building.'], ['11:20', 'The deploy token was rotated. Marked it as done.'], ['10:02', 'Staging hosts answer their health checks. Marked it as done.']],
  close: [['17:33', 'A second agent re-added the VAT return and found the same total. Brought it to you.'], ['09:40', 'You approved three invoices. Sent them and marked it as done.'], ['07:41', 'Matched the last 6 bank lines of October. One train ticket has no receipt.'], ['07:30', 'Read 38 new bank lines.']],
};
const CSTATE = { you: ['t-amber', 'Waits on you'], working: ['t-sky', 'Work under way'], waiting: ['t-muted', 'Waits for something else'], stopped: ['t-red', 'Stuck'] };
/* The orchestrator's last check of a goal: when, and after what. */
const lastCheck = (g) => (RUNS[g.id] || [])[0] || null;

function goalHTML(p, g) {
  const done = doneOf(g), all = g.criteria.length;
  const mine = openItems(p.id).filter((i) => i.g === g.id);
  const count = (s) => g.criteria.filter((c) => !c.done && c.state === s).length;
  const rest = all - done - count('you') - count('working') - count('waiting') - count('stopped');
  const parts = [[count('you'), 'waits on you', 'wait on you'], [count('working'), 'under way', 'under way'], [count('waiting'), 'waits for something else', 'wait for something else'], [count('stopped'), 'stuck', 'stuck'], [rest, 'not yet', 'not yet']].filter(([n]) => n).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
  const runs = RUNS[g.id] || convoOf(p.id).filter((m) => m.r === 'echo').slice(-4).reverse().map((m) => [m.at, m.text]);
  return `<div class="gp">
    <div class="dt-facts top">${g.due ? `<span class="fact due">${ic('flag')}Due ${esc(g.due)}</span>` : ''}<span class="fact plain">${ic(g.loop.on ? 'loop' : 'pause')}${g.loop.on ? `Loop ${esc(g.loop.every)}` : 'No loop'}</span><span class="fact plain">${mono(p, 'm14')}${esc(p.name)}</span></div>
    <h1>${esc(g.name)}</h1>
    ${g.standing ? '<p class="gp-sub">Standing goal</p>' : `<div class="gp-meter">${goalMeter(g, true)}<b>${done} of ${all}</b><span>${parts.join(' · ') || 'All done'}</span></div>`}
    ${mine.length ? `<div class="gp-needs">${mine.map((i) => `<button class="cv-item" data-a="openItem:${i.id}">${kindTag(i.kind)}<span class="trunc">${esc(i.ask)}</span>${ic('right')}</button>`).join('')}</div>` : ''}
    ${dsec('Done when', `${lastCheck(g) ? `<p class="gp-check">${ic('listChecks')}<span>Last checked at ${esc(lastCheck(g)[0])}: ${esc(lastCheck(g)[1])}</span></p>` : ''}<ul class="crit">${g.criteria.map((c, n) => criterionRow(p, g, c, n)).join('')}</ul><form class="crit-add" data-form="criterion" data-p="${p.id}" data-g="${g.id}">${ic('plus')}<input placeholder="Add a check" autocomplete="off" aria-label="Add a check"></form>${goalCloseRow(p, g)}`)}
    ${dsec('Loop', `<div class="loopc ${g.loop.on ? 'on' : ''}"><div class="loop-top">${ic(g.loop.on ? 'loop' : 'pause')}<span><b>${g.loop.on ? `Runs ${esc(g.loop.every)}` : 'The loop is off'}</b><small>${g.loop.on ? `Last run ${esc(g.loop.last || 'never')}${g.loop.next ? ` · next ${esc(g.loop.next)}` : ''}` : `Last run ${esc(g.loop.last || 'never')}`}</small></span><span class="grow"></span>${g.loop.on ? `<button class="btn sm" data-a="runLoop:${p.id}:${g.id}">${ic('play')}Run now</button>` : ''}<button class="btn sm ${g.loop.on ? '' : 'primary'}" data-a="toggleLoop:${p.id}:${g.id}">${g.loop.on ? 'Pause' : 'Turn on'}</button></div></div>`)}
    ${dsec('What the loop did', `<ol class="runs">${runs.map(([at, text]) => `<li><time>${esc(at)}</time><span>${esc(text)}</span></li>`).join('') || '<li><span class="t-muted">It has not run yet.</span></li>'}</ol>`)}
    <p class="gp-end"><button class="btn sm ghost" data-a="soon:Closes this goal. Its threads are not touched">Close the goal</button></p>
  </div>`;
}

/* Rules: how far the orchestrator may go alone in this project. */
const ruleOn = (p, key, fallback) => { const mine = (S.rules || (S.rules = {}))[p.id] || {}; return key in mine ? mine[key] : fallback; };
const switchRow = (p, key, fallback, title, text, locked = false) => `<label class="rrow ${locked ? 'locked' : ''}"><span class="sw ${ruleOn(p, key, fallback) ? 'on' : ''}" ${locked ? '' : `data-a="rule:${p.id}:${key}:${fallback ? 1 : 0}"`} role="switch" aria-checked="${ruleOn(p, key, fallback)}" tabindex="0"><i></i></span><span><b>${title}${locked ? ic('lock') : ''}</b><small>${text}</small></span></label>`;
function rulesHTML(p) {
  const code = p.kind === 'code';
  const landing = ruleOn(p, 'landing', 'ask');
  const learned = (S.learned || (S.learned = { loftline: [['Rebase on main before opening a pull request', '19 Nov']], books: [['Count the Paris to Lyon train as travel when the price matches', '12 Nov']] }))[p.id] || [];
  const radio = (id, title, text) => `<label class="rrow"><span class="rad ${landing === id ? 'on' : ''}" data-a="landing:${p.id}:${id}" role="radio" aria-checked="${landing === id}" tabindex="0"><i></i></span><span><b>${title}</b><small>${text}</small></span></label>`;
  return `<div class="rules">
    <h1>How far the orchestrator goes by itself in ${esc(p.name)}</h1>
    ${dsec('Asking you', switchRow(p, 'small', true, 'Decide small things itself', 'Choices that are cheap to undo. Each one is listed on the board under Decided for you, with an undo.') + switchRow(p, 'leave', true, 'Always ask before anything leaves this computer', code ? 'A push, a deploy, a command on a server. This cannot be switched off.' : 'A mail, a payment, a booking, a filing. This cannot be switched off.', true))}
    ${dsec('Review', switchRow(p, 'review', true, 'A second agent reviews every result before you see it', 'Findings go back to the thread. You see the work once a review comes back clean, or after three rounds.'))}
    ${dsec('Landing', radio('ask', 'Prepare, then ask', code ? 'The pull request is green and ready. Merging is yours.' : 'The mail is drafted, the form filled in, the transfer prepared. The last step is yours.') + (code ? radio('merge', 'Merge by itself once review and CI pass', 'Only into the branches you list. Anything that reaches production still asks.') : ''))}
    ${dsec('Where it runs', `<div class="order"><span>Machines, in order</span>${p.machines.map((m) => `<span class="ochip">${ic(machine(m).icon)}${esc(machine(m).name)}</span>`).join(ic('right'))}</div><div class="order"><span>Accounts, in order</span>${ACCOUNTS.filter((a) => !a.out).map((a) => `<span class="ochip">${claudeMark}${esc(a.name)}</span>`).join(ic('right'))}</div>`
      + switchRow(p, 'moveMain', true, 'Move a running thread to the next account when one runs out', 'It resumes from its last step.') + switchRow(p, 'moveKids', false, 'Do the same for helper threads', 'Off: helpers stop and you are asked.'))}
    ${dsec('Connections it may use', `<ul class="rconn">${p.connections.map((id) => { const c = CONNECTIONS.find((x) => x.id === id); return c ? `<li>${ic(c.icon)}<b>${esc(c.name)}</b><span>${esc(c.read)}</span><em>Reads freely</em><em class="ask">Asks before it writes</em></li>` : ''; }).join('')}</ul><button class="btn sm" data-a="openFleet:connections">${ic('plus')}Allow another connection</button>`)}
    ${dsec('Learned from you', learned.length ? `<ul class="learned">${learned.map(([text, when], n) => `<li><span class="sw on" data-a="soon:Switches this rule off" role="switch" aria-checked="true" tabindex="0"><i></i></span><span><b>${esc(text)}</b><small>Since ${esc(when)}, from “Do this yourself next time”</small></span><button class="tb" data-a="forget:${p.id}:${n}" data-tip="Forget this rule">${ic('trash')}</button></li>`).join('')}</ul>` : '<p class="plain-p">Nothing yet.</p>')}
  </div>`;
}
