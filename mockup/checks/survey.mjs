/* Every page and overlay of the dashboard at the size the browser was opened with (address: with view=detail): one
   picture of each, and what runs past the right edge of the page. */
export default async (page) => {
  await page.sleep(1000);
  const ids = await page.eval(`(() => { const p = P.find((x) => x.id === 'banter') || P.find((x) => !x.settled && x.id !== 'system'); const t = (p.threads || [])[0]; const g = (p.goals || [])[0]; const i = ITEMS.find((x) => x.p === p.id && !x.done && !x.hidden); const w = Object.keys(WIDGETS).find((k) => !WIDGETS[k].builtin); return { p: p.id, t: t && t.id, g: g && g.id, i: i && i.id, w, boards: boardsOf('home').map(([id]) => id) }; })()`);
  const steps = [
    ['home', `go({ view: 'dash', v: 'home', tab: 'board', board: 'today' })`],
    ...ids.boards.filter((b) => b !== 'today').map((b) => [`home-${b}`, `go({ view: 'dash', v: 'home', tab: 'board', board: '${b}' })`]),
    ['project', `go({ view: 'dash', v: 'project', p: '${ids.p}', tab: 'board', board: 'today' })`],
    ['rules', `go({ view: 'dash', v: 'project', p: '${ids.p}', tab: 'rules' })`],
    ['item', `go({ view: 'dash', v: 'item', p: '${ids.p}', key: 'i:${ids.i}' })`],
    ['thread', `go({ view: 'dash', v: 'thread', p: '${ids.p}', t: '${ids.t}' })`],
    ['goal', `go({ view: 'dash', v: 'goal', p: '${ids.p}', g: '${ids.g}' })`],
    ['fleet', `go({ view: 'dash', v: 'fleet' })`],
    ['widget', `go({ view: 'dash', v: 'widget', w: '${ids.w}' })`],
    ['accounts', `go({ view: 'dash', v: 'fleet', sub: 'accounts' })`],
    ['connections', `go({ view: 'dash', v: 'fleet', sub: 'connections' })`],
    ['side', `(go({ view: 'dash', v: 'home', tab: 'board', board: 'today' }), A.toggleSide())`],
    ['new-widget', `(A.toggleSide(), A.newWidget())`],
    ['widgets', `(closeOverlays(), A.openWidgets())`],
    ['settings-general', `(A.setupGo(null, 'general'))`],
    ['settings-accounts', `(A.setupGo(null, 'accounts'))`],
    ['add-machine', `(closeOverlays(), go({ view: 'dash', v: 'fleet', sub: 'machines' }), A.addMachine())`],
    ['avatar', `(closeOverlays(), document.querySelector('.avatar.corner').click())`],
    ['thread-menu', `(closeOverlays(), go({ view: 'dash', v: 'thread', p: '${ids.p}', t: '${ids.t}' }), A.threadMenu(document.querySelector('[data-a="threadMenu"]')))`],
  ];
  const out = [];
  for (const [name, run] of steps) {
    try {
      await page.eval(`(${run}, 1)`); await page.sleep(500);
      /* What shows of an element ends where a box that clips or scrolls it ends: tabs that slide sideways are in
         their place. */
      const past = await page.eval(`(() => {
        const w = innerWidth, shown = (e) => { let right = e.getBoundingClientRect().right; for (let box = e.parentElement; box; box = box.parentElement) if (getComputedStyle(box).overflowX !== 'visible') right = Math.min(right, box.getBoundingClientRect().right); return right; };
        const over = [...document.querySelectorAll('#app *, #overlays *')].filter((e) => { if (!e.getClientRects().length || e.closest('#sidebar.off')) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.left < w && getComputedStyle(e).visibility !== 'hidden' && shown(e) > w + 1; });
        const names = over.filter((e) => !over.some((o) => o !== e && e.contains(o))).slice(0, 6).map((e) => (e.id ? '#' + e.id : typeof e.className === 'string' && e.className ? '.' + e.className.split(' ')[0] : e.tagName.toLowerCase()) + ' ends at ' + Math.round(e.getBoundingClientRect().right));
        return document.documentElement.scrollWidth > w ? ['the page scrolls sideways', ...names] : names;
      })()`);
      out.push(past.length ? `FAIL ${name}: ${past.join(', ')}` : `ok   ${name}`);
      await page.shot(name);
    } catch (e) { out.push(`FAIL ${name}: ${e.message.slice(0, 200)}`); }
  }
  return out;
};
