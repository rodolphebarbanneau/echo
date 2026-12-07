/* ── A widget's options, and its editor. At rest, a widget under the pointer shows an options button
      beside its speaker. Edit opens the widget's own page: its preview at each size, what it last read, its
      files and its versions, with a composer to ask for a change. ── */
const WREFRESH = { prs: 'Every 5 minutes', ci: 'Every 5 minutes', hosts: 'Every minute', usage: 'Every minute', calendar: 'Every 15 minutes', mail: 'Every 15 minutes', sentry: 'Every 15 minutes', cash: 'Every hour', invoices: 'Every hour', lines: 'Every hour', fare: 'Each day at 16:00', radio: 'While it plays' };
const WSLUG = { prs: 'pull-requests', ci: 'builds', hosts: 'staging-and-ci', cash: 'business-account', fare: 'direct-fare', lines: 'bank-lines', frame: 'frame-time', issues: 'approved-issues', store: 'before-testers-can-install', countdown: 'madeira' };
const WFILES = ['widget.json', 'data.js', 'view.html'];
const WVERSIONS = { prs: [
  { n: 3, when: '21 Nov', text: 'Each row shows the state of its checks' },
  { n: 2, when: '19 Nov', text: 'Wide by default, the repository under the title' },
  { n: 1, when: '18 Nov', text: 'First build' }] };
const slugOf = (id) => WSLUG[id] || WIDGETS[id].title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const refreshOf = (id) => WREFRESH[id] || 'Every 15 minutes';
const versionsOf = (id) => WVERSIONS[id] || (WVERSIONS[id] = [{ n: 1, when: '21 Nov', text: 'First build' }]);

function moreButton(id, w, float = false) {
  return `<button class="tb w-more ${float ? 'float' : ''}" data-a="widgetMenu:${id}" data-tip="Options" aria-label="Options for ${esc(w.title)}" aria-haspopup="menu">${ic('dots')}</button>`;
}
function widgetMenu(anchor, id) {
  const w = WIDGETS[id];
  menu(anchor, [
    ...(w.builtin ? [] : [{ label: 'Edit', icon: 'pen', run: () => { closeOverlays(); A.editWidget(null, id); } }]),
    { label: 'Move or resize', icon: 'blocks', run: () => { closeOverlays(); if (!S.edit) A.toggleEdit(); const n = $(`.board.edit [data-w="${id}"]`); if (n) n.focus({ preventScroll: true }); } },
    { sep: true },
    w.builtin ? { label: 'Hide', icon: 'eyeOff', run: () => { closeOverlays(); A.hideWidget(null, id); } } : { label: 'Remove', icon: 'x', run: () => { closeOverlays(); A.removeWidget(null, id); } },
  ], { width: 200 });
}

/* What the widget last read, taken from what it shows. */
function widgetData(id) {
  const box = document.createElement('div');
  box.innerHTML = WIDGETS[id].body('home');
  const text = (n) => n.textContent.replace(/\s+/g, ' ').trim();
  const stat = $('.stat b', box), note = $('.stat span', box);
  const rows = [...box.querySelectorAll('li')].filter((li) => !li.classList.contains('nowline')).map((li) => [...li.querySelectorAll('*')].filter((n) => !n.children.length && !n.closest('svg')).map(text).filter(Boolean));
  return { read: `2026-11-23T${NOW.time}:00`, ...(stat ? { value: text(stat), note: note ? text(note) : undefined } : {}), ...(rows.length ? { rows } : {}) };
}
function widgetFile(id, file) {
  const w = WIDGETS[id];
  if (file === 'widget.json') return JSON.stringify({ name: w.title, icon: w.icon, sizes: ['small', 'wide', 'full'], opens: w.size === 'l' ? 'wide' : w.size === 'xl' ? 'full' : 'small', refresh: refreshOf(id).toLowerCase(), reads: [w.src], writes: [], states: ['loading', 'empty', 'signed-out'] }, null, 2);
  if (file === 'data.js') return `// Runs on the hub, on the widget's refresh. It reaches only what widget.json lists under "reads".\nexport async function read(echo) {\n  const rows = await echo.read('${w.src}');\n  return { rows };\n}\n\n// What the speaker says.\nexport const summary = ({ rows }) => \`\${rows.length} in ${w.title}.\`;`;
  return `<echo-list rows="{rows}">\n  <echo-row title="{title}" note="{note}" state="{state}" time="{age}"></echo-row>\n</echo-list>\n\n<echo-empty>Nothing to show</echo-empty>`;
}

function widgetHeader() {
  const w = WIDGETS[S.w], tab = S.wtab || 'preview';
  const tabs = [['preview', 'Preview'], ['data', 'Data'], ['code', 'Code'], ['versions', 'Versions']];
  return [`<div class="crumb"><button class="crumb-link" data-a="openWidgets">${ic('blocks')}<span>Widgets</span></button><i>/</i><span class="crumb-now trunc"><span class="trunc">${esc(w.title)}</span></span></div><div class="screens we-tabs">${tabs.map(([k, label]) => `<button class="${tab === k ? 'on' : ''}" data-a="widgetTab:${k}">${label}</button>`).join('')}</div>`, ''];
}
function widgetPreview(id, w) {
  const size = S.wsize || (w.size === 'm' ? 's' : w.size), on = shownOn(id);
  const sizes = `<span class="w-seg we-seg" role="group" aria-label="Size">${SIZE_ORDER.map((k) => `<button class="${size === k ? 'on' : ''}" data-a="widgetSize:${k}" aria-pressed="${size === k}">${SIZE_SHORT[k]}</button>`).join('')}</span>`;
  const out = w.broken && !S.fixed;
  const checks = [['ok', 'Sizes', 'Fits Small, Wide and Full'], ['ok', 'Themes', 'Dark and light'], ['ok', 'Look', 'Echo’s colours, type and spacing only'], ['ok', 'States', 'Loading, empty and signed out are drawn'], [out ? 'warn' : 'ok', 'Reach', out ? `${w.src}: the sign-in expired yesterday` : `Reads ${w.src}. Writes nothing`]];
  return `<div class="we-top">${sizes}<span class="grow"></span><span class="fact plain">${ic('clock')}${esc(refreshOf(id))}</span><span class="fact plain">${ic('plug')}${esc(w.src)}</span><span class="fact plain">${ic('layers')}Version ${versionsOf(id)[0].n}</span></div>
    <div class="board we-stage"><article class="w w-${size} ${out ? 'broken' : ''}"><span class="w-tile" aria-hidden="true"></span><header class="w-head">${ic(w.icon)}<b>${esc(w.title)}</b></header><div class="w-body">${w.body('home')}</div></article></div>
    ${dsec('Checks', `<ul class="checks boxed">${checks.map(([st, k, v]) => `<li>${markOf(st)}<b>${k}</b><span>${esc(v)}</span></li>`).join('')}</ul>`)}
    ${dsec('Shown on', on.length ? `<ul class="checks boxed">${on.map((name) => `<li><span>${esc(name)}</span></li>`).join('')}</ul>` : '<p class="tl-none">No board</p>')}`;
}
function widgetEditorHTML() {
  const id = S.w, w = WIDGETS[id], tab = S.wtab || 'preview', list = versionsOf(id);
  const file = WFILES.includes(S.wfile) ? S.wfile : WFILES[0];
  const body = tab === 'preview' ? widgetPreview(id, w)
    : tab === 'data' ? `<div class="we-top"><span class="fact plain">${ic('clock')}Read at ${NOW.time}</span><span class="fact plain">${ic('plug')}${esc(w.src)}</span></div><div class="we-code"><pre class="termv">${esc(JSON.stringify(widgetData(id), null, 2))}</pre></div>`
    : tab === 'code' ? `<div class="we-top"><span class="w-seg we-seg">${WFILES.map((f) => `<button class="${file === f ? 'on' : ''}" data-a="widgetFile:${f}"><code>${f}</code></button>`).join('')}</span><span class="grow"></span><span class="fact plain">${ic('folder')}<code>widgets/${slugOf(id)}/</code></span></div><div class="we-code"><pre class="termv">${esc(widgetFile(id, file))}</pre></div>`
    : `<ul class="we-vers">${list.map((v, at) => `<li><b>Version ${v.n}</b><span class="trunc">${esc(v.text)}</span><time>${esc(v.when)}</time>${v.building ? `<em class="ws run">${ic('loader', 'spin')}Being built</em>` : at === list.findIndex((x) => !x.building) ? `<em class="ws ok">${ic('check')}In use</em>` : `<button class="btn sm" data-a="widgetRestore:${v.n}">Restore</button>`}</li>`).join('')}</ul>`;
  return `<article class="dt we" data-widget="${id}"><div class="dt-scroll"><div class="dt-in wide">${body}</div></div>
    <footer class="dt-call dk"><div class="comp-shell"><form class="comp dc-comp" data-form="wedit"><div class="dc-one"><textarea class="dc-prompt" rows="1" aria-label="Describe a change" placeholder="Describe a change"></textarea><button type="button" class="cbtn mic" data-a="talk" data-tip="Hold Space to talk">${ic('mic')}</button><button class="send" type="submit" aria-label="Send" data-tip="Send  Enter">${ic('arrowUp')}</button></div></form></div></footer></article>`;
}
function widgetAsk(text) {
  const list = versionsOf(S.w), v = { n: list[0].n + 1, when: 'Today', text, building: true };
  list.unshift(v);
  S.wtab = 'versions';
  render();
  setTimeout(() => { v.building = false; render(); }, 2600);
}
document.addEventListener('submit', (event) => {
  const form = event.target.closest('[data-form=wedit]');
  if (!form) return;
  event.preventDefault();
  const box = $('.dc-prompt', form), text = box.value.trim();
  if (text) widgetAsk(text);
}, true);
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || !event.target.matches || !event.target.matches('[data-form=wedit] .dc-prompt')) return;
  event.preventDefault(); event.stopPropagation();
  if (event.target.value.trim()) widgetAsk(event.target.value.trim());
}, true);

Object.assign(A, {
  widgetMenu: (el, id) => widgetMenu(el, id),
  editWidget: (el, id) => { closeOverlays(); S.wsize = null; go({ v: 'widget', w: id, wtab: 'preview', t: null, g: null, key: null }); },
  widgetTab: (el, tab) => { S.wtab = tab; render(); },
  widgetSize: (el, k) => { S.wsize = k; render(); },
  widgetFile: (el, file) => { S.wfile = file; render(); },
  widgetRestore: (el, n) => { const list = versionsOf(S.w), from = list.find((v) => v.n === Number(n)); list.unshift({ n: list[0].n + 1, when: 'Today', text: `Back to version ${n}: ${from.text.charAt(0).toLowerCase()}${from.text.slice(1)}` }); render(); },
});

/* For the presets of the address: a widget's options, open. */
function widgetMenuDemo() {
  const n = $('.board [data-w="prs"]'), page = $('#main .page');
  if (!n) return;
  page.scrollTop = n.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop - 120;
  n.classList.add('hot');
  widgetMenu($('.w-more', n), 'prs');
}
if (LAUNCH.get('do') === 'wmenu') setTimeout(widgetMenuDemo, 120);
