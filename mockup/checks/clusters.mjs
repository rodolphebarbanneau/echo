/* With a real hand. On the builder's page (demo=builder&v=home&embed=1): the grid of orbits, only
   the ridden ones drawn, and a cluster that holds more than four. With scenario=many in the address: the cluster of
   ninety-six, its list, and the list of what is idle. */
export default async (page) => {
  const out = [], check = (name, ok, got) => out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `  → ${JSON.stringify(got)}`}`);
  const settle = () => page.sleep(900);
  const top = await page.eval(`document.querySelector('#orbit').getBoundingClientRect().top`), u = await page.eval('ORB.U'), grid = await page.eval('OB_GRID');
  const onGrid = (r) => grid.some((v) => Math.abs(v - r) < 0.02);
  const send = (type, x, y, buttons, modifiers = 0) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1, modifiers });
  /* Where a mark is drawn, on the screen. */
  const at = (id) => page.eval(`(() => { const e = ORB.nodes.get(${JSON.stringify(id)}); return e && !e.gone ? [e.tx, e.ty + ${top}] : null; })()`);
  /* The page: every unit with its orbit, the orbits that are drawn, the clusters, and whether anything lies over anything. */
  const state = () => page.eval(`(() => { const s = obLaid(), c = obHomeAt(), u = ORB.U, units = obUnits(), look = obLookOf(units, ORB.hot), bad = [];
    const feet = s.units.map((un) => ({ id: un.id, boxes: obFeet(units.find((x) => x.id === un.id), obForm(units.find((x) => x.id === un.id), { x: (un.x - s.frame.c[0]) / u / s.frame.z, y: (un.y - s.frame.c[1]) / u / s.frame.z }, ORB.hot), look, s.frame) }));
    feet.forEach((a, i) => { if (!a.boxes.every(obFree)) bad.push(a.id + ' off'); feet.slice(i + 1).forEach((b) => { if (a.boxes.some((p) => b.boxes.some((q) => p[0] < q[2] && q[0] < p[2] && p[1] < q[3] && q[1] < p[3]))) bad.push(a.id + '×' + b.id); }); });
    return { hot: ORB.hot, level: ORB.level, p: S.p, grp: S.grp || '', bad, c: [c[0], c[1] + ${top}], units: Object.fromEntries(s.units.map((un) => [un.id, { r: +un.r.toFixed(2), x: +un.place.x.toFixed(2), y: +un.place.y.toFixed(2), shown: un.list.map((p) => p.id), rest: un.rest.map((p) => p.id), all: un.all.length }])),
      rings: [...ORB.rings.entries()].filter(([, e]) => !e.gone).map(([, e]) => +(e.t.r / u / s.frame.z).toFixed(2)).sort((a, b) => a - b), lit: [...ORB.rings.entries()].filter(([, e]) => !e.gone && e.t.o > 0.5).map(([, e]) => +(e.t.r / u / s.frame.z).toFixed(2)),
      sets: Object.fromEntries(setsOf().map((x) => [x.id, x.ids.join('+')])), marks: [...ORB.nodes.entries()].filter(([k, e]) => k.startsWith('k:g-') && !e.gone).map(([k, e]) => k + ' ' + e.el.querySelector('.ob-b').textContent.trim() + ' ' + [...e.el.querySelectorAll('.ob-l b, .ob-l small')].map((x) => x.textContent.trim()).join(' / ')) }; })()`);
  const ridden = (s) => [...new Set(Object.values(s.units).map((v) => v.r))].sort((a, b) => a - b);
  /* A carry as a hand makes it: the mark is lifted, the page comes to rest, and then it is taken to where `aim` says. */
  const carry = async (id, aim, { alt = false, hold = null } = {}) => {
    const [x0, y0] = await at(id);
    await page.move(x0, y0); await page.sleep(40);
    await send('mousePressed', x0, y0, 1);
    for (let k = 1; k <= 4; k += 1) { await send('mouseMoved', x0 + 5 * k, y0 + 5 * k, 1, alt ? 1 : 0); await page.sleep(20); }
    await settle();
    const [x1, y1] = await aim();
    for (let k = 1; k <= 14; k += 1) { await send('mouseMoved', x0 + 20 + ((x1 - x0 - 20) * k) / 14, y0 + 20 + ((y1 - y0 - 20) * k) / 14, 1, alt ? 1 : 0); await page.sleep(20); if (hold && k % 3 === 0) await hold(); }
    await page.sleep(250);
    if (hold) await hold();
    await send('mouseReleased', x1, y1, 0); await page.sleep(60); await settle();
  };
  const place = (s, x, y) => async () => [s.c[0] + x * u, s.c[1] + y * u];
  const press = async (sel) => { const [x, y] = await page.at(sel); await page.press(x, y, 140); };
  await settle();
  let s = await state();

  if (!/scenario=many/.test(await page.eval('location.hash'))) {
    /* 1. The grid, and the orbits that are drawn. */
    check('at rest every unit rides an orbit of the grid', Object.values(s.units).every((v) => onGrid(v.r)) && s.bad.length === 0, s);
    check('and the orbits drawn are exactly the ones that are ridden', JSON.stringify(s.rings) === JSON.stringify(ridden(s)), { rings: s.rings, ridden: ridden(s) });
    const seen = [];
    const sample = async () => seen.push(await page.eval(`(() => { const e = ORB.nodes.get('p:trip'), c = obHomeAt(), h = ORB.carry; return { r: +(Math.hypot(e.tx - c[0], e.ty - c[1]) / ORB.U).toFixed(2), hand: h ? +Math.hypot(h.at.x, h.at.y).toFixed(2) : null, lit: [...ORB.rings.values()].filter((x) => !x.gone && x.t.o > 0.5).map((x) => +(x.t.r / ORB.U).toFixed(2)), rings: [...ORB.rings.values()].filter((x) => !x.gone).length, units: new Set(obLaid().units.map((un) => un.r.toFixed(2))).size }; })()`));
    const was = s.units.trip.r;
    await carry('p:trip', place(s, 50, -27), { hold: sample });
    let n = await state();
    check('while it is carried a project goes from orbit to orbit: it is on one at every moment', seen.length >= 4 && seen.every((v) => onGrid(v.r) && v.hand !== null && onGrid(v.hand)) && new Set(seen.map((v) => v.r)).size >= 3, seen);
    check('the orbit under the hand is drawn, the brightest, and no orbit is drawn that nothing rides', seen.every((v) => v.lit.length === 1 && Math.abs(v.lit[0] - v.r) < 0.02 && v.rings === v.units), seen);
    check('left there, it stays on the orbit nearest where it was left', onGrid(n.units.trip.r) && Math.hypot(n.units.trip.x - 50, n.units.trip.y + 27) < 3.2 && n.bad.length === 0, n.units.trip);
    check('its new orbit is drawn, and the one it left is not, unless something else rides it', n.rings.includes(n.units.trip.r) && JSON.stringify(n.rings) === JSON.stringify(ridden(n)) && (n.rings.includes(was) === Object.values(n.units).some((v) => v.r === was)), { was, rings: n.rings });
    await page.shot(`1-grid`);
    s = n;
    seen.length = 0;
    await carry('p:trip', place(s, 41, 24), { alt: true, hold: sample });
    n = await state();
    check('Alt does not take it off the grid', seen.every((v) => onGrid(v.r)) && onGrid(n.units.trip.r), { seen, trip: n.units.trip });
    await page.eval(`(placesOf().trip = { x: 30.9, y: 6.3, t: 5 }, render(), 1)`); await settle();
    n = await state();
    const kept = await page.eval('placesOf().trip');
    check('a place kept from before the grid is brought onto it', onGrid(n.units.trip.r) && onGrid(+Math.hypot(kept.x, kept.y).toFixed(2)) && n.bad.length === 0, { trip: n.units.trip, kept });

    /* 2. A cluster of four shows four; with a fifth, three and a mark that counts two. */
    s = n;
    await carry('p:trip', async () => { const p = await at('p:lantern'); return [p[0], p[1] + 2 * u]; });
    n = await state();
    check('a fourth project joins a cluster of three: all four have their place, and no mark counts any', n.sets['g-apps'] === 'loftline+banter+lantern+trip' && n.units['g-apps'].shown.length === 4 && n.units['g-apps'].rest.length === 0 && !n.marks.some((m) => m.startsWith('k:g-apps')) && n.bad.length === 0, n);
    await page.shot(`2-four`);
    await carry('p:books', async () => { const p = await at('p:trip'); return [p[0], p[1] + 2 * u]; });
    n = await state();
    check('with a fifth, the cluster shows three projects and one mark that counts the two others', n.sets['g-apps'] === 'loftline+banter+lantern+trip+books' && n.units['g-apps'].shown.join('+') === 'loftline+banter+lantern' && n.units['g-apps'].rest.join('+') === 'trip+books' && n.marks.some((m) => m.startsWith('k:g-apps +2 2 more / 2 wait')) && n.bad.length === 0, n);
    const look = await page.eval(`(() => { const e = ORB.nodes.get('k:g-apps'), c = obHomeAt(), un = obLaid().units.find((x) => x.id === 'g-apps'), head = document.querySelector('.ob-n[data-id="g:g-apps"] .ob-l').textContent, arcs = [...ORB.arcs.entries()].filter(([k, a]) => k.startsWith('arc:g-apps:') && !a.gone && a.t.o > 0).map(([k]) => k.split(':')[2]); return { r: +(Math.hypot(e.tx - c[0], e.ty - c[1]) / ORB.U).toFixed(2), orbit: +un.r.toFixed(2), under: e.ty > ORB.nodes.get('p:lantern').ty, head, arcs, label: e.el.querySelector('.ob-l').textContent }; })()`);
    check('the mark stands in the cluster’s last place, on its orbit, joined to it by the piece of orbit, and the name counts all five', Math.abs(look.r - look.orbit) < 0.02 && look.under && look.arcs.includes('rest') && /Apps\s*5/.test(look.head) && /2 more/.test(look.label) && /2 wait/.test(look.label), look);
    await page.shot(`3-five`);

    /* 3. The mark opens the list of every project of the cluster. */
    await press('.ob-n[data-id="k:g-apps"] .ob-b'); await page.sleep(450);
    let list = await page.eval(`(() => { const box = document.querySelector('.ob-pick'), r = box && box.getBoundingClientRect(); return { open: !!box, rows: [...document.querySelectorAll('#obPickList .pk-row')].map((b) => b.querySelector('.trunc').textContent), heads: [...document.querySelectorAll('#obPickList h6')].map((h) => h.textContent), focus: document.activeElement && document.activeElement.id, inside: !!r && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, count: box && box.querySelector('.pk-search small').textContent, level: ORB.level }; })()`);
    check('one press on the mark opens the list of all five, what waits first, with the field to find one in focus', list.open && list.rows.length === 5 && list.heads[0] === 'Actions' && list.focus === 'obPick' && list.inside && list.count === '5' && list.level === 'home', list);
    await page.shot(`4-list`);
    await page.type('acc'); await page.sleep(250);
    list = await page.eval(`[...document.querySelectorAll('#obPickList .pk-row')].map((b) => b.querySelector('.trunc').textContent)`);
    check('typing finds a project by name', list.join('|') === 'Accounting', list);
    await page.key('Enter', 'Enter', 13); await settle();
    n = await state();
    check('Enter opens it: a project the page did not show is one list away', n.level === 'project' && n.p === 'books' && !(await page.eval(`!!document.querySelector('.ob-pick')`)), n);
    await page.key('Escape', 'Escape', 27); await settle();
    await press('.ob-n[data-id="k:g-apps"] .ob-b'); await page.sleep(450);
    const second = await page.eval(`document.querySelectorAll('#obPickList .pk-row')[1].dataset.a.split(':').pop()`);
    await page.key('ArrowDown', 'ArrowDown', 40); await page.key('ArrowDown', 'ArrowDown', 40); await page.sleep(120);
    const chosen = await page.eval(`[...document.querySelectorAll('#obPickList .pk-row')].findIndex((b) => b.classList.contains('on'))`);
    await page.key('Enter', 'Enter', 13); await settle();
    n = await state();
    check('the arrows go down the rows, and Enter opens the one they chose', chosen === 1 && n.level === 'project' && n.p === second, { chosen, second, n: [n.level, n.p] });
    await page.key('Escape', 'Escape', 27); await settle();
    await press('.ob-n[data-id="k:g-apps"] .ob-b'); await page.sleep(450);
    await page.key('Escape', 'Escape', 27); await page.sleep(300);
    n = await state();
    check('Escape closes the list and leaves the page as it was', !(await page.eval(`!!document.querySelector('.ob-pick')`)) && n.level === 'home' && n.hot === null, n);

    /* 4. A project the cluster does not show takes a place when it is in focus, and gives it back. */
    const link = await page.eval(`(() => { const a = [...document.querySelectorAll('#obHead .ob-then a')].find((x) => /orbHot/.test(x.dataset.a) && itemOf(x.dataset.a.split(':')[1]).p === 'books'); const r = a.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    await page.press(link[0], link[1], 140); await settle();
    n = await state();
    check('in focus, a project that the mark counted takes a place of its own, and the mark counts the one that gave it', n.hot === 'books' && n.units['g-apps'].shown.includes('books') && n.units['g-apps'].shown.length === 3 && n.units['g-apps'].rest.length === 2 && !!(await at('p:books')) && n.bad.length === 0, n);
    await page.shot(`5-focus`);
    await page.press(n.c[0] - 70 * u, n.c[1] + 36 * u); await settle();
    n = await state();
    check('let go, it is counted by the mark again', n.hot === null && n.units['g-apps'].shown.join('+') === 'loftline+banter+lantern' && !(await at('p:books')), n);

    /* 5. Left on the mark, a project is one of the rest; a shown one carried away leaves the cluster. */
    await carry('p:mail', async () => at('k:g-apps'));
    n = await state();
    check('a project left on the mark joins the cluster as its last, and the mark counts it', n.sets['g-apps'] === 'loftline+banter+lantern+trip+books+mail' && n.marks.some((m) => m.startsWith('k:g-apps +3 3 more')) && n.bad.length === 0, n);
    s = n;
    await carry('p:loftline', place(s, 30, 30));
    n = await state();
    check('a project carried out of it leaves it, and the next one takes its place', n.sets['g-apps'] === 'banter+lantern+trip+books+mail' && n.units['g-apps'].shown.join('+') === 'banter+lantern+trip' && n.marks.some((m) => m.startsWith('k:g-apps +2 ')) && onGrid(n.units.loftline.r) && n.bad.length === 0, n);
    await page.shot(`6-left`);
    return out;
  }

  /* The cluster of ninety-six, and what is idle. */
  check('a cluster of ninety-six takes four places: three projects and a mark that counts ninety-three', s.units['g-clients'].shown.length === 3 && s.units['g-clients'].rest.length === 93 && s.marks.some((m) => m.startsWith('k:g-clients +93 93 more / 2 wait') && m.endsWith('9 working')) && s.bad.length === 0, { clients: s.units['g-clients'], marks: s.marks, bad: s.bad });
  check('every unit rides the grid, and only ridden orbits are drawn', Object.values(s.units).every((v) => onGrid(v.r)) && JSON.stringify(s.rings) === JSON.stringify(ridden(s)), { rings: s.rings, ridden: ridden(s) });
  await page.shot(`many-rest`);
  await press('.ob-n[data-id="k:g-clients"] .ob-b'); await page.sleep(500);
  let list = await page.eval(`(() => { const box = document.querySelector('.ob-pick'), r = box.getBoundingClientRect(), l = document.querySelector('#obPickList'); return { rows: document.querySelectorAll('#obPickList .pk-row').length, heads: [...document.querySelectorAll('#obPickList h6')].map((h) => h.textContent), inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, scrolls: l.scrollHeight > l.clientHeight + 20, first: document.querySelector('#obPickList .pk-row .trunc').textContent }; })()`);
  check('its mark lists all ninety-six, the two that ask first, in a list that scrolls inside the window', list.rows === 96 && list.heads.join('|') === 'Actions|Working|Others · 86' && list.inside && list.scrolls, list);
  await page.shot(`many-list`);
  const [lx, ly] = await page.at('#obPickList');
  await page.wheel(lx, ly, 900); await page.sleep(300);
  const scrolled = await page.eval(`document.querySelector('#obPickList').scrollTop`);
  check('the wheel scrolls the list', scrolled > 400, scrolled);
  await page.type('zeph'); await page.sleep(250);
  list = await page.eval(`[...document.querySelectorAll('#obPickList .pk-row')].map((b) => b.querySelector('.trunc').textContent)`);
  check('typing narrows ninety-six to the four that match', list.join('|') === 'zephyr-site|zephyr-shop|zephyr-app|zephyr-docs', list);
  const [rx, ry] = await page.at('#obPickList .pk-row:nth-of-type(3)');
  await page.press(rx, ry, 140); await settle();
  let n = await state();
  check('a press on a row opens that project', n.level === 'project' && n.p === 'client-71', [n.level, n.p]);
  await page.key('Escape', 'Escape', 27); await settle();
  await press('.ob-n[data-id="k:g-clients"] .ob-b'); await page.sleep(500);
  const [ox, oy] = await page.at('.ob-pick .pk-item');
  await page.press(ox, oy, 140); await settle();
  const inside = await page.eval(`({ grp: S.grp, shown: obBodies().length, pager: (document.querySelector('.ob-pgl em') || {}).textContent, rings: [...ORB.rings.values()].filter((e) => !e.gone).length, units: new Set(obLaid().units.map((un) => un.r.toFixed(2))).size })`);
  check('the last row of the list goes into the cluster, shown twelve at a time', inside.grp === 'g-clients' && inside.shown === 12 && inside.pager === '1 to 12 of 96' && inside.rings === inside.units, inside);
  await page.shot(`many-inside`);
  await page.key('Escape', 'Escape', 27); await settle();
  await press('.ob-n[data-id="k:g-idle"] .ob-b'); await page.sleep(500);
  list = await page.eval(`({ rows: document.querySelectorAll('#obPickList .pk-row').length, hold: document.querySelector('#obPick').placeholder, level: ORB.level, grp: S.grp || '' })`);
  check('the mark at the end of the idle ones lists them all the same way', list.rows === 42 && list.hold === 'Find a project in Idle' && list.level === 'home' && list.grp === '', list);
  await page.shot(`many-idle`);
  await page.key('Escape', 'Escape', 27); await page.sleep(300);
  /* Focus on a project the cluster does not show, from the headline's list. */
  await page.eval(`(A.orbHot(null, 'dns-zephyr'), 1)`); await settle();
  n = await state();
  check('an action of a project that the mark counts brings that project to a place of its own', n.hot === 'client-71' && n.units['g-clients'].shown.includes('client-71') && n.units['g-clients'].rest.length === 93 && n.bad.length === 0, { hot: n.hot, clients: n.units['g-clients'].shown, bad: n.bad });
  await page.shot(`many-focus`);
  return out;
};
