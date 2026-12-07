/* The page with nothing in focus, and the page as it is. */
const obPlain = () => { const hot = ORB.hot; ORB.hot = null; const s = obLaid(); ORB.hot = hot; return s; }, obSpots = () => obLaid(), obFolded = () => false;
/* Presses and keys as a script makes them, run inside the page by scripted.mjs: one line for each check. */
const out = [], ok = (name, pass, more = '') => out.push(`${pass ? 'PASS' : 'FAIL'}  ${name}${more ? `  (${more})` : ''}`);
const key = (k) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const press = (sel) => { const el = document.querySelector(sel); if (el) el.click(); return !!el; };
const face = () => document.documentElement.dataset.face;
const q = (sel) => document.querySelector(sel), qa = (sel) => [...document.querySelectorAll(sel)];
try {
  /* 1. The composer. */
  const box = q('#obComp'), field = () => q('#obComp textarea.prompt');
  ok('one composer of the conversation on the page', qa('#prompt').length === 1 && !!field() && field().id === 'prompt');
  const comp = () => q('#obComp .comp'), at = (sel) => { const c = comp().getBoundingClientRect(), r = q(`#obComp ${sel}`).getBoundingClientRect(); return [r.left - c.left, c.right - r.right, c.bottom - r.bottom].map((v) => Math.round(v * 2) / 2); };
  const same = (a, b, side) => Math.abs(a[side] - b[side]) < 0.6 && Math.abs(a[2] - b[2]) < 0.6, hidden = (sel) => getComputedStyle(q(`#obComp ${sel}`)).visibility === 'hidden';
  const high = comp().offsetHeight, rest = { mic: at('.mic'), conv: at('.ob-convb'), send: at('.send') };
  ok('at rest it is one line: the microphone, the words, the conversation, Send', !box.classList.contains('open') && high <= Math.round(ORB.U * 5.4) + 1 && hidden('.attach') && hidden('.model') && hidden('#routeSlot'), `${high} px high`);
  ok('the microphone is round, comes first, and its hint says the key; no key is written in the composer', getComputedStyle(q('#obComp .mic')).borderRadius === '50%' && q('#obComp .comp-foot').firstElementChild === q('#obComp .mic') && q('#obComp .mic').dataset.tip === 'Hold to talk  Space' && !q('#obComp kbd'));
  field().focus();
  ok('in focus it opens: files, where it goes, the model', box.classList.contains('open') && !hidden('.attach') && !hidden('#routeSlot') && !hidden('.model') && comp().offsetHeight > high + 20, `${comp().offsetHeight} px high`);
  ok('opening it moves neither the microphone, the conversation nor Send, and keeps its corners', same(at('.mic'), rest.mic, 0) && same(at('.ob-convb'), rest.conv, 1) && same(at('.send'), rest.send, 1) && Math.abs(parseFloat(getComputedStyle(comp()).borderRadius) - ORB.U * 2.7) < 0.1, `microphone ${at('.mic')[0]} px from the left, Send ${at('.send')[1]} px from the right, both ${at('.send')[2]} px from the foot`);
  field().value = 'The leak is under the sink.\nHere is a photo.\nCan someone come before Friday?'; field().dispatchEvent(new Event('input', { bubbles: true }));
  ok('it grows with several lines', field().offsetHeight > 55, `${field().offsetHeight} px high`);
  attAdd('prompt', [{ name: 'leak.jpg', type: 'image/png', size: 248000, url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==' }]);
  ok('a file shows as a chip, an image with its picture', qa('#obComp .att-chip').length === 1 && !!q('#obComp .att-chip img'));
  const dt = new DataTransfer(); dt.items.add(new File(['quote'], 'Quote-plumber.pdf', { type: 'application/pdf' }));
  q('#obComp .comp').dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
  const lit = q('#obComp .comp').classList.contains('drop');
  q('#obComp .comp').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  ok('a file dragged over it lights it, and dropped is added', lit && qa('#obComp .att-chip').length === 2 && !q('#obComp .comp.drop'), qa('#obComp .att-chip b').map((b) => b.textContent).join(', '));
  const pasted = new DataTransfer(); pasted.items.add(new File(['x'], 'shot.png', { type: 'image/png' }));
  field().dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: pasted }));
  ok('a pasted image is added', qa('#obComp .att-chip').length === 3);
  press('#obComp .att-chip:last-child button');
  ok('a chip can be removed', qa('#obComp .att-chip').length === 2);
  const before = convoOf('home').length;
  field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  const sent = convoOf('home')[before];
  ok('Enter sends the words with the files', !!sent && sent.r === 'user' && /Friday/.test(sent.text) && sent.files && sent.files.length === 2 && !field().value && !qa('#obComp .att-chip').length);
  ok('what was sent is followed above the composer', !!ORB.cap && /Can someone come/.test(q('#obAbove .ob-cap').textContent));
  ok('that line says quietly how to open the rest, with a key', !!q('.ob-cap.tap .ob-cap-hint kbd') && !q('.ob-cap[data-tip]') && q('.ob-cap-hint kbd').textContent === 'C');
  field().blur();
  /* 2. The conversation. */
  ok('the composer has a conversation button', press('#obComp .ob-convb'));
  ok('a press opens the sheet, with the files in it', !!q('.ob-sheet #obLog') && S.sheet === '1' && qa('#obLog .cv-files .att-chip').length === 2);
  document.activeElement.blur();
  key('Escape');
  ok('Escape closes the sheet', !q('.ob-sheet') && !S.sheet);
  ok('the line above the composer opens it again', press('.ob-cap.tap p') && !!q('.ob-sheet'));
  ok('a press on the veil closes it', press('#obScrim button') && !q('.ob-sheet'));
  const full = q('#obTop [data-tip^="Full screen"]'); full.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
  ok('a hint draws its shortcut as a key', !!q('#tip kbd') && q('#tip kbd').textContent === 'F' && /^Full screen/.test(q('#tip').textContent), q('#tip').textContent);
  /* 2b. On an action, the same composer; and listening. */
  const it = openItems('home')[0];
  obRun(`orbGo:item:${it.id}`);
  ok('an action is answered in the same composer: microphone, files, Send', obLevel() === 'action' && !!q('#obComp .ob-comp textarea#obPrompt.prompt') && !q('.ob-pill') && !!q('#obComp .attach') && !q('#obComp .model') && !q('#obComp #routeSlot') && !q('#obComp .ob-convb') && !q('#obComp kbd'), q('#obPrompt') ? q('#obPrompt').placeholder : 'no field');
  ok('at rest it is the same line as at home', !box.classList.contains('open') && comp().offsetHeight === high && same(at('.mic'), rest.mic, 0) && same(at('.send'), rest.send, 1), `${comp().offsetHeight} px high`);
  key('a');
  ok('A asks about it first, in the same place; the key is in the hint', S.dcMode[it.id] === 'ask' && q('#obPrompt').placeholder === 'Ask about it first' && q('#obComp .ob-askb').classList.contains('on') && / {2}A$/.test(q('#obComp .ob-askb').dataset.tip) && box.classList.contains('open'));
  const asked = chatOf(it).length;
  q('#obPrompt').value = 'Why this one?\nIs there a cheaper way?'; q('#obPrompt').dispatchEvent(new Event('input', { bubbles: true }));
  attAdd('obPrompt', [{ name: 'bill.pdf', type: 'application/pdf', size: 52000 }]);
  ok('it takes several lines and files there too', q('#obPrompt').offsetHeight > 55 && qa('#obComp .att-chip').length === 1 && q('#obComp .send').classList.contains('ready'));
  q('#obPrompt').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  const first = chatOf(it)[asked];
  ok('Enter asks, with the file', !!first && first.r === 'user' && /cheaper/.test(first.text) && !!first.files && first.files.length === 1 && !q('#obPrompt').value && !qa('#obComp .att-chip').length);
  document.activeElement.blur(); obRun('orbGo:home');
  obListen(true);
  ok('listening lights the microphone and says so in the place of the words', !!q('#obComp .comp.listening') && field().placeholder === 'Listening…' && getComputedStyle(q('#obComp .mic')).color === 'rgb(255, 255, 255)');
  obListen(false);
  ok('what was heard is written in the composer, which opens', !!field().value && box.classList.contains('open') && !q('#obComp .comp.listening'), field().value);
  field().value = ''; field().dispatchEvent(new Event('input', { bubbles: true })); field().blur();
  /* 3. The path and the boards. */
  const names = () => qa('.ob-faces button[data-n]:not(.orbit)').map((b) => b.textContent.trim()).join(' | '), spot = () => Math.round(q('.ob-faces button[data-n]:not(.orbit)').getBoundingClientRect().left * 2) / 2;
  const mid = () => { const r = q('.ob-faces').getBoundingClientRect(), o = q('#orbit').getBoundingClientRect(); return Math.abs(r.left + r.width / 2 - o.left - o.width / 2); };
  const clear = () => { const r = q('.ob-faces').getBoundingClientRect(); return r.left >= q('.ob-crumb').getBoundingClientRect().right + 16 && r.right <= q('#obTop').getBoundingClientRect().left - 16; };
  ok('at home the boards are named at the centre of the bar, after the name of the orbits, which is the one in use', q('.ob-faces').firstElementChild.matches('.orbit.on') && q('.ob-faces .orbit').textContent.trim() === OB_FACE_NAME && qa('.ob-faces .on').length === 1 && names() === 'Board | Money' && !q('.ob-faces .more') && !q('.ob-crumb .ob-faces') && mid() < 1.5 && q('.ob-crumb').textContent.trim() === 'Echo', `${mid().toFixed(1)} px off the centre`);
  const before0 = spot();
  press('[data-a="orbFace:board:money"]');
  ok('a press on a board shows it, the detail view’s own page', face() === 'board' && S.board === 'money' && q('#main .board') === q('#page .board'));
  ok('the names keep their place: New board stands after them, the name of the orbits before them, no longer in use', spot() === before0 && mid() < 1.5 && !q('.ob-faces .back') && q('.ob-faces').firstElementChild.matches('.orbit:not(.on)') && !!q('.ob-faces .add') && q('.ob-faces .add').getBoundingClientRect().left > q('.ob-faces .on').getBoundingClientRect().right, `the first name ${spot()} px from the left, as on the orbit`);
  const gapOf = (a, b) => Math.round((b.getBoundingClientRect().left - a.getBoundingClientRect().right) * 2) / 2, tabs = qa('.ob-faces button[data-n]:not(.orbit)');
  ok('New board is as far from the last name as the names are from each other', gapOf(tabs[0], tabs[1]) === gapOf(tabs[1], q('.ob-faces .add')), `${gapOf(tabs[0], tabs[1])} px and ${gapOf(tabs[1], q('.ob-faces .add'))} px`);
  ok('Edit the board', press('#obTop [data-a="toggleEdit"]') && S.edit && !!q('#main .board.edit'));
  const named = q('.ob-faces .bname input'), wide = q('.ob-faces .bname') ? q('.ob-faces .bname').getBoundingClientRect().width : 0;
  ok('while it is edited, the board’s name is a field, in its place', !!named && named.value === 'Money' && spot() === before0 && mid() < 1.5, named ? `${wide.toFixed(1)} px wide` : 'no field');
  named.focus(); named.value = 'Budget'; named.dispatchEvent(new Event('input', { bubbles: true })); named.dispatchEvent(new Event('change', { bubbles: true }));
  ok('what is written there renames the board', boardsOf('home')[1][1] === 'Budget' && q('.ob-faces .bname input').value === 'Budget' && S.edit);
  key('Escape');
  ok('and it keeps the name once editing is over', !S.edit && names() === 'Board | Budget' && face() === 'board');
  boardsOf('home')[1][1] = 'Money'; render();
  ok('the last name of the path leads back to the orbit', q('.ob-crumb .here') === q('.ob-home') && press('.ob-crumb .here') && face() !== 'board' && spot() === before0);
  const arrows = () => qa('.ob-crumb .ob-nav button');
  ok('back and forward stand after the path', arrows().length === 2 && q('.ob-crumb').lastElementChild === q('.ob-nav') && arrows()[0].dataset.tip === 'Back  Alt ←' && arrows()[1].dataset.tip === 'Forward  Alt →' && !arrows()[0].disabled && arrows()[1].disabled);
  arrows()[0].click();
  ok('back returns to the board one came from', face() === 'board' && S.board === 'money' && !arrows()[1].disabled);
  arrows()[1].click();
  ok('and forward to the orbit again', face() !== 'board' && S.v === 'home' && arrows()[1].disabled);
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true }));
  ok('Alt and the left arrow do the same', face() === 'board' && S.board === 'money');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true }));
  const homeTop = Math.round(q('.ob-brief h1').getBoundingClientRect().top * 2) / 2;
  press('[data-a="orbFace:board:money"]');
  ok('Echo leads back to the orbit', press('.ob-home') && face() !== 'board' && S.face === 'orbit' && S.v === 'home');
  /* 3b. More boards, and less room. */
  ['Releases', 'Health', 'Team', 'Travel'].forEach((n, k) => boardsOf('home').push([`x${k}`, n])); render();
  ok('on a wide screen five are named, and the rest are behind three dots', names() === 'Board | Money | Releases | Health | Team' && !!q('.ob-faces .more') && mid() < 1.5 && clear(), `${names()}, on a page ${Math.round(ORB.W)} px wide`);
  const root = q('#orbit'); root.style.right = 'auto'; root.style.width = '1400px'; render();
  ok('on a smaller one, three', names() === 'Board | Money | Releases' && !!q('.ob-faces .more') && mid() < 1.5 && clear(), 'a page 1400 px wide');
  press('.ob-faces .more');
  ok('the dots open a menu of the others, and New board', qa('#overlays .menu button').map((b) => b.textContent.trim()).join(' | ') === 'Health | Team | Travel | New board');
  press('#overlays .menu button:nth-of-type(2)');
  ok('one chosen there is shown, and takes the last place', face() === 'board' && S.board === 'x2' && names() === 'Board | Money | Team' && q('.ob-faces .on').textContent.trim() === 'Team' && !q('#overlays .menu') && mid() < 1.5, names());
  press('.ob-home');
  root.style.width = '860px'; render();
  ok('in a small window the names give way to one button on the right of the bar', !q('.ob-faces') && !!q('#obTop .ob-allb.tb') && q('#obTop').firstElementChild === q('.ob-allb'), 'a page 860 px wide');
  press('#obTop .ob-allb');
  ok('it opens a menu of the orbits, every board, and New board', qa('#overlays .menu button').map((b) => b.textContent.trim()).join(' | ') === `${OB_FACE_NAME} | Board | Money | Releases | Health | Team | Travel | New board`);
  press('#overlays .menu button:nth-of-type(5)');
  ok('on a board, the button names it', face() === 'board' && S.board === 'x1' && q('#obTop .ob-allb.btn').textContent.trim() === 'Health' && !q('.ob-faces'));
  A.toggleEdit();
  ok('and while it is edited, its name is a field beside the button', !!q('#obTop .ob-allb.tb') && !!q('#obTop .bname input') && q('#obTop .bname input').value === 'Health');
  A.toggleEdit();
  press('.ob-home');
  root.style.right = ''; root.style.width = ''; render();
  ok('and the names come back with the room', names() === 'Board | Money | Releases | Health | Team' && !q('#obTop .ob-allb') && mid() < 1.5);
  boardsOf('home').splice(2); render();
  ok('with two boards again, no dots', names() === 'Board | Money' && !q('.ob-faces .more'));
  press('[data-a="orbFace:board:money"]'); press('.ob-faces .add');
  ok('New board asks for a name, with Cancel and Create', !!q('#overlays .dialog #boardName') && document.activeElement === q('#boardName') && q('#overlays .dialog .btn.primary').disabled && qa('#overlays .dialog .wiz-foot button').map((b) => b.textContent.trim()).join(' | ') === 'Cancel | Create' && boardsOf('home').length === 2);
  press('#overlays .dialog .btn.ghost');
  ok('Cancel makes nothing', !q('#overlays .dialog') && boardsOf('home').length === 2);
  press('.ob-faces .add'); q('#boardName').value = 'Trips'; q('#boardName').dispatchEvent(new Event('input', { bubbles: true }));
  const can = !q('#overlays .dialog .btn.primary').disabled;
  q('#overlays form').requestSubmit();
  ok('Create makes the board with that name and shows it', can && boardsOf('home').length === 3 && boardsOf('home')[2][1] === 'Trips' && face() === 'board' && names() === 'Board | Money | Trips' && q('.ob-faces .on').textContent.trim() === 'Trips' && !q('#overlays .dialog'), names());
  boardsOf('home').splice(2); press('.ob-home');
  ok('nothing stands over the headline, and nothing opens a panel of what landed', !q('.ob-brief .ob-kick') && q('.ob-brief').firstElementChild.tagName === 'H1' && !q('#obSince') && !A.orbSince);
  const p = P.find((x) => x.goals.length && x.id !== 'system');
  obRun(`orbGo:project:${p.id}`);
  ok('on a project the boards are at the centre too, clear of its path', obLevel() === 'project' && qa('.ob-faces button').length >= 1 && !q('.ob-crumb > b') && q('.ob-crumb .here').textContent.includes(p.name) && !q('.ob-crumb .ob-faces') && mid() < 1.5 && clear(), `${q('.ob-crumb').textContent.replace(/\s+/g, ' ').trim()} · ${names()}`);
  const pad = (b) => { const c = getComputedStyle(b); return [c.paddingLeft, c.paddingRight, c.marginLeft, c.marginRight].join(' '); }, names2 = qa('.ob-crumb > button'), strokes = qa('.ob-crumb > i');
  ok('every name of the path is a button, with the same room round each', names2.length === strokes.length + 1 && new Set(names2.map(pad)).size === 1 && getComputedStyle(q('.ob-crumb')).columnGap === '0px' && new Set(strokes.map((i) => i.getBoundingClientRect().width)).size === 1, `${names2.length} names, each ${pad(names2[0])}`);
  ok('a project’s headline starts at the height of the one at home', Math.abs(Math.round(q('.ob-pbrief h1').getBoundingClientRect().top * 2) / 2 - homeTop) < 1, `${q('.ob-pbrief h1').getBoundingClientRect().top} and ${homeTop}`);
  /* 3c. The lists of a project's page. */
  const long = ['Sort the receipts', 'Scan the lease', 'Renew the passport', 'Call the insurer', 'File the school form', 'Compare two quotes', 'Book the chimney sweep', 'Find the warranty', 'Cancel the old plan', 'Order the stamps', 'Ask for the certificate', 'Check the meter'];
  const like = p.threads[0];
  long.forEach((title, k) => p.threads.push({ ...like, id: `long${k}`, g: null, title, st: 'idle', ago: `${k + 2}d`, landed: undefined, steps: [], kids: [] }));
  A.orbTab(null, p.id, 'threads');
  const L = () => ORB.list, rowsOf = () => [...ORB.nodes.entries()].filter(([k, e]) => k.startsWith('th:') && !e.gone).sort((a, b) => a[1].ty - b[1].ty), o0 = q('#orbit').getBoundingClientRect();
  ok('a long list is whole on the page, in a box of its own, with a thumb and no "more"', rowsOf().length === p.threads.length && L().height > L().bottom - L().top && q('#obBar').classList.contains('on') && !q('.ob-pgr') && rowsOf().every(([, e]) => e.el.parentNode.id === 'obList'), `${rowsOf().length} rows, ${Math.round(L().height)} px in ${Math.round(L().bottom - L().top)}`);
  const firstRow = rowsOf()[0][0], y0 = ORB.nodes.get(firstRow).y;
  q('#orbit').dispatchEvent(new WheelEvent('wheel', { deltaY: 260, clientX: o0.left + L().x + 120, clientY: o0.top + (L().top + L().bottom) / 2, bubbles: true, cancelable: true }));
  ok('the wheel scrolls it, and the rows go with it', ORB.sy === 260 && Math.abs(ORB.nodes.get(firstRow).y - (y0 - 260)) < 0.6 && ORB.nodes.get(firstRow).y < L().top, `scrolled ${ORB.sy} px`);
  Object.assign(ORB, { px: L().x + 120, py: L().top - 20, block: false, kbMode: false }); obStep(16, 0);
  ok('a row that has gone under the tabs is not pointed at', !(ORB.cur || '').startsWith('th:'), ORB.cur || 'nothing');
  q('#orbit').dispatchEvent(new WheelEvent('wheel', { deltaY: 9000, clientX: o0.left + L().x + 120, clientY: o0.top + (L().top + L().bottom) / 2, bubbles: true, cancelable: true }));
  const lastRow = rowsOf().pop()[1];
  ok('it stops with its last row in sight', Math.abs(ORB.sy - (L().height - (L().bottom - L().top))) < 0.6 && lastRow.y + lastRow.hit[3] < L().bottom, `the last row ends ${Math.round(L().bottom - lastRow.y - lastRow.hit[3])} px above the foot`);
  Object.assign(ORB, { kb: firstRow, kbMode: true }); obReveal(firstRow); obStep(16, 0);
  ok('what the keys choose is brought into sight', ORB.sy < 2 && ORB.nodes.get(firstRow).y > L().top, `scrolled ${ORB.sy} px`);
  ORB.kb = null;
  const opens = rowsOf().find(([, e]) => e.act.startsWith('orbThread'));
  opens[1].el.querySelector('.ob-l').click();
  ok('one press on a row opens it', S.view === 'detail' && S.v === 'thread' && S.t === opens[0].slice(3), `${S.view} ${S.v}`);
  A.histBack();
  ok('and Back returns to the project, in the orbit view', S.view === 'orbit' && obLevel() === 'project' && S.p === p.id);
  p.threads.splice(p.threads.length - long.length); render();
  A.orbTab(null, p.id, 'goals');
  ok('no line runs from the goals to the rings', ![...ORB.lines.keys()].some((k) => k.startsWith('lg:')) && [...ORB.nodes.keys()].some((k) => k.startsWith('g:')));
  delete ORB.tab[p.id]; render();
  ['A board with a very long name', 'Another board with a long name', 'A third one, long as well'].forEach((n, k) => boardsOf(p.id).push([`y${k}`, n])); root.style.right = 'auto'; root.style.width = '920px'; render();
  ok('names that would come too near the path give way too', !q('.ob-faces') && !!q('#obTop .ob-allb'), 'three long names, on a page 920 px wide');
  boardsOf(p.id).splice(1); root.style.right = ''; root.style.width = ''; render();
  press('.ob-faces button:not(.orbit)');
  ok('its board, and its name leads back to its orbit', face() === 'board' && press(`.ob-crumb [data-a="orbFace:orbit"]`) && face() !== 'board' && obLevel() === 'project');
  press('.ob-faces button:not(.orbit)');
  ok('and so does the name of the orbits, before the boards\' names', face() === 'board' && press('.ob-faces .orbit') && face() !== 'board' && obLevel() === 'project' && q('.ob-faces .orbit').matches('.on'));
  /* 4. A goal is part of its project's page. */
  ORB.calm = false; ORB.snap = false; obStep(16, performance.now());
  obRun(`orbGo:goal:${p.id}:${p.goals[0].id}`);
  let far = 0, dim = 0; ORB.nodes.forEach((e) => { if (e.gone) return; far = Math.max(far, Math.hypot(e.x - e.tx, e.y - e.ty)); dim = Math.max(dim, Math.abs(e.o - e.to)); });
  ok('going into a goal moves nothing', obLevel() === 'goal' && far < 1 && dim < 0.01, `furthest mark ${far.toFixed(1)} px from its place`);
  ok('the path stays the project’s, with its boards', !q('.ob-crumb').textContent.includes(p.goals[0].name) && qa('.ob-faces button').length >= 1 && !!q(`.ob-crumb [data-a="orbGo:project:${p.id}"]`), q('.ob-crumb').textContent.replace(/\s+/g, ' ').trim());
  obRun(`orbGo:project:${p.id}`);
  far = 0; ORB.nodes.forEach((e) => { if (!e.gone) far = Math.max(far, Math.hypot(e.x - e.tx, e.y - e.ty)); });
  ok('nor coming back out of it', obLevel() === 'project' && far < 1);
  ORB.calm = true;
  /* 4b. With a goal open, a press on the picture chooses; it does not leave the orbit view. */
  const withDots = P.find((x) => x.id !== 'system' && x.goals.some((g) => !g.achieved) && x.threads.some((t) => t.st !== 'done'));
  if (withDots) {
    const g0 = withDots.goals.find((g) => !g.achieved);
    obRun(`orbGo:goal:${withDots.id}:${g0.id}`);
    const dotIds = [...ORB.nodes.keys()].filter((k) => k.startsWith('td:')), tied = g0.criteria.filter((c) => !c.done && c.t).map((c) => c.t), other = dotIds.find((d) => !tied.includes(d.split(':')[2])), own = dotIds.find((d) => tied.includes(d.split(':')[2]));
    if (own) { obPressOn(own); ok('with a goal open, a thread’s dot chooses its check', obLevel() === 'goal' && S.view === 'orbit' && /^c:/.test(ORB.kb || ''), `${obLevel()} ${ORB.kb}`); }
    if (other) { obRun(`orbGo:goal:${withDots.id}:${g0.id}`); obPressOn(other); ok('a dot of another thread shows it among the project’s threads, still in the orbit view', S.view === 'orbit' && obLevel() === 'project' && ORB.tab[withDots.id] === 'threads' && ORB.kb === other && ORB.nodes.get(`th:${other.split(':')[2]}`).el.classList.contains('foc') === (obStep(16, 0), true) , `${S.view} ${obLevel()} ${ORB.kb}`); }
    ok('a goal was found with dots to press', !!(own || other), dotIds.join(' '));
  }
  obRun('orbGo:home');
  /* 4c. A cluster: what it is stands over the headline, which keeps its place; its centre leads back. */
  const two = obActive().filter((x) => x.id !== 'system' && x.kind !== 'scratch').slice(0, 2).map((x) => x.id);
  setsOf().push({ id: 'g-trial', name: 'Trial', ids: two }); render();
  A.orbGroup(null, 'g-trial');
  const centre = ORB.nodes.get('g:g-trial');
  ok('in a cluster, the headline keeps the place it has at home', S.grp === 'g-trial' && Math.abs(Math.round(q('.ob-brief h1').getBoundingClientRect().top * 2) / 2 - homeTop) < 1, `${q('.ob-brief h1').getBoundingClientRect().top} and ${homeTop}`);
  ok('nothing stands over its headline: the path names the cluster', !q('.ob-brief .ob-kick') && q('.ob-brief').firstElementChild.tagName === 'H1' && q('.ob-crumb .here').textContent.trim() === 'Trial', q('.ob-crumb').textContent.trim());
  ok('its centre is a round button that leads back, with the hint of every button', !!centre && centre.el.classList.contains('ob-out') && centre.el.textContent.trim() === '' && !!centre.el.querySelector('[data-tip="Back to Echo  Esc"] svg') && centre.act === 'orbGroup:');
  ok('the cluster\'s name in the path is a button too', !q('.ob-crumb > b') && q('.ob-crumb .here').textContent.trim() === 'Trial' && qa('.ob-crumb .ob-nav button').length === 2);
  centre.el.querySelector('.ob-b').click();
  ok('a press on the centre goes back to Echo', !S.grp && obLevel() === 'home');
  setsOf().splice(setsOf().findIndex((x) => x.id === 'g-trial'), 1); render();
  /* 5. The threads with no project. */
  const none = ORB.nodes.get('p:loose'), dots = [...ORB.nodes.keys()].filter((k) => k.startsWith('td:loose:'));
  ok('threads with no project are a project of their own, among the others', !!none && /No project/.test(none.el.textContent) && !ORB.nodes.has('centre') && obSpots(obHomeAt()).some((s) => s.p.id === 'loose'), none ? none.el.textContent.trim().replace(/\s+/g, ' ') : 'no such project');
  ok('the one at work turns round it', dots.join(' ') === 'td:loose:plumber' && ORB.nodes.get(dots[0]).orbit.around === 'p:loose', dots.join(' '));
  const e = ORB.nodes.get('td:loose:plumber'), live = obSpots(obHomeAt()).map((s) => s.y / ORB.U);
  Object.assign(ORB, { px: e.x, py: e.y, block: false, kbMode: false }); obStep(16, 0);
  ok('pointing at it names it', ORB.cur === 'td:loose:plumber' && /Find a plumber/.test(e.el.textContent));
  ok('the picture is centred on the page, between the headline and the composer', Math.abs(obHomeAt()[1] / ORB.H - 0.5) < 0.001 && live.length > 0);
  obRun(none.act);
  if (obLevel() !== 'project') obRun(none.act);
  const rows = [...ORB.nodes.keys()].filter((k) => k.startsWith('th:'));
  ok('it has a page like any project, with its threads', obLevel() === 'project' && S.p === 'loose' && /No project/.test(q('.ob-crumb .here').textContent) && rows.length === 4 && /Four threads with no project/.test(q('.ob-pbrief h1').textContent), `${q('.ob-pbrief h1').textContent} · ${rows.join(' ')}`);
  ok('no board of its own, and what is written there is said to Echo', !q('.ob-faces') && !q('#obTop .ob-allb') && scopeNow() === 'home' && !!q('#obComp textarea.prompt'));
  key('v');
  ok('the detail view has no such page: it goes home', S.view === 'detail' && S.v === 'home' && !S.p);
  key('v'); obRun('orbGo:project:loose');
  obRun(ORB.nodes.get('th:plumber').act);
  ok('a press on a thread opens it', S.view === 'detail' && S.v === 'thread' && S.t === 'plumber' && !S.p);
  ok('in the detail view the composer is the same, with its files', qa('#prompt').length <= 1 && !!q('.comp .comp-att') && !!q('.comp .attach[data-a="attach"]'));
  go({ v: 'home', p: null, t: null, g: null, key: null, tab: 'board', board: 'money' }); A.toggleEdit();
  const there = q('.screens .bname input');
  ok('in the detail view too, a board’s name is a field while it is edited', S.view === 'detail' && !!there && there.value === 'Money');
  there.value = 'Budget'; there.dispatchEvent(new Event('change', { bubbles: true })); A.toggleEdit();
  ok('and renaming it there renames it', boardsOf('home')[1][1] === 'Budget' && qa('.screens button').some((b) => b.textContent.trim() === 'Budget'));
  press('.screens .add');
  ok('New board asks for a name there too', !!q('#overlays .dialog #boardName'));
  closeOverlays();

  /* 9. Where projects are at home, and what focus does. */
  {
  Object.assign(S, { view: 'orbit', face: 'orbit', grp: '' }); A.orbGo(null, 'home'); A.orbCalm(); obStep(16, 0);
  const u4 = ORB.U, mid = obHomeAt(), boxOf = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }, meet = (a, b, pad = 0) => a[0] < b[2] + pad && b[0] < a[2] + pad && a[1] < b[3] + pad && b[1] < a[3] + pad;
  const shown = (sel) => qa(sel).filter((el) => { const n = el.closest('.ob-n'); return el.getClientRects().length && (!n || +n.style.opacity > 0.5); });
  const parts = () => shown('#obNodes .ob-proj .ob-b, #obNodes .ob-proj .ob-l.always, #obNodes .ob-act .ob-b, #obNodes .ob-nm, #obNodes .ob-tag .ob-b, #obNodes .ob-tag .ob-l'), kept = () => [q('#obHead .ob-brief h1'), q('#obHead .ob-then'), q('#obComp'), q('#obAbove .ob-sug')].filter(Boolean).map(boxOf);
  const stage = boxOf(q('#orbit')), astray = () => parts().filter((el) => { const b = boxOf(el); return b[0] < stage[0] || b[2] > stage[2] || b[1] < stage[1] + 4 * u4 || b[3] > stage[3] || kept().some((k) => meet(b, k, 0.8 * u4)); }).map((el) => `${el.closest('.ob-n').dataset.id} ${el.className.split(' ')[0]}`);
  const rest = obPlain(mid), near = Math.min(...rest.map((s) => Math.hypot(s.x - mid[0], s.y - mid[1]) / u4)), circles = () => qa('#obRings circle'), round = () => circles().length === new Set(obLaid().units.map((un) => un.r.toFixed(2))).size && !q('#obRings path') && circles().every((el) => +el.getAttribute('r') > 0);
  /* Every project that is not in focus rides one of the orbits as they are drawn: its distance from their centre is the radius of one. */
  const riding = () => [...ORB.nodes.entries()].filter(([k, e]) => k.startsWith('p:') && !e.gone && ORB.lanes.has(k.slice(2)) && k !== `p:${ORB.hot}`).filter(([, e]) => ![...ORB.rings.values()].some((ring) => !ring.gone && Math.abs(Math.hypot(e.tx - ORB.frame.c[0], e.ty - ORB.frame.c[1]) - ring.t.r) < 0.8)).map(([k]) => k.slice(2));
  ok('at home with nothing in focus, the nearest project rides close to the empty centre', ORB.hot === null && near < 24, `${near.toFixed(1)} units from the centre`);
  ok('no project, name or action lies over the headline or the composer, or leaves the page', !astray().length, astray().join(', '));
  ok('the orbits are circles, and every project rides one', round() && !riding().length, riding().join(' '));
  const where = () => new Map([...ORB.nodes.entries()].filter(([k, e]) => k.startsWith('p:') && !e.gone).map(([k, e]) => [k, [e.tx, e.ty, e.ts]])), calmAt = where(), radii = () => circles().map((el) => +el.getAttribute('r')).sort((x, y) => x - y);
  const lead = openItems('home')[0].p, r0 = radii();
  Object.assign(ORB, { hot: lead, kb: null }); orbRender(); obStep(16, 0);
  const hotAt = where(), grew = hotAt.get(`p:${lead}`)[2] / calmAt.get(`p:${lead}`)[2], came = Math.hypot(calmAt.get(`p:${lead}`)[0] - mid[0], calmAt.get(`p:${lead}`)[1] - mid[1]) - Math.hypot(hotAt.get(`p:${lead}`)[0] - mid[0], hotAt.get(`p:${lead}`)[1] - mid[1]), f = ORB.frame;
  ok('in focus a project grows', grew > 1.35, `${grew.toFixed(2)} times its size`);
  ok('and the picture goes toward it, at most half of the way to the middle, far less than into a cluster', f.z >= 1 && f.pan >= 0 && f.z <= 1.2 && f.pan <= 0.5 && Math.abs(radii()[0] / r0[0] - f.z) < 0.01, `orbits ${f.z} times their size, ${Math.round(f.pan * 100)}% of the way to the middle`);
  ok('the project is never brought to the middle of the page, as a cluster is', Math.hypot(hotAt.get(`p:${lead}`)[0] - mid[0], hotAt.get(`p:${lead}`)[1] - mid[1]) > 8 * u4, `${(came / u4).toFixed(1)} units nearer the middle than at rest`);
  ok('the orbits are still circles, and every other project still rides one', round() && !riding().length, riding().join(' '));
  ok('in focus too, nothing lies over the headline or the composer, or leaves the page', !astray().length, astray().join(', '));
  A.orbCalm(); obStep(16, 0);
  const back = where();
  ok('letting go of the focus puts every project back where it was', [...calmAt.entries()].every(([k, v]) => back.has(k) && Math.hypot(back.get(k)[0] - v[0], back.get(k)[1] - v[1]) < 0.5) && ORB.frame.z === 1, [...calmAt.entries()].filter(([k, v]) => !back.has(k) || Math.hypot(back.get(k)[0] - v[0], back.get(k)[1] - v[1]) >= 0.5).map(([k]) => k).join(' '));
  ok('and the orbits their size and their centre', radii().every((r, n) => Math.abs(r - r0[n]) < 0.2) && Math.hypot(ORB.frame.c[0] - mid[0], ORB.frame.c[1] - mid[1]) < 0.5);
  /* Every project in turn: the page stays in order. */
  const turns = obBodies().map((p) => { Object.assign(ORB, { hot: p.id, kb: null }); orbRender(); obStep(16, 0); return [p.id, ORB.frame.z, ORB.frame.pan, astray(), riding(), round()]; });
  ok('with each project in focus in turn, the orbits are circles and every other project rides one', turns.every(([, , , , off, circ]) => circ && !off.length), turns.filter(([, , , , off]) => off.length).map(([id, , , , off]) => `${id}: ${off.join(' ')}`).join('; '));
  ok('and nothing lies over the headline or the composer, or leaves the page', turns.every(([, , , bad]) => !bad.length), turns.filter(([, , , bad]) => bad.length).map(([id, , , bad]) => `${id}: ${bad.join(' ')}`).join('; '));
  ok('for most projects the picture does take that step', turns.filter(([, z, pan]) => z > 1 || pan > 0).length * 2 >= turns.length, `${turns.filter(([, z, pan]) => z > 1 || pan > 0).length} of ${turns.length}`);
  out.push(`NOTE  the step toward each project: ${turns.map(([id, z, pan]) => `${id} ×${z} ${Math.round(pan * 100)}%`).join(', ')}`);
  /* A cluster keeps its shape while a project outside it is in focus: from each of its projects to the next is as
     far, and the same way, as at rest, times what the picture grew. */
  A.orbCalm(); obStep(16, 0);
  const at0 = where(), sets4 = obGroups().filter((g) => !obFolded(g)).map((g) => g.group.map((p) => p.id).filter((id) => at0.has(`p:${id}`))).filter((ids) => ids.length > 1);
  const bends = obBodies().filter((p) => !p.group).flatMap((p) => { Object.assign(ORB, { hot: p.id, kb: null }); orbRender(); obStep(16, 0); const at1 = where(), z = ORB.frame.z; return sets4.filter((ids) => !ids.includes(p.id)).map((ids) => [p.id, ids[0], Math.max(...ids.slice(1).map((id, n) => { const a0 = at0.get(`p:${ids[n]}`), b0 = at0.get(`p:${id}`), a1 = at1.get(`p:${ids[n]}`), b1 = at1.get(`p:${id}`); return Math.hypot((b1[0] - a1[0]) - z * (b0[0] - a0[0]), (b1[1] - a1[1]) - z * (b0[1] - a0[1])) / u4; }))]); });
  ok('a cluster keeps its shape while a project outside it is in focus', bends.every(([, , d]) => d < 4), bends.filter(([, , d]) => d >= 4).map(([p, c, d]) => `${p}: the cluster of ${c} off by ${d.toFixed(1)} units`).join('; '));
  if (bends.length) out.push(`NOTE  a cluster beside a project in focus is at most ${Math.max(...bends.map(([, , d]) => d)).toFixed(1)} units off its shape`);
  /* Three sizes: the project in focus, the others of its cluster, everything else. */
  if (sets4.length) {
    const [lead4, mate4] = sets4[0], far4 = (obBodies().find((p) => !p.group && !sets4[0].includes(p.id)) || {}).id;
    Object.assign(ORB, { hot: lead4, kb: null }); orbRender(); obStep(16, 0);
    const at1 = where(), by = (id) => at1.get(`p:${id}`)[2] / at0.get(`p:${id}`)[2];
    ok('in focus a project is the largest, the others of its cluster keep their size, the rest step back', by(lead4) > 1.35 && Math.abs(by(mate4) - 1) < 0.03 && (!far4 || by(far4) < 0.86), `${by(lead4).toFixed(2)}, ${by(mate4).toFixed(2)}, ${far4 ? by(far4).toFixed(2) : 'no other'}`);
  }
  /* Arriving at the orbits, nothing is in focus. */
  A.orbCalm(); obStep(16, 0);
  { const any = obBodies().find((p) => p.id !== 'system' && !p.group);
    Object.assign(ORB, { hot: any.id, kb: null }); orbRender(); obStep(16, 0);
    A.orbGo(null, 'project', any.id); obStep(16, 0); A.orbGo(null, 'home'); obStep(16, 0);
    ok('back from a project, nothing is in focus and the orbits are centred', ORB.level === 'home' && ORB.hot === null && ORB.frame.z === 1 && Math.hypot(ORB.frame.c[0] - mid[0], ORB.frame.c[1] - mid[1]) < 0.5, `${ORB.level} ${ORB.hot}`);
    const set = obGroups().find((g) => !obFolded(g) && g.group.length > 1);
    if (set) {
      Object.assign(ORB, { hot: set.group[0].id, kb: null }); orbRender(); obStep(16, 0);
      A.orbGroup(null, set.id); obStep(16, 0);
      const inside = ORB.hot;
      A.orbGroup(null, ''); obStep(16, 0);
      ok('into a cluster and back from it, nothing is in focus', inside === null && ORB.hot === null && !S.grp && ORB.frame.z === 1, `${inside} ${ORB.hot}`);
    } }
  /* A press on a project's circle opens it; a press on its name brings it into focus. */
  A.orbCalm(); obStep(16, 0);
  const one = obBodies().find((p) => p.id !== 'system' && !p.group), nameOf = (id) => q(`.ob-n[data-id="p:${id}"] .ob-l b`), discOf = (id) => q(`.ob-n[data-id="p:${id}"] .ob-b`);
  nameOf(one.id).click(); obStep(16, 0);
  ok('a press on a project\'s name brings it into focus', ORB.level === 'home' && ORB.hot === one.id, `${ORB.level} ${ORB.hot}`);
  A.orbCalm(); obStep(16, 0);
  discOf(one.id).click(); obStep(16, 0);
  ok('a press on its circle opens its page, in focus or not', ORB.level === 'project' && S.p === one.id, `${ORB.level} ${S.p}`);
  A.orbGo(null, 'home'); obStep(16, 0);
  ok('the hint of the page says the two presses', /name/.test(TOUR[0][1]) && /circle/.test(TOUR[0][1]));
  }
} catch (error) { out.push(`ERROR  ${error.message}  ${(error.stack || '').split('\n')[1] || ''}`); }
return out;
