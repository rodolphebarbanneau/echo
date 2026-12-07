/* ── Widgets: small apps built once, that then run by themselves with no AI in the loop ── */
const stRow = (state, label) => `<span class="ws ${state}">${ic(state === 'ok' ? 'check' : state === 'run' ? 'loader' : state === 'bad' ? 'x' : 'clock', state === 'run' ? 'spin' : '')}${label}</span>`;
const PRS = [
  ['loftline/viewer', 147, 'Viewer fixes: per-frame performance', 'ok', 'Checks passed', '12m', 'loftline'], ['loftline/loftline', 652, 'Catalogue: align the showroom model', 'run', 'Checks running', '34m', 'loftline'],
  ['loftline/infra', 641, 'Staging hosts: render role', 'wait', 'Queued behind build-2', '50m', 'loftline'], ['amartin-labs/banter', 23, 'Dark theme', 'ok', 'Checks passed', '2d', 'banter'],
];
const CI = [['loftline/loftline', 'main', 'ok', 'Passed', '6m', 'loftline'], ['loftline/viewer', 'fix/viewer-per-frame', 'ok', 'Passed', '14m', 'loftline'], ['loftline/infra', 'release/rehearsal', 'wait', 'Queued, build-2 offline', '50m', 'loftline'], ['amartin-labs/banter', 'main', 'run', 'Running, step 4 of 7', '3m', 'banter'], ['lantern-notes/lantern', 'main', 'ok', 'Passed', '2d', 'lantern']];
const CASH = [22.1, 22.1, 21.4, 21.4, 23.9, 23.9, 23.2, 22.8, 22.8, 21.9, 21.9, 26.7, 26.7, 26.1, 25.4, 25.4, 24.9, 24.9, 24.2, 23.6, 23.6, 22.9, 22.9, 22.4, 21.9, 21.9, 21.7, 21.65, 21.65, 21.65];
const FARE = [398, 398, 421, 436, 436, 412, 412];

function lineChart(values, { unit = '', digits = 0, labels = [] } = {}) {
  const w = 300, h = 84, lo = Math.min(...values), hi = Math.max(...values), pad = 6;
  const x = (n) => (n / (values.length - 1)) * w;
  const y = (v) => pad + (1 - (v - lo) / (hi - lo || 1)) * (h - pad * 2);
  const path = values.map((v, n) => `${n ? 'L' : 'M'}${x(n).toFixed(1)} ${y(v).toFixed(1)}`).join('');
  const last = values.length - 1;
  const fmt = (v) => `${unit}${v.toLocaleString('en-GB', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  return `<svg class="line" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Line chart"><path class="line-area" d="${path}L${w} ${h}L0 ${h}Z"/><path class="line-path" d="${path}"/></svg>
    <span class="line-dot" style="left:100%;top:${(y(values[last]) / h) * 100}%"></span>
    <div class="line-hits">${values.map((v, n) => `<i data-tip="${labels[n] ? `${labels[n]}: ` : ''}${fmt(v)}" style="--y:${(y(v) / h) * 100}%"></i>`).join('')}</div>`;
}

const WIDGETS = {
  prs: { title: 'Pull requests', icon: 'pr', src: 'GitHub', size: 'l', body: (scope) => {
    const rows = PRS.filter((r) => scope === 'home' || r[6] === scope);
    return `<ul class="wl">${rows.map(([repo, n, title, st, label, age]) => `<li><span class="wl-main"><b>${esc(title)}</b><small><code>${esc(repo)}</code> #${n}</small></span>${stRow(st, label)}<em>${age}</em></li>`).join('') || '<li class="w-none">No open pull request.</li>'}</ul>`;
  } },
  ci: { title: 'Builds', icon: 'activity', src: 'GitHub Actions', size: 'l', body: (scope) => {
    const rows = CI.filter((r) => scope === 'home' || r[5] === scope);
    return `<ul class="wl">${rows.map(([repo, branch, st, label, age]) => `<li><span class="wl-main"><b><code>${esc(repo.split('/')[1])}</code></b><small>${esc(branch)}</small></span>${stRow(st, label)}<em>${age}</em></li>`).join('')}</ul>`;
  } },
  usage: { title: 'Usage', icon: 'gauge', src: 'This session', size: 'm', body: () => `${accountRows(true)}` },
  calendar: { title: 'Calendar', icon: 'calendar', src: 'Microsoft 365', size: 'm', body: () => `<ul class="cal"><li class="past"><time>09:30</time><span>Loftline stand-up</span></li><li class="past"><time>14:00</time><span>Call with Claire Besson</span><small>Atelier Nord</small></li><li class="nowline"><time>${NOW.time}</time><span>Now</span></li><li><time>19:00</time><span>Padel, court 3</span></li><li class="tomorrow"><time>Tue</time><span>VAT return due</span><small>Accounting has it ready</small></li></ul>` },
  mail: { title: 'Mail', icon: 'mail', src: 'Microsoft 365', size: 's', body: () => `<div class="stat"><b>0</b><span>need your answer</span></div><ul class="kv"><li><span>Answered today</span><b>3</b></li><li><span>Filed without an answer</span><b>38</b></li><li><span>Waiting on others</span><b>5</b></li></ul>` },
  dates: { title: 'Dates', icon: 'flag', src: 'From your goals', size: 'm', body: () => `<ul class="dates"><li><time class="soon">Tue 24</time><span><b>VAT return due</b><small>Accounting · ready to file</small></span></li><li><time>Wed 25</time><span><b>The 08:15 fare stops being held</b><small>Holidays · waits on you</small></span></li><li><time>9 Dec</time><span><b>Workshop at Atelier Nord</b><small>Mail and admin · NDA not signed</small></span></li><li><time>13 Feb</time><span><b>Madeira</b><small>Holidays · 1 of 4 booked</small></span></li></ul>` },
  hosts: { title: 'Staging and CI', icon: 'server', src: 'Health checks', size: 'm', body: () => `<ul class="wl tight">${[['staging-web-1', 'ok', 'Up'], ['staging-web-2', 'ok', 'Up'], ['staging-render-1', 'ok', 'Up'], ['build-1', 'ok', 'Taking jobs'], ['build-2', 'bad', 'Offline since 16:52']].map(([host, st, label]) => `<li><span class="wl-main"><b><code>${host}</code></b></span>${stRow(st, label)}</li>`).join('')}</ul>` },
  sentry: { title: 'Errors', icon: 'alert', src: 'Sentry', size: 's', body: () => `<div class="w-err">${ic('lock')}<b>Sentry sign-in expired yesterday</b><button class="btn sm" data-a="reconnect:sentry">Sign in again</button></div>`, broken: true },
  radio: { title: 'Radio', icon: 'radio', src: 'FIP', size: 's', body: () => `<div class="radio ${S.radio ? 'on' : ''}"><button class="radio-btn" data-a="radio" aria-label="${S.radio ? 'Pause' : 'Play'}">${ic(S.radio ? 'pause' : 'play')}</button><span><b>FIP</b><small>${S.radio ? 'Playing live' : 'Paused'}</small></span><span class="eq"><i></i><i></i><i></i><i></i></span></div>` },
  cash: { title: 'Business account', icon: 'bank', src: 'Bank, read only', size: 'l', body: () => `<div class="stat row"><b>€21,652.37</b><span>today · €18,412.37 after the VAT payment</span></div><div class="chart">${lineChart(CASH.map((v) => v * 1000), { unit: '€', labels: CASH.map((_, n) => `${n < 7 ? n + 25 : n - 6} ${n < 7 ? 'Oct' : 'Nov'}`) })}</div><div class="axis"><span>25 Oct</span><span>8 Nov</span><span>Today</span></div>` },
  invoices: { title: 'Invoices', icon: 'file', src: 'OneDrive/Work/Accounting', size: 'm', body: () => `<ul class="wl">${[['2026-024', 'Northwind', '€1,850', 'bad', '21 days late'], ['2026-029', 'Atelier Nord', '€2,400', 'wait', 'Due in 6 days'], ['2026-031', 'Atelier Nord', '€4,800', 'wait', 'Sent today'], ['2026-022', 'Meridian', '€3,100', 'ok', 'Paid on 19 Nov']].map(([n, who, amount, st, label]) => `<li><span class="wl-main"><b>${amount}</b><small>${n} · ${who}</small></span>${stRow(st, label)}</li>`).join('')}</ul>` },
  vat: { title: 'VAT', icon: 'card', src: 'From the October return', size: 's', body: () => `<div class="stat"><b>€3,240</b><span>due tomorrow, Tue 24 Nov</span></div><button class="btn sm" data-a="openItem:vat">Open the action</button>` },
  lines: { title: 'Bank lines', icon: 'list', src: 'Bank, read only', size: 's', body: () => `<div class="stat"><b>38</b><span>new since 1 November</span></div><ul class="kv"><li><span>Matched to a document</span><b>31</b></li><li><span>Being matched now</span><b>7</b></li></ul>` },
  frame: { title: 'Frame time', icon: 'zap', src: 'ATRIUM, debug bake', size: 's', body: () => `<div class="stat"><b>12.8 ms</b><span>was 21.4 ms before the fixes</span></div><p class="w-foot">This PC, over 300 frames</p>` },
  issues: { title: 'Approved issues', icon: 'listChecks', src: 'GitHub', size: 'm', body: () => `<ul class="wl">${[[84, 'Undo a sync', 'wait', 'Next'], [86, 'Delete a notebook', 'wait', 'After #84'], [85, 'Import from other note apps', 'wait', 'After #86'], [83, 'A local copy of every notebook', 'ok', 'Built, not pushed']].map(([n, title, st, label]) => `<li><span class="wl-main"><b>${title}</b><small>#${n}</small></span>${stRow(st, label)}</li>`).join('')}</ul>` },
  store: { title: 'Before testers can install', icon: 'listChecks', src: 'From the goal', size: 'm', body: () => `<ul class="wl">${[['Developer enrollment', 'ok', 'Done'], ['Export compliance', 'wait', 'Waits on you'], ['Share and invite pages', 'bad', 'Stopped'], ['First build uploaded', 'wait', 'Not started']].map(([title, st, label]) => `<li><span class="wl-main"><b>${title}</b></span>${stRow(st, label)}</li>`).join('')}</ul>` },
  countdown: { title: 'Madeira', icon: 'plane', src: 'From the goal', size: 's', body: () => `<div class="stat"><b>82 days</b><span>until Saturday 13 February</span></div><ul class="kv"><li><span>Booked</span><b>1 of 4</b></li></ul>` },
  fare: { title: 'Direct fare, for two', icon: 'plane', src: 'Read each day at 16:00', size: 'm', body: () => `<div class="stat row"><b>€412</b><span>held until Wed 25 Nov</span></div><div class="chart">${lineChart(FARE, { unit: '€', labels: ['17 Nov', '18 Nov', '19 Nov', '20 Nov', '21 Nov', '22 Nov', 'Today'] })}</div><div class="axis"><span>17 Nov</span><span>Today</span></div>` },
};
