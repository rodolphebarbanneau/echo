/* ── The detail of one row: the ask, the proof, and the call to make. One anatomy for every kind. ── */
const dsec = (label, body, extra = '') => `<section class="dsec"><h3>${label}${extra}</h3>${body}</section>`;
const markOf = (state) => (state === 'ok' ? `<i class="mk ok">${ic('check')}</i>` : state === 'warn' ? `<i class="mk warn">${ic('alert')}</i>` : `<i class="mk">${ic('circle')}</i>`);

const ranOn = (t) => (t ? `${esc(machine(t.machine).name)} · ${esc(t.model)} · ${esc(account(t.acct).name)}` : '');

/* The proof, by what it is. Each is something T3 Code, git, a connection or the thread itself really holds. */
const EVIDENCE = {
  change: (e, i) => {
    const open = S.open[`hunk:${i.id}`] !== false;
    return dsec('The change', `<div class="chg">
      <div class="chg-top">${ic('branch')}<code>${esc(e.repo)}</code><span class="chg-br"><code>${esc(e.from)}</code>${ic('arrowRight')}<code>${esc(e.to)}</code></span><span class="grow"></span><span class="diffn"><b>+${e.add}</b> <em>−${e.del}</em></span><button class="btn sm" data-a="openDiff:${i.p}:${i.t}">${ic('diff')}Open the diff</button></div>
      <ul class="chg-files">${e.files.map(([path, a, d], n) => `<li class="${n === 0 && open ? 'on' : ''}">${n === 0 ? `<button data-a="toggleHunk:${i.id}">${ic(open ? 'down' : 'right')}` : '<span class="pad"></span>'}<code>${esc(path)}</code>${n === 0 ? '</button>' : ''}<span class="grow"></span><span class="diffn"><b>+${a}</b> <em>−${d}</em></span></li>${n === 0 && open ? `<li class="chg-hunk"><pre class="diffv">${e.hunk.slice(1).map(([k, line]) => `<span class="l-${k}">${k === 'a' ? '+' : k === 'd' ? '−' : ' '} ${esc(line)}</span>`).join('')}</pre></li>` : ''}`).join('')}
        <li class="more"><span class="pad"></span><span>${e.more[0]} more files</span><span class="grow"></span><span class="diffn"><b>+${e.more[1]}</b> <em>−${e.more[2]}</em></span></li></ul></div>`);
  },
  doc: (e) => dsec('The document', `<div class="paper"><div class="paper-top">${ic('file')}<b>${esc(e.title)}</b><span>${esc(e.sub)}</span><span class="grow"></span><button class="btn sm" data-a="soon:Opens the document">Open</button></div>
    <table class="sheet-t">${e.rows.map(([k, v], n) => `<tr class="${n === e.rows.length - 1 ? 'total' : ''}"><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table></div>`),
  pay: (e) => dsec('The payment', `<dl class="slip"><div><dt>From</dt><dd>${esc(e.from)}</dd></div><div><dt>To</dt><dd>${esc(e.to)}</dd></div><div><dt>Reference</dt><dd><code>${esc(e.ref)}</code></dd></div><div><dt>When</dt><dd>${esc(e.when)}</dd></div><div class="amount"><dt>Amount</dt><dd>${esc(e.amount)}</dd></div></dl><p class="dnote">${esc(e.after)}</p>`),
  command: (e) => dsec('What will run', `<div class="cmd"><div class="cmd-top">${ic('terminal')}<span>${esc(e.where)}</span></div><pre><i>$</i> ${esc(e.cmd)}</pre>
    ${e.commits ? `<ul class="commits">${e.commits.map(([sha, msg]) => `<li>${ic('commit')}<code>${sha}</code><span>${esc(msg)}</span></li>`).join('')}</ul>` : ''}<p>${esc(e.stat)}</p></div>`),
  stopped: (e) => dsec('What happened', `<div class="err"><p>${ic('alert')}${esc(e.error)}</p><ul>${e.rows.map(([title, state]) => `<li><b>${esc(title)}</b><span>${esc(state)}</span></li>`).join('')}</ul></div>`),
  accounts: () => dsec('Your accounts right now', accountRows(true)),
  compare: (e) => dsec('The options', `<table class="cmp"><thead><tr>${e.cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${e.rows.map((r, n) => `<tr><td><kbd>${n + 1}</kbd>${esc(r[0])}</td>${r.slice(1).map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>${e.note ? `<p class="dnote">${ic('alert')}${esc(e.note)}</p>` : ''}`),
  mails: (e, i) => dsec(`${e.mails.length} drafts`, `<div class="mails">${e.mails.map((m, n) => {
    const open = (S.open[`mail:${i.id}`] ?? 0) === n;
    return `<div class="mailc ${open ? 'open' : ''} ${m.sent ? 'sent' : ''}"><button class="mail-top" data-a="openMail:${i.id}:${n}">${ic(open ? 'down' : 'right')}<span class="mail-to"><b>${esc(m.to)}</b><small>${esc(m.org)}</small></span><span class="mail-sub trunc">${esc(m.subject)}</span>${m.sent ? `<em>${m.sent}</em>` : ''}</button>
      ${open ? `<div class="mail-body">${esc(m.body)}</div>${m.sent ? '' : `<div class="mail-act"><button class="btn sm primary" data-a="mailDo:${i.id}:${n}:Sent">${ic('send')}Send</button><button class="btn sm" data-a="soon:The draft opens for editing">Edit</button><button class="btn sm ghost" data-a="mailDo:${i.id}:${n}:Skipped">Skip</button></div>`}` : ''}</div>`;
  }).join('')}</div>`),
  redline: (e) => dsec('The document', `<div class="paper"><div class="paper-top">${ic('file')}<b>${esc(e.title)}</b><span>${esc(e.sub)}</span><span class="grow"></span><button class="btn sm" data-a="soon:Opens the document with both changes marked">Open</button></div>
    ${e.clauses.map((c) => `<div class="clause"><div class="clause-n">${esc(c.n)}<b>${esc(c.head)}</b></div><p>${c.before ? `<del>${esc(c.before)}</del> ` : ''}<ins>${esc(c.after)}</ins></p><small>${esc(c.why)}</small></div>`).join('')}</div>`),
  plan: (e) => dsec('Threads it would start', `<table class="cmp plan"><thead><tr><th>Thread</th><th>Touches</th><th>Model</th><th>Machine</th></tr></thead><tbody>${e.threads.map((r) => `<tr><td>${esc(r[0])}</td><td><code>${esc(r[1])}</code></td><td>${esc(r[2])}</td><td>${esc(r[3])}</td></tr>`).join('')}</tbody></table>`),
};
function evidenceHTML(i) {
  const p = proj(i.p), g = goalOf(p, i.g);
  return `${i.changed ? dsec('What changed', `<ul class="bul">${i.changed.map((d) => `<li>${rich(d)}</li>`).join('')}</ul>${i.measure ? `<div class="measure"><span>${esc(i.measure.label)}</span><b><s>${esc(i.measure.from)}</s>${ic('arrowRight')}${esc(i.measure.to)}</b><small>${esc(i.measure.note)}</small></div>` : ''}`) : ''}
    ${i.found ? dsec(esc(i.found.title), `<ul class="checks boxed">${i.found.rows.map(([st, k, v, src]) => `<li>${markOf(st)}<b>${esc(k)}</b><span>${esc(v)}</span>${src ? `<code>${esc(src)}</code>` : ''}</li>`).join('')}</ul>`) : ''}
    ${i.checks ? dsec('How it was checked', `<ul class="checks boxed">${i.checks.map(([st, k, v]) => `<li>${markOf(st)}<b>${esc(k)}</b><span>${esc(v)}</span></li>`).join('')}</ul>`) : ''}
    ${i.kind === 'plan' && g ? dsec('Done when', `<ul class="checks boxed">${g.criteria.map((c) => `<li>${markOf(c.done ? 'ok' : '')}<span>${esc(c.text)}</span></li>`).join('')}</ul>`) : ''}
    ${i.ev.map((e) => EVIDENCE[e.type](e, i)).join('')}`;
}

function landedDetail(l) {
  const p = proj(l.p), t = l.t ? threadOf(p, l.t) : null;
  const repo = t && p.repos.length ? (p.repos.find((r) => r.id === t.repo) || p.repos[0]).name : '';
  return `<article class="dt"><div class="dt-scroll"><div class="dt-in">
    <div class="dt-facts top"><span class="fact plain">${ic('clock')}${esc(l.at.includes(' ') ? l.at : `Today at ${l.at}`)}</span><span class="fact plain">${l.by === 'you' ? `${ic('user')}Your call` : `${eyeMark('xs')}Landed by itself, within your rules`}</span>${t ? `<span class="fact plain">${ic(machine(t.machine).icon)}${ranOn(t)}</span>` : ''}</div>
    <h1 class="dt-ask">${esc(l.title)}</h1>
    <p class="dt-line">${esc(l.note)}</p>
    ${t && t.diff ? dsec('The change', `<div class="chg"><div class="chg-top">${ic('branch')}<code>${esc(repo)}</code><span class="chg-br"><code>${esc(t.branch)}</code>${ic('arrowRight')}<code>main</code></span><span class="grow"></span><span class="diffn"><b>+${t.diff[0]}</b> <em>−${t.diff[1]}</em></span><button class="btn sm" data-a="openDiff:${p.id}:${t.id}">${ic('diff')}Open the diff</button></div></div>`) : ''}
    ${t && t.kids && t.kids.length ? dsec('How it was checked', `<ul class="checks boxed">${t.kids.map((k) => `<li>${markOf(k.st === 'failed' ? 'warn' : 'ok')}<span>${esc(k.title)}</span></li>`).join('')}</ul>`) : ''}
  </div></div><footer class="dt-call"><div class="call-row">${t ? `<button class="btn" data-a="openThread:${p.id}:${t.id}">${ic('message')}Open the thread</button>` : ''}<button class="btn ghost" data-a="soon:Starts a follow-up thread from this result">Follow up</button><span class="grow"></span><button class="btn ghost" data-a="goBoard">Back to the board</button></div></footer></article>`;
}

function decidedDetail(d) {
  return `<article class="dt"><div class="dt-scroll"><div class="dt-in">
    <div class="dt-facts top"><span class="fact plain">${ic('clock')}Today at ${esc(d.at)}</span>${d.undone ? `<span class="fact due">${ic('undo')}Undone at your word</span>` : ''}</div>
    <h1 class="dt-ask">${esc(d.text)}</h1>
    <p class="dt-line">${esc(d.why)}</p>
  </div></div><footer class="dt-call"><div class="call-row">${d.undone ? '<span class="t-muted">Undone. The thread was told.</span>' : `<button class="btn" data-a="undoDecided:${d.id}">${ic('undo')}${esc(d.undo)}</button><button class="btn ghost" data-a="askNext:${d.id}">Ask me next time</button>`}<span class="grow"></span><button class="btn ghost" data-a="goBoard">Back to the board</button></div></footer></article>`;
}

function detailHTML(key) {
  const type = key.slice(0, 1), id = key.slice(2);
  if (type === 'i') return itemDetail(itemOf(id));
  if (type === 'l') return landedDetail(LANDED.find((l) => l.id === id));
  return decidedDetail(DECIDED.find((d) => d.id === id));
}

function accountRows(compact = false) {
  return `<ul class="accts ${compact ? 'compact' : ''}">${ACCOUNTS.filter((a) => !a.out || !compact).map((a) => `<li class="${a.session >= 100 ? 'full' : ''} ${a.out ? 'out' : ''}">${a.provider === 'codex' ? codexMark : claudeMark}<b>${esc(a.name)}</b>${a.out ? '<span class="t-muted">Not signed in</span>' : `<span class="bar" style="--v:${a.session}%"><i></i></span><em>${a.session >= 100 ? 'At its limit' : `${100 - a.session}% left`}</em><small>resets ${a.resets}</small>`}</li>`).join('')}</ul>`;
}
