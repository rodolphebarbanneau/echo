/* With a real hand, on the builder's page (demo=builder&v=home&embed=1): carrying a project, leaving it on another,
   clusters, focus, and the three layouts. */
export default async (page) => {
  const out = [], check = (name, ok, got) => out.push(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `  → ${JSON.stringify(got)}`}`);
  const settle = () => page.sleep(900);
  const top = await page.eval(`document.querySelector('#orbit').getBoundingClientRect().top`), u = await page.eval('ORB.U');
  /* The page as it is: every unit with its place, in units from the centre, and every project where it is drawn. */
  const state = () => page.eval(`(() => { const s = obLaid(), c = obHomeAt(), u = ORB.U; return { hot: ORB.hot, lay: obLay(), c: [c[0], c[1] + ${top}], z: s.frame.z, units: Object.fromEntries(s.units.map((un) => [un.id, { x: +un.place.x.toFixed(2), y: +un.place.y.toFixed(2), r: +un.r.toFixed(2), n: un.list.length, px: [un.x, un.y + ${top}], head: un.head ? [un.head[0], un.head[1] + ${top}] : null }])), at: Object.fromEntries(s.map((q) => [q.p.id, { x: q.x, y: q.y + ${top}, ux: +((q.x - s.frame.c[0]) / u / s.frame.z).toFixed(2), uy: +((q.y - s.frame.c[1]) / u / s.frame.z).toFixed(2), unit: q.unit }])), sets: setsOf().map((x) => x.id + ':' + x.ids.join('+')) }; })()`);
  /* True when no two units lie over each other and each is whole on the page, clear of the headline and the composer. */
  const tidy = () => page.eval(`(() => { const units = obUnits(), s = obLaid(), look = obLookOf(units, ORB.hot), feet = s.units.map((un) => ({ id: un.id, boxes: obFeet(units.find((x) => x.id === un.id), obForm(units.find((x) => x.id === un.id), { x: (un.x - s.frame.c[0]) / ORB.U / s.frame.z, y: (un.y - s.frame.c[1]) / ORB.U / s.frame.z }, ORB.hot), look, s.frame) })), bad = []; feet.forEach((a, i) => { if (!a.boxes.every(obFree)) bad.push(a.id + ' off'); feet.slice(i + 1).forEach((b) => { if (a.boxes.some((p) => b.boxes.some((q) => p[0] < q[2] && q[0] < p[2] && p[1] < q[3] && q[1] < p[3]))) bad.push(a.id + '×' + b.id); }); }); return bad; })()`);
  const to = (s, x, y) => [s.c[0] + x * u, s.c[1] + y * u];
  await settle();
  let s = await state();
  check('the page opens free, with nothing in focus and nothing over anything', s.lay === '' && s.hot === null && (await tidy()).length === 0, { s, bad: await tidy() });
  await page.shot(`0-rest`);

  /* 1. A project is carried to an empty part of the page and stays there. */
  const trip0 = s.at.trip, goal = to(s, 52, -30);
  await page.drag(trip0.x, trip0.y, goal[0], goal[1], 16); await settle();
  let n = await state();
  check('a project carried to an empty place stays where it was left', Math.hypot(n.units.trip.x - 52, n.units.trip.y + 30) < 1.6, n.units.trip);
  check('it rides an orbit of the grid', (await page.eval('OB_GRID')).some((r) => Math.abs(r - n.units.trip.r) < 0.01), n.units.trip);
  check('nothing else moved', Object.keys(s.units).filter((id) => id !== 'trip').every((id) => Math.abs(s.units[id].x - n.units[id].x) < 0.01 && Math.abs(s.units[id].y - n.units[id].y) < 0.01), Object.keys(s.units).filter((id) => id !== 'trip').map((id) => [id, s.units[id].x, s.units[id].y, n.units[id].x, n.units[id].y]));
  check('the place is kept for the next visit', await page.eval(`(() => { const p = JSON.parse(localStorage.getItem('echo-mockup-places'))[obPageKey()].trip; return !!p && p.t > 0; })()`), null);
  check('nothing is in focus after the carry, and the page is tidy', n.hot === null && (await tidy()).length === 0, await tidy());
  await page.shot(`1-carried`);

  /* 2. Left over the headline, it stands on the nearest place that has room. */
  s = n;
  await page.drag(s.at.trip.x, s.at.trip.y, s.c[0] + 10 * u, top + 12 * u, 16); await settle();
  n = await state();
  check('left over the headline, it stands on the nearest place with room', (await tidy()).length === 0 && n.units.trip.y < -10, { trip: n.units.trip, bad: await tidy() });

  /* 3. Left beside another, the one placed earlier steps aside, and comes back when there is room again. */
  s = n;
  const loose0 = s.units.loose, beside = to(s, loose0.x + 1.5, loose0.y + 2.5);
  await page.drag(s.at.trip.x, s.at.trip.y, beside[0], beside[1], 16); await settle();
  n = await state();
  const drawn = await page.eval(`(() => { const s = obLaid(), c = obHomeAt(), q = s.find((x) => x.p.id === 'loose'); return [+((q.x - c[0]) / ORB.U).toFixed(2), +((q.y - c[1]) / ORB.U).toFixed(2)]; })()`);
  check('left where another stands, it stays, and the other steps aside for as long as it must', Math.hypot(n.units.trip.x - loose0.x - 1.5, n.units.trip.y - loose0.y - 2.5) < 1.6 && Math.hypot(drawn[0] - loose0.x, drawn[1] - loose0.y) > 3 && (await tidy()).length === 0, { trip: n.units.trip, loose0, drawn, bad: await tidy() });
  check('what stepped aside keeps its own place', await page.eval(`(() => { const p = placesOf().loose; return Math.hypot(p.x - ${loose0.x}, p.y - ${loose0.y}) < 0.01; })()`), null);
  await page.shot(`3-aside`);
  s = n;
  const away = to(s, -40, 30);
  await page.drag(s.at.trip.x, s.at.trip.y, away[0], away[1], 16); await settle();
  n = await state();
  check('and comes back to it when there is room again', Math.hypot(n.at.loose.ux - loose0.x, n.at.loose.uy - loose0.y) < 0.1, { loose: n.at.loose, loose0 });

  /* 4. "No project" is of no cluster; a project left on a project of a cluster joins it; carried away, it leaves. */
  s = n;
  await page.drag(s.at.trip.x, s.at.trip.y, s.at.loose.x, s.at.loose.y, 16); await settle();
  n = await state();
  check('left on "No project", it makes no cluster', n.sets.length === s.sets.length && n.at.trip.unit === 'trip', n.sets);
  s = n;
  {
    const send = (type, x, y, buttons) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
    await page.move(s.at.trip.x, s.at.trip.y); await page.sleep(40);
    await send('mousePressed', s.at.trip.x, s.at.trip.y, 1);
    for (let k = 1; k <= 4; k += 1) { await send('mouseMoved', s.at.trip.x + 5 * k, s.at.trip.y + 5 * k, 1); await page.sleep(20); }
    await settle();
    const mail = await page.eval(`(() => { const e = ORB.nodes.get('p:mail'); return [e.tx, e.ty + ${top}]; })()`), from = [s.at.trip.x + 20, s.at.trip.y + 20];
    for (let k = 1; k <= 14; k += 1) { await send('mouseMoved', from[0] + ((mail[0] - from[0]) * k) / 14, from[1] + ((mail[1] + 2 * u - from[1]) * k) / 14, 1); await page.sleep(20); }
    await send('mouseReleased', mail[0], mail[1] + 2 * u, 0); await page.sleep(60); await settle();
  }
  n = await state();
  check('left on a project of a cluster, it joins the cluster, after that project', n.at.trip.unit === 'g-admin' && n.sets.includes('g-admin:books+mail+trip'), n.sets);
  check('the three ride one orbit, one under the other', Math.abs(Math.hypot(n.at.books.ux, n.at.books.uy) - Math.hypot(n.at.trip.ux, n.at.trip.uy)) < 0.05 && n.at.books.uy < n.at.mail.uy && n.at.mail.uy < n.at.trip.uy && (await tidy()).length === 0, { at: n.at, bad: await tidy() });
  await page.shot(`4-joined`);
  const arcs = await page.eval(`[...ORB.arcs.values()].filter((e) => !e.gone && e.t.o > 0).length`);
  check('and the piece of orbit between them is drawn', arcs >= 3, arcs);
  s = n;
  const out2 = to(s, 40, 26);
  await page.drag(s.at.trip.x, s.at.trip.y, out2[0], out2[1], 16); await settle();
  n = await state();
  check('carried away from it, it leaves the cluster and stays where it is left', n.at.trip.unit === 'trip' && n.sets.includes('g-admin:books+mail') && Math.hypot(n.units.trip.x - 40, n.units.trip.y - 26) < 1.6, { sets: n.sets, trip: n.units.trip });

  /* 5. A cluster is carried by its name, whole. */
  s = n;
  const head = s.units['g-apps'].head, from = s.units['g-apps'];
  await page.drag(head[0] - 3 * u, head[1], head[0] - 3 * u + 0, head[1] + 9 * u, 16); await settle();
  n = await state();
  check('a cluster taken by its name is carried whole', Math.abs(n.units['g-apps'].y - from.y - 9) < 1.6 && n.units['g-apps'].n === 3 && ['loftline', 'banter', 'lantern'].every((id) => Math.abs(n.at[id].uy - s.at[id].uy - 9) < 1.6) && (await tidy()).length === 0, { was: from, now: n.units['g-apps'], bad: await tidy() });
  await page.shot(`5-cluster`);

  /* 6. Focus: the picture goes toward the project, it grows, and nothing lies over anything. */
  s = n;
  await page.press(s.at.banter.x - 8 * u, s.at.banter.y); await settle();
  n = await state();
  check('a press on a project’s name brings it into focus, and the page stays tidy', n.hot === 'banter' && (await tidy()).length === 0, { hot: n.hot, bad: await tidy() });
  check('in focus, its cluster still rides one orbit', Math.abs(Math.hypot(n.at.loftline.ux, n.at.loftline.uy) - Math.hypot(n.at.lantern.ux, n.at.lantern.uy)) < 0.05, n.at);
  await page.shot(`6-focus`);
  await page.press(s.c[0] - 76 * u, s.c[1] + 34 * u); await settle();
  n = await state();
  check('a press on the empty page lets go', n.hot === null, n.hot);

  /* 7. The layouts: by need, in order, and free again with the places as they were left. */
  const free = n;
  await page.click('[data-a="orbLayout"]'); await page.sleep(250);
  const names = await page.eval(`[...document.querySelectorAll('#overlays .menu button')].map((b) => b.querySelector('span').textContent)`);
  check('the layout button opens the three layouts and Reset places', names.join('|') === 'Free|Needs you first|In order|Reset places', names);
  await page.click('#overlays .menu button:nth-of-type(2)'); await settle();
  n = await state();
  check('by need, everything rides the family of orbits, the most pressing nearest', n.lay === 'needs' && Object.entries(n.units).filter(([id]) => id !== 'g-idle').every(([, v]) => [15.5, 22, 29.5, 38, 48, 59.5, 73, 89].some((r) => Math.abs(r - v.r) < 0.05)) && n.units['g-admin'].r <= Math.min(n.units.loose.r, n.units.trip.r) && (await tidy()).length === 0, { units: n.units, bad: await tidy() });
  await page.shot(`7-needs`);
  s = n;
  const far = to(s, -50, 20);
  await page.drag(s.at.trip.x, s.at.trip.y, far[0], far[1], 16); await settle();
  n = await state();
  check('by need, a project that is carried goes back to its place', Math.hypot(n.units.trip.x - s.units.trip.x, n.units.trip.y - s.units.trip.y) < 0.1, { was: s.units.trip, now: n.units.trip });
  await page.eval(`(S.lay = 'order', render(), 1)`); await settle();
  n = await state();
  const ys = (ids) => ids.map((id) => n.units[id].y);
  check('in order, the page reads down the left and then down the right', n.units['g-apps'].x < 0 && ['g-admin', 'trip', 'loose'].every((id) => n.units[id].x > 0) && ys(['g-admin', 'trip', 'loose']).every((y, k, all) => !k || y > all[k - 1]) && (await tidy()).length === 0, { units: n.units, bad: await tidy() });
  await page.shot(`8-order`);
  s = n;
  await page.drag(s.at.loose.x, s.at.loose.y, s.at.books.x + 4 * u, s.at.books.y - 9 * u, 16); await settle();
  n = await state();
  check('in order, leaving a project before another sets its turn', n.units.loose.x > 0 && n.units.loose.y < n.units['g-admin'].y && n.units['g-admin'].y < n.units.trip.y, n.units);
  await page.eval(`(S.lay = '', render(), 1)`); await settle();
  n = await state();
  check('free again, everything is where it was left', Object.keys(free.units).every((id) => Math.hypot(free.units[id].x - n.units[id].x, free.units[id].y - n.units[id].y) < 0.1), { free: free.units, now: n.units });
  return out;
};
