/* With a real hand. On a wide page (demo=builder&v=home&embed=1 at 1680 by 1000): which orbits
   are drawn, what the hand holds, the tabs inside a cluster. On a phone's page (the same address at 390 by 844):
   the turned picture, focus, a carry, a project's page, the dashboard's drawer. */
export default async (page) => {
  const out = [], check = (name, ok, got) => out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `  → ${JSON.stringify(got).slice(0, 900)}`}`);
  const settle = (ms = 900) => page.sleep(ms);
  const top = await page.eval(`document.querySelector('#orbit').getBoundingClientRect().top`), u = await page.eval('ORB.U'), wide = (await page.eval('innerWidth')) > 1000;
  const send = (type, x, y, buttons) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
  const at = (id) => page.eval(`(() => { const e = ORB.nodes.get(${JSON.stringify(id)}); return e && !e.gone ? [e.tx, e.ty + ${top}] : null; })()`);
  const drawn = (id) => page.eval(`(() => { const e = ORB.nodes.get(${JSON.stringify(id)}); if (!e || e.gone) return null; const r = e.el.querySelector('.ob-b').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  /* The orbits that show, each with how strongly; and whether anything lies over anything or off the page. */
  const rings = () => page.eval(`[...ORB.rings.values()].filter((e) => !e.gone && e.o > 0.05).map((e) => +e.o.toFixed(2))`);
  const state = () => page.eval(`(() => { const s = obLaid(), units = obUnits().filter((un) => !(ORB.lostIds || []).includes(un.id)), look = obLookOf(units, ORB.hot), bad = [];
    if (!s.solo) { const feet = s.units.map((un) => ({ id: un.id, boxes: obFeet(units.find((x) => x.id === un.id), obForm(units.find((x) => x.id === un.id), un.place, null), look, obCalm()) }));
      if (!ORB.hot) feet.forEach((a, i) => { if (!a.boxes.every(obFree)) bad.push(a.id + ' off'); feet.slice(i + 1).forEach((b) => { if (a.boxes.some((p) => b.boxes.some((q) => p[0] < q[2] && q[0] < p[2] && p[1] < q[3] && q[1] < p[3]))) bad.push(a.id + '×' + b.id); }); }); }
    return { hot: ORB.hot, level: ORB.level, grp: S.grp || '', face: document.documentElement.dataset.face || '', turn: !!ORB.turn, lod: ORB.lod, lost: (ORB.lost || []).length, solo: s.solo || null, bad, c: obHomeAt(),
      units: Object.fromEntries(s.units.map((un) => [un.id, { x: +un.place.x.toFixed(1), y: +un.place.y.toFixed(1), px: [Math.round(un.x), Math.round(un.y)], list: un.list.map((p) => p.id).join('+') }])), sets: Object.fromEntries(setsOf().filter((x) => !/sites|family|clients/.test(x.id)).map((x) => [x.id, x.ids.join('+')])),
      nodes: [...ORB.nodes.entries()].filter(([k, e]) => !e.gone && /^p:/.test(k)).map(([k]) => k.slice(2)) }; })()`);
  /* A carry as a hand makes it, with what is seen on the way. */
  const carry = async (id, aim, look) => {
    const [x0, y0] = await at(id), seen = [];
    await page.move(x0, y0); await page.sleep(60);
    await send('mousePressed', x0, y0, 1); await page.sleep(90);
    for (let k = 1; k <= 3; k += 1) { await send('mouseMoved', x0 + 4 * k, y0 + 4 * k, 1); await page.sleep(28); }
    const [x1, y1] = await aim();
    for (let k = 1; k <= 14; k += 1) { await send('mouseMoved', x0 + 12 + ((x1 - x0 - 12) * k) / 14, y0 + 12 + ((y1 - y0 - 12) * k) / 14, 1); await page.sleep(28); }
    await page.sleep(450);
    const d = await drawn(id);
    seen.push({ off: d ? Math.round(Math.hypot(d[0] - x1, d[1] - y1) / u * 10) / 10 : null, rings: await rings(), slot: await page.eval(`[...ORB.nodes.keys()].filter((k) => /^(slot|ghost)/.test(k)).join(',')`), bound: await page.eval('ORB.bound'), extra: look ? await look() : null });
    if (look !== false) await page.shot(`${id.replace(/[^a-z]/g, '')}-held`);
    await send('mouseReleased', x1, y1, 0); await page.sleep(80); await settle();
    return seen[0];
  };
  await settle(1300);
  let s = await state();

  if (wide) {
    /* 1. Which orbits are drawn. */
    check('at rest no orbit is drawn, and nothing lies over anything', (await rings()).length === 0 && s.bad.length === 0, { rings: await rings(), bad: s.bad });
    await page.shot(`1-rest`);
    const name = await page.eval(`(() => { const r = document.querySelector('.ob-n[data-id="p:trip"] .ob-l b').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    await page.move(name[0], name[1]); await settle(500);
    let seen = await rings();
    check('pointing at a project shows its orbit, faintly, and no other', seen.length === 1 && seen[0] > 0.15 && seen[0] < 0.35, seen);
    await page.press(name[0], name[1], 130); await settle();
    s = await state(); seen = await rings();
    check('in focus, its orbit alone is drawn, stronger', s.hot === 'trip' && seen.length === 1 && seen[0] > 0.36, { hot: s.hot, seen });
    await page.shot(`2-focus`);
    await page.press(s.c[0], s.c[1] + top, 130); await settle();
    await page.move(20, 400); await settle(400);
    check('let go, no orbit is drawn again', (await rings()).length === 0 && (await state()).hot === null, await rings());

    /* 2. What is in the hand stays under the hand. */
    s = await state();
    let held = await carry('p:trip', async () => [s.c[0] + 44 * u, s.c[1] + top + 4 * u]);
    await page.move(20, 400); await settle(400);
    let n = await state();
    check('a project carried over the free page is under the hand, on the one orbit that is drawn', held.off <= 2.4 && held.rings.length === 1 && held.rings[0] > 0.5, held);
    check('left there it stays, nothing lies over anything, and no orbit is drawn', Math.hypot(n.units.trip.x - 44, n.units.trip.y - 4) < 3 && n.bad.length === 0 && (await rings()).length === 0, { trip: n.units.trip, bad: n.bad });
    held = await carry('p:banter', async () => { const p = await at('p:lantern'); return [p[0], p[1] + 5 * u]; });
    n = await state();
    check('carried along its own cluster, a project stays in the hand while an empty ring keeps its place', held.off <= 2.4 && held.bound === 'g-apps' && held.slot === 'slot', held);
    check('left under the last one, it is the last of its cluster', n.sets['g-apps'] === 'loftline+lantern+banter' && n.bad.length === 0, n.sets);
    held = await carry('p:trip', async () => { const p = await at('p:books'); return [p[0] + 0.3 * u, p[1] + 0.3 * u]; });
    n = await state();
    check('carried onto a project of a cluster, it is in the hand over an empty ring, and the cluster does not go elsewhere', held.off <= 2.4 && held.bound === 'g-admin' && held.slot === 'slot' && Math.hypot(n.units['g-admin'].x - s.units['g-admin'].x, n.units['g-admin'].y - s.units['g-admin'].y) < 9, { held, was: s.units['g-admin'], now: n.units['g-admin'] });
    check('left there it joins the cluster, and nothing lies over anything', /trip/.test(n.sets['g-admin']) && n.bad.length === 0, { sets: n.sets, bad: n.bad });
    s = n;
    const head = await at('g:g-apps');
    held = await carry('g:g-apps', async () => [head[0] - 7 * u, head[1] - 3 * u]);
    n = await state();
    check('a cluster taken by its name keeps its name under the hand', held.off <= 3, held);
    check('left a little farther, it is there, whole, and nothing else went far', Math.hypot(n.units['g-apps'].x - s.units['g-apps'].x, n.units['g-apps'].y - s.units['g-apps'].y) > 2 && n.bad.length === 0 && Object.keys(s.units).filter((k) => k !== 'g-apps' && n.units[k]).every((k) => Math.hypot(n.units[k].x - s.units[k].x, n.units[k].y - s.units[k].y) <= 24.5), { was: s.units, now: n.units, bad: n.bad });

    /* 3. Inside a cluster, the boards are named as at home. */
    /* A thread's dot that turns past the name takes the press meant for the name, and its project comes into focus.
       The press is made when the name is what the pointer is nearest to, and made again when a dot took it. */
    const title = '.ob-n[data-id="g:g-apps"] .ob-l b';
    for (let tries = 0; tries < 4; tries += 1) {
      const [nx, ny] = await page.at(title);
      await page.move(nx, ny);
      for (let k = 0; k < 50 && (await page.eval('ORB.cur')) !== 'g:g-apps'; k += 1) await page.sleep(100);
      await page.click(title, 130); await settle(1100);
      if ((await page.eval('S.grp')) === 'g-apps') break;
      await page.eval('(ORB.hot = null, orbRender(), 1)'); await settle(700);
    }
    s = await state();
    let bar = await page.eval(`({ faces: [...document.querySelectorAll('#obHead .ob-faces button')].map((b) => b.textContent.trim() + (b.classList.contains('on') ? '*' : '')), path: document.querySelector('#obHead .ob-crumb').textContent.replace(/\\s+/g, ' ').trim() })`);
    check('inside a cluster the bar names the boards of home, with the overview on', s.grp === 'g-apps' && bar.faces[0] === 'Overview*' && bar.faces.length >= 2, { grp: s.grp, bar });
    await page.shot(`3-cluster`);
    await page.click('#obHead .ob-faces button:nth-child(2)'); await settle();
    s = await state();
    bar = await page.eval(`({ faces: [...document.querySelectorAll('#obHead .ob-faces button')].map((b) => b.textContent.trim() + (b.classList.contains('on') ? '*' : '')), board: !!document.querySelector('#main .board-page, #main .page-in') })`);
    check('a press on a board shows it, and the cluster is still where one is', s.face === 'board' && s.grp === 'g-apps' && /\*/.test(bar.faces[1] || ''), { s: [s.face, s.grp], bar });
    await page.click('#obHead .ob-faces button:nth-child(1)'); await settle();
    s = await state();
    check('a press on the overview comes back to the cluster', s.face === '' && s.grp === 'g-apps' && s.level === 'home', [s.face, s.grp, s.level]);
    return out;
  }

  /* On a phone's page. */
  check('a tall page is turned, everything has room, and nothing is left out', s.turn && s.bad.length === 0 && s.lost === 0, { turn: s.turn, bad: s.bad, lost: s.lost, lod: s.lod });
  check('what is on the left of a wide page is over the centre, and what is on its right under it', s.units['g-apps'].px[1] < s.c[1] && s.units['g-admin'].px[1] > s.c[1], { apps: s.units['g-apps'], admin: s.units['g-admin'], c: s.c });
  const fits = await page.eval(`(() => { const w = innerWidth; return [...document.querySelectorAll('#orbit .ob-l.always, #orbit .ob-brief > *, #obComp')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && getComputedStyle(el).opacity > 0.5 && (r.left < -1 || r.right > w + 1); }).map((el) => el.textContent.trim().slice(0, 24)); })()`);
  check('no word of the page runs past its edge', fits.length === 0, fits);
  await page.shot(`p1-rest`);
  const name = await page.eval(`(() => { const r = document.querySelector('.ob-n[data-id="p:banter"] .ob-l b').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  await page.press(name[0], name[1], 130); await settle();
  s = await state();
  check('a press on a project shows it by itself, large, with what it asks named', s.hot === 'banter' && s.solo === 'banter' && s.nodes.join() === 'banter' && (await page.eval(`[...document.querySelectorAll('.ob-act.big .ob-an')].map((b) => b.textContent).join('|')`)).includes('TestFlight upload'), { s: [s.hot, s.solo, s.nodes] });
  const inside = await page.eval(`(() => { const w = innerWidth; return [...document.querySelectorAll('#orbit .ob-n .ob-l.always, #orbit .ob-n .ob-b')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.left < -1 || r.right > w + 1); }).length; })()`);
  check('and all of it is on the page', inside === 0, inside);
  await page.shot(`p2-focus`);
  await page.press(40, s.c[1] + top, 130); await settle();
  s = await state();
  check('a press beside it brings the whole page back', s.hot === null && s.nodes.length >= 6, s.nodes);
  const was = s.units.trip;
  const held = await carry('p:trip', async () => [s.c[0] - 13 * u, s.c[1] + top + 7 * u]);
  let n = await state();
  check('a project is carried on a turned page as on any: it is under the hand, and stays where it is left', held.off <= 2.6 && Math.hypot(n.units.trip.px[0] - was.px[0], n.units.trip.px[1] - was.px[1]) > 2 * u && n.bad.length === 0, { held, was, now: n.units.trip, bad: n.bad });
  await page.press(...(await drawn('p:banter')), 130); await settle(1100);
  s = await state();
  const rows = await page.eval(`(() => { const w = innerWidth; const els = [...document.querySelectorAll('#obList .ob-n .ob-l, #orbit .ob-tabs, #orbit .ob-pbrief')]; return { n: els.length, out: els.filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.left < -1 || r.right > w + 1); }).length, tabs: [...document.querySelectorAll('#orbit .ob-tabs button')].map((b) => b.textContent.trim()).join(' ') }; })()`);
  check('a press on its circle opens the project: its lists are under it, as wide as the page', s.level === 'project' && rows.n > 3 && rows.out === 0 && /Actions/.test(rows.tabs), { level: s.level, rows });
  await page.shot(`p3-project`);
  /* The dashboard on the same page: its sidebar is a drawer. */
  await page.eval(`(A.orbToggle(), 1)`); await settle(700);
  let side = await page.eval(`(() => { const r = document.querySelector('#sidebar').getBoundingClientRect(), m = document.querySelector('#main').getBoundingClientRect(); return { view: document.documentElement.dataset.view, off: document.querySelector('#sidebar').classList.contains('off'), right: Math.round(r.right), main: [Math.round(m.left), Math.round(m.width)], over: document.documentElement.scrollWidth > innerWidth }; })()`);
  check('in the dashboard the sidebar is closed, and the page takes the whole width', side.view === 'detail' && side.off && side.right <= 0 && side.main[0] === 0 && side.main[1] === 390 && !side.over, side);
  await page.shot(`p4-dashboard`);
  await page.click('#header [data-a="sideToggle"]'); await settle(600);
  side = await page.eval(`(() => { const r = document.querySelector('#sidebar').getBoundingClientRect(); return { off: document.querySelector('#sidebar').classList.contains('off'), left: Math.round(r.left), width: Math.round(r.width) }; })()`);
  check('its button opens it over the page', !side.off && side.left === 0 && side.width > 280 && side.width < 390, side);
  await page.shot(`p5-drawer`);
  await page.press(382, 500, 130); await settle(600);
  side = await page.eval(`document.querySelector('#sidebar').classList.contains('off')`);
  check('and a press beside it closes it', side === true, side);
  return out;
};
