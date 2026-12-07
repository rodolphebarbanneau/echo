/* ── Orbit. The centre of the page is empty and every project rides an orbit round it. Where a project is, is the
      person's to say: it is carried anywhere on the page and stays where it is left, and its orbit is the one through
      that place. Echo has two layouts of its own, by need and in order, for who would rather not place things.
      Projects kept together are a cluster: they ride one orbit, and the piece of it between them is drawn whole.
      The project in focus grows and names its actions, and the whole picture goes toward it as one piece. Pressing
      a project's circle opens it: its goals are close layers of checks, what needs you stands round them, large.
      A thread, the stream of a conversation, is never shown here: that is the detail view.
      One rule holds everywhere for placing: a thing stands on the place it
      wants, and where that has no room, on the nearest that has. ── */
Object.assign(ICONS, {
  orbit: '<circle cx="12" cy="12" r="2.2"/><circle cx="12" cy="12" r="8.6"/><path d="M19 6.6h.01" stroke-width="3.6"/>',
  expand: '<path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/>',
});
Object.assign(S, { view: 'orbit', face: 'orbit', sheet: '' });
const ORB = { nodes: new Map(), dials: new Map(), rings: new Map(), lines: new Map(), lanes: new Map(), arcs: new Map(), dots: [], dotEls: [], hot: undefined, back: null, idle: false, page: {}, grab: null, drag: null, swallow: 0, cam: null, W: 0, H: 0, U: 10, px: -1e4, py: -1e4, block: true, kbMode: true, cur: null, kb: null, def: null, level: '', last: 0, snap: true, calm: !!LAUNCH.get('still') || calm, cap: null, since: false, pick: {}, note: null, shown: '', scroll: {}, sy: 0, syTo: 0, list: null, lt: 0, bar: null, keep: null, discs: new Map(), frame: null, carry: null };

const obRoot = document.createElement('div');
obRoot.id = 'orbit'; obRoot.className = 'hidden';
obRoot.innerHTML = '<svg id="obSvg" aria-hidden="true"><g id="obRings"></g><g id="obArcs"></g><g id="obLines"></g><g id="obDials"></g><g id="obDots"></g></svg><div id="obNodes"></div><div id="obList"></div><div id="obBar" aria-hidden="true"><i></i></div><div id="obHead"></div><div id="obStage"></div><div id="obScrim"></div><div id="obVoice"><div id="obAbove"></div><div id="obComp"></div></div><div id="obTop"></div>';
$('#stage').append(obRoot);
const SVGNS = 'http://www.w3.org/2000/svg';
const obEl = (tag, parent) => { const n = document.createElementNS(SVGNS, tag); $(parent).append(n); return n; };
const rad = (deg) => (deg * Math.PI) / 180;
const pol = (c, r, deg) => [c[0] + r * Math.cos(rad(deg)), c[1] + r * Math.sin(rad(deg))];
const clamp01 = (v) => Math.max(0, Math.min(1, v));

/* ── What each action is called, and how the briefing says it, per life ── */
const OB_NAMES = {
  builder: {
    vat: ['VAT return', 'the VAT return is ready and {due}'], perf: ['Per-frame fixes', 'one merge unblocks Loftline’s bake'], tf: ['TestFlight upload', 'Banter needs five answers before its first build'],
    export: ['Export compliance', 'Apple asks one declaration about encryption'], icon: ['App icon', 'three app icons are ready to choose from'], push: ['Push to main', 'two commits wait for your word'],
    limit: ['Stopped helpers', 'two helper threads stopped at the session limit'], flight: ['Flight to Funchal', 'three flights to Funchal are ready to choose from'], replies: ['Three replies', 'three replies are drafted'],
    ci2: ['CI runner', 'a full disk stopped the runner build-2'], nda: ['NDA', 'the NDA is read, with two changes proposed'], undoplan: ['Plan for #84', 'the plan for #84 is ready to start'], alllimit: ['Accounts at limit', 'every account is at its limit until 19:00'] },
  studio: {
    vat: ['VAT return', 'the VAT return is ready and {due}'], permit: ['Planning file', 'the Lefèvre planning file is ready to send'], agm: ['General meeting', 'the general meeting needs four decisions'],
    shortlist: ['Site manager', 'five applicants stand out for the site manager job'], insurance: ['Insurance', 'three insurance quotes are in'], tender: ['School canteen', 'a school canteen tender fits the practice'],
    bank: ['Bank feed', 'the bank feed stopped'], alllimit: ['Accounts at limit', 'every account is at its limit until 19:00'] },
  home: {
    water: ['Water bill', 'the water bill is checked and {due}'], forms: ['School forms', 'two answers to the school are drafted'], credit: ['Childcare credit', 'the childcare credit needs four answers'],
    builder: ['Kitchen builder', 'all three builders answered for the kitchen'], chalet: ['Chalet', 'a chalet is {due}'], dentist: ['Dentist, Léo', 'a dentist slot is held for Léo'], energy: ['Energy site', 'the energy site refused the sign-in'],
    alllimit: ['Accounts at limit', 'every account is at its limit until 19:00'] },
  music: {
    master: ['Master', 'the second master of “Harbour Lights” is in'], upload: ['Distributor upload', 'the upload needs five answers'], cover: ['Cover', 'three covers are ready to choose from'],
    lyon: ['Lyon, 14 March', 'Lyon offers a date'], works: ['Song declarations', 'four songs wait to be declared'], render: ['Stems render', 'the stems render stopped on a full disk'], newsletter: ['Newsletter', 'the December newsletter is drafted'],
    alllimit: ['Accounts at limit', 'every account is at its limit until 19:00'] },
};
const obTone = (k) => k.tone;
const obNamed = (i) => (OB_NAMES[S.demo] || {})[i.id] || [];
const obName = (i) => obNamed(i)[0] || (i.ask.length > 22 ? `${i.ask.slice(0, 21)}…` : i.ask);
const lowFirst = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const capFirst = (s) => s.replace(/^([“"]?)(\p{Ll})/u, (m, q, c) => q + c.toUpperCase());
const few = (n) => (COUNT[n] ? COUNT[n].toLowerCase() : `${n}`);
const obOwner = (id) => (!id ? null : id.startsWith('p:') || id.startsWith('k:') ? id.slice(2) : id.startsWith('i:') ? obBodyOf((itemOf(id.slice(2)) || {}).p) : id.startsWith('td:') ? obBodyOf(id.split(':')[1]) : null);

/* ── What was done before: idle projects, and some others, have achieved goals and the threads that met them. ── */
const obMet = (text, t) => ({ text, done: true, t });
const obSaid = (text, at) => ({ text, done: true, by: 'you', ev: { icon: 'user', text: 'You said so', at } });
const obPast = (id, name, achieved, criteria) => ({ id, name, achieved, loop: { on: false }, criteria });
const OB_BEFORE = {
  home: {
    kitchen: { goals: [obPast('plan', 'Kitchen plan drawn and measured', '2 Nov', [obSaid('Room measured', '28 Oct'), obMet('Plan drawn with the sink under the window', 'plan')])], threads: [['plan', 'plan', 'Draw the kitchen plan', 'Document', 'Plan.pdf', 'Done', '4w']] },
    papers: { goals: [obPast('tax', 'Income tax return filed', '28 May', [obMet('Every slip gathered', 'tax'), obMet('Return checked and sent', 'tax')])], threads: [['tax', 'tax', 'Income tax return 2025', 'Form', 'Return sent', 'Sent', '6 months']] },
    car: { goals: [obPast('mot', 'Roadworthiness test passed', '12 Nov', [obMet('Test booked', 'mot'), obSaid('The car passed the test', '12 Nov')]), obPast('insure', 'Car insurance renewed for less', '2 Nov', [obMet('Four quotes compared', 'insure'), obSaid('New policy signed', '2 Nov')])], threads: [['insure', 'insure', 'Compare car insurance at renewal', 'Document', '4 quotes', 'Signed', '3w']], tie: { mot: 'mot' } },
    garden: { goals: [obPast('winter', 'Garden ready for winter', '21 Oct', [obMet('Hedge cut', 'gardener'), obMet('Lawn mown a last time', 'gardener')])], threads: [['gardener', 'winter', 'Find a gardener for the hedge', 'Mail', 'Gardener booked', 'Done', '5w']] },
  },
  studio: {
    morel: { goals: [obPast('roof', 'Roof repaired and every snag closed', '20 Nov', [obMet('Roof repaired', 'snag'), obMet('Snag list closed with the client', 'snag')])], tie: { snag: 'roof' } },
    web: { goals: [obPast('site', 'New website online', '9 Nov', [obMet('Pages written', 'launch'), obSaid('Site checked on a phone', '9 Nov')])], threads: [['launch', 'site', 'Put the new site online', 'Site', 'atelier.fr', 'Online', '2w']] },
  },
  music: {
    lessons: { goals: [obPast('plan', 'A plan of ten lessons for a beginner', '17 Nov', [obMet('Ten lessons planned', 'plan')])], tie: { plan: 'plan' } },
    score: { goals: [obPast('deliver', 'Score of Les Marais delivered', '6 Nov', [obMet('Cues written and mixed', 'deliver'), obSaid('The director signed it off', '6 Nov')])], threads: [['deliver', 'deliver', 'Deliver the score and stems', 'Files', 'Stems.zip', 'Delivered', '3w']] },
  },
};
function obBefore() {
  P.forEach((p) => {
    if (p.obBefore) return;
    p.obBefore = true;
    const more = (OB_BEFORE[S.demo] || {})[p.id] || (p.quiet && !p.goals.length ? { goals: [obPast('ship', 'Last release shipped', p.ago ? `${p.ago} ago` : 'earlier', [obMet('Changes merged', 'ship'), obMet('Release published', 'ship')])], threads: p.threads.length ? [] : [['ship', 'ship', 'Publish the last release', 'Release', 'Release notes', 'Published', p.ago || '']] } : null);
    if (!more) return;
    p.goals.push(...(more.goals || []));
    (more.threads || []).forEach(([id, g, title, kind, file, landed, ago]) => p.threads.push(dTh(id, g, title, 'done', kind, file, { landed, ago })));
    Object.entries(more.tie || {}).forEach(([tid, gid]) => { const t = p.threads.find((x) => x.id === tid); if (t) t.g = gid; });
  });
}
/* The goals drawn as rings: the open ones, or, when none is open, those achieved. */
const obRinged = (p) => { const open = p.goals.filter((g) => !g.achieved); return open.length ? open : p.goals; };

/* ── What the scenes are made of ── */
const obActive = () => { const list = P.filter((p) => !p.quiet && !p.settled); if (!NO_PROJECT.quiet) list.push(NO_PROJECT); if (openItems('system').length) list.push(SYSTEM); return list; };
const obIdle = () => [...P.filter((p) => p.quiet && !p.settled), ...(NO_PROJECT.quiet && !NO_PROJECT.settled ? [NO_PROJECT] : [])];
const segOf = (c) => (c.done ? 'ok' : c.state === 'you' ? 'you' : c.state === 'working' ? 'run' : c.state === 'waiting' ? 'wait' : c.state === 'stopped' ? 'bad' : c.by === 'you' ? 'mine' : 'no');
const SEG_RANK = { ok: 0, run: 1, you: 2, bad: 3 };
const obOrder = (g) => g.criteria.map((c, n) => n).sort((a, b) => (SEG_RANK[segOf(g.criteria[a])] ?? 4) - (SEG_RANK[segOf(g.criteria[b])] ?? 4) || a - b);
const obRuns = (segs) => { const out = []; segs.forEach((s, n) => { const last = out[out.length - 1]; if (s === 'ok' && last && last[0] === 'ok') last[2] = n; else out.push([s, n, n]); }); return out; };
const midOf = (n, count) => -90 + (360 * (n + 0.5)) / count;
/* The check an action unblocks: the one that waits on you for its thread, else the first still open. */
function checkOfItem(i) {
  const p = proj(i.p), g = p && goalOf(p, i.g);
  if (!g) return null;
  let n = g.criteria.findIndex((c) => !c.done && c.t && c.t === i.t && c.state === 'you');
  if (n < 0) n = g.criteria.findIndex((c) => !c.done && c.t && c.t === i.t);
  if (n < 0 && !i.t) n = g.criteria.findIndex((c) => !c.done);
  return n < 0 ? null : [g, n];
}
const obItem = () => (S.v === 'item' && S.key && S.key.startsWith('i:') ? itemOf(S.key.slice(2)) : null);
function obLevel() {
  const i = obItem();
  if (i && !i.done && !i.hidden) return 'action';
  if (S.v === 'goal' && S.p && goalOf(proj(S.p), S.g)) return 'goal';
  if (S.v === 'project' && S.p && proj(S.p)) return 'project';
  return 'home';
}
const checkLine = (p, c) => {
  if (c.done) { if (c.ev) return `${c.ev.text}${c.ev.at ? ` · ${c.ev.at}` : ''}`; const t = threadsOn(p, c)[0]; return t ? proofOf(t[0], t[1]) : 'Met'; }
  if (c.state) return CSTATE[c.state][1];
  if (c.proof) return `Proof · ${c.proof}`;
  return c.by === 'you' ? 'Yours to say' : 'Not yet';
};

/* A project's own colour at the strength of a screen: its hue kept, at its purest. */
const VIVID = new Map();
function obVivid(hex) {
  if (VIVID.has(hex)) return VIVID.get(hex);
  const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4), gam = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  const [r, g, b] = [1, 3, 5].map((k) => lin(parseInt(hex.slice(k, k + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s, h = Math.atan2(B, A);
  const rgb = (C, Lx = L) => { const a = C * Math.cos(h), d = C * Math.sin(h), l3 = (Lx + 0.3963377774 * a + 0.2158037573 * d) ** 3, m3 = (Lx - 0.1055613458 * a - 0.0638541728 * d) ** 3, s3 = (Lx - 0.0894841775 * a - 1.291485548 * d) ** 3; return [4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3, -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3, -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3]; };
  /* What is grey stays grey. Else the purest colour of its hue, with as much colour as a screen shows at a
     lightness between 0.62 and 0.8: a hue's purest point, the cusp, held where it still reads on the dark ground. */
  const fits = (Lx, C) => rgb(C, Lx).every((v) => v > -0.0004 && v < 1.0004), most = (Lx) => { let lo = 0, hi = 0.42; for (let k = 0; k < 18; k += 1) { const mid = (lo + hi) / 2; if (fits(Lx, mid)) lo = mid; else hi = mid; } return lo; };
  let best = [0.7, 0];
  if (Math.hypot(A, B) > 0.04) for (let Lx = 0.62; Lx < 0.8005; Lx += 0.01) { const C = most(Lx); if (C > best[1] + 0.002) best = [Lx, C]; }
  const out = best[1] > 0 ? `#${rgb(best[1], best[0]).map((v) => Math.round(255 * clamp01(gam(clamp01(v)))).toString(16).padStart(2, '0')).join('')}` : hex;
  VIVID.set(hex, out);
  return out;
}
/* ── The orbits. The centre of the page is the centre of gravity, and it is empty. Every project rides an orbit
      round it, and an orbit is drawn only while something rides it. The orbits a project may ride are a grid: a
      family of eight, wider apart the farther out they are, on which Echo places things, and between them the
      finer ones, on which the hand may. Going into a project, then into an action, is the same picture seen from
      nearer. ── */
const ORBITS = [15.5, 22, 29.5, 38, 48, 59.5, 73, 89], ZOOM = 2.5;
/* The grid: the family with each of its gaps cut in three, two orbits inside the first and three beyond the last. */
const OB_GRID = (() => { const out = [11, 13.25]; ORBITS.forEach((r, k) => { const gap = (ORBITS[k + 1] || r) - r; out.push(r); if (gap) out.push(+(r + gap / 3).toFixed(2), +(r + (2 * gap) / 3).toFixed(2)); }); return [...out, 95, 101, 107]; })();
/* The orbit of the grid nearest a distance from the centre, among those of `least` and more. */
const obRide = (r, least = 0) => OB_GRID.reduce((best, v) => (v >= least - 0.01 && Math.abs(v - r) < Math.abs(best - r) ? v : best), OB_GRID[OB_GRID.length - 1]);
/* A place brought onto the grid: the same way from the centre, on the nearest orbit. */
const obSnap = (at, least = 0) => { const r = Math.hypot(at.x, at.y), to = obRide(r, least); return r < 0.01 ? { x: to, y: 0 } : { x: (at.x * to) / r, y: (at.y * to) / r }; };
/* The centre of the picture: the middle of the page; on a tall page, the middle of what the headline and the
   composer leave free. */
function obHomeAt() {
  const k = ORB.turn && ORB.kept ? ORB.kept : null;
  if (!k) return [ORB.W / 2, ORB.H / 2];
  const top = Math.max(5.5 * ORB.U, ...k.filter((b) => b[1] <= 0 && b[0] < ORB.W / 2 && b[2] > ORB.W / 2).map((b) => b[3])), foot = Math.min(ORB.H, ...k.filter((b) => b[3] >= ORB.H && b[0] < ORB.W / 2 && b[2] > ORB.W / 2).map((b) => b[1]));
  return [ORB.W / 2, (top + foot) / 2];
}
/* How the page is laid out. Free: every place is given by hand, on the grid, and kept. The two others are Echo's own: what
   needs the person nearest the centre, or one order, read down the left of the page and then down its right. */
const OB_LAYOUTS = [['', 'Free', 'Yours to place, on any orbit'], ['needs', 'Needs you first', 'Nearest the centre'], ['order', 'In order', 'One order, yours to set']];
const obLay = () => (OB_LAYOUTS.some(([id]) => id === S.lay) ? S.lay : '');
/* What is kept from one visit to the next: the places given by hand, the order, and the clusters. */
const obStored = (name) => { try { return JSON.parse(localStorage.getItem(name)) || {}; } catch (e) { return {}; } };
const obStore = (name, value) => { try { localStorage.setItem(name, JSON.stringify(value)); } catch (e) { /* kept for this visit only */ } };
const PLACES = obStored('echo-mockup-places'), ORDERS = obStored('echo-mockup-orders');
const obPageKey = (top) => `${S.demo}.${S.scenario || 'day'}${S.grp && !top ? `.${S.grp}` : ''}`;
const placesOf = (top) => PLACES[obPageKey(top)] || (PLACES[obPageKey(top)] = {});
const placesSave = () => { obStore('echo-mockup-places', PLACES); obStore('echo-mockup-orders', ORDERS); };

/* What the page keeps for itself: the headline and the composer, where they are drawn, with air round them, and a
   wider, shallower strip beside each. Until they are drawn, about where they will be. */
const obSkirts = (boxes) => { const u = ORB.U; return boxes.flatMap((b) => [b, b[1] <= 0 ? [b[0] - 14 * u, 0, b[2] + 14 * u, b[3] * 0.62] : [b[0] - 14 * u, ORB.H - (ORB.H - b[1]) * 0.62, b[2] + 14 * u, ORB.H]]); };
const obKept = () => { const u = ORB.U, W = ORB.W, H = ORB.H; return ORB.kept || obSkirts([[W / 2 - 40 * u, 0, W / 2 + 40 * u, 15 * u], [W / 2 - 34 * u, H - 15 * u, W / 2 + 34 * u, H]]); };
/* A box has room when it is whole on the page, under the bar, and touches nothing the page keeps for itself. */
const obFree = (b) => { const u = ORB.U; return b[0] >= 2 * u && b[2] <= ORB.W - 2 * u && b[1] >= 5.5 * u && b[3] <= ORB.H - 2 * u && !obKept().some((k) => b[0] < k[2] && k[0] < b[2] && b[1] < k[3] && k[1] < b[3]); };
/* True when what the page keeps has changed since it was last measured. */
function obMeasure() {
  const r = obRoot.getBoundingClientRect(), u = ORB.U, pad = 1.8 * u, side = 6 * u, boxes = [];
  const add = (els, top, foot, up = 0) => { const bs = els.filter(Boolean).map((el) => el.getBoundingClientRect()).filter((b) => b.width); if (bs.length) boxes.push([Math.min(...bs.map((b) => b.left)) - r.left - side, top ? 0 : Math.min(...bs.map((b) => b.top)) - r.top - pad - up, Math.max(...bs.map((b) => b.right)) - r.left + side, foot ? ORB.H : Math.max(...bs.map((b) => b.bottom)) - r.top + pad].map((v) => Math.round(v))); };
  add([...obRoot.querySelectorAll('#obHead .ob-brief > *')], true, false);
  /* The line that names what is in focus stands over the composer: its room is kept whether it shows or not. */
  const comp = $('#obComp'), over = [...obRoot.querySelectorAll('#obAbove > *')].map((el) => el.getBoundingClientRect()).filter((b) => b.width && b.height);
  add([comp, ...obRoot.querySelectorAll('#obAbove > *')], false, true, comp && over.length ? Math.max(0, 5.2 * u - (comp.getBoundingClientRect().top - Math.min(...over.map((b) => b.top)))) : 5.2 * u);
  const next = boxes.length ? obSkirts(boxes).map((b) => b.map((v) => Math.round(v))) : null, same = JSON.stringify(next) === JSON.stringify(ORB.kept || null);
  ORB.kept = next;
  return !same;
}
const zoomTo = (cam, x, y) => [cam.to[0] + (x - cam.from[0]) * cam.z, cam.to[1] + (y - cam.from[1]) * cam.z];
/* A window on a long list, moved a page at a time. */
function obWindow(list, key, size) {
  if (list.length <= size) return { items: list, above: 0, below: 0 };
  const at = Math.max(0, Math.min(ORB.page[key] || 0, list.length - size));
  ORB.page[key] = at;
  return { items: list.slice(at, at + size), above: at, below: list.length - at - size };
}
/* An action: a mark of its kind. Its title is `name` when it stays in sight, `label` when it shows on pointing. */
function obAction(i, x, y, size, o = {}) {
  const k = KIND[i.kind];
  return { id: `i:${i.id}`, x, y, size, cls: `ob-act t-${obTone(k)} ${o.big ? 'big' : ''} ${o.first ? 'first' : ''} ${o.off ? 'off' : ''} ${o.far ? 'far' : ''}`, html: `<span class="ob-ab">${ic(k.icon)}</span>`, act: `orbGo:item:${i.id}`, near: true, from: o.from, home: o.home, name: o.name || null, label: o.label || null, big: !!o.big };
}
/* Where a name goes: outward from its project, as the spokes of a wheel, so no name crosses another. */
function obNameAt(text, ax, ay, x, y, cx, cy) {
  const u = ORB.U, dx = ax - x, dy = ay - y, d = Math.hypot(dx, dy) || 1, html = `<b class="ob-an">${esc(text)}</b>`;
  /* A name written beside its mark runs toward the centre, which is empty: inside a cluster it may not reach the
     cluster's name there. */
  const far = ax + Math.sign(dx) * (4.6 + Math.min(16, text.length * 0.74)) * u, reaches = !!obGroupNow() && Math.min(ax, far) < cx + 7 * u && Math.max(ax, far) > cx - 7 * u && Math.abs(ay - cy) < 4 * u, flat = Math.abs(dy) / d < 0.25;
  if (Math.abs(dx) / d >= 0.5 && !reaches) return { side: dx < 0 ? 'l' : 'r', gap: 1.7 * u, cls: 'ob-tt', html };
  const room = Math.abs(cx - ax) - 8 * u;
  if (Math.abs(dx) / d >= 0.5 && room >= 7 * u) return { side: dx < 0 ? 'l' : 'r', gap: 1.7 * u, cls: 'ob-tt', html, max: room };
  return { side: flat || dy < 0 ? 't' : 'b', align: flat ? '' : dx < 0 ? 'end' : 'start', gap: 1.1 * u, cls: 'ob-tt', html };
}
/* A project's sign, as in T3 Code: a file (its logo), an icon, an emoji, or its letters. */
const OB_SIGN = { loftline: { file: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%2310b981'/%3E%3Cpath d='M16 47V17h32v14H33v16z' fill='none' stroke='%23fff' stroke-width='4.5' stroke-linejoin='round'/%3E%3Cpath d='M33 31v-6' stroke='%23fff' stroke-width='4.5' stroke-linecap='round'/%3E%3C/svg%3E" }, books: { icon: 'bank' }, mail: { icon: 'mail' }, trip: { emoji: '🏝️' }, quill: { emoji: '📝' }, oddhours: { emoji: '👾' } };
function pmSign(p) {
  const s = p.kind === 'scratch' ? { icon: 'message' } : OB_SIGN[p.id] || {};
  if (s.file) return `<b class="pm-file"><img src="${s.file}" alt=""></b>`;
  if (s.icon) return `<b class="pm-icon">${ic(s.icon)}</b>`;
  if (s.emoji) return `<b class="pm-emoji">${s.emoji}</b>`;
  return `<b>${esc(p.mono)}</b>`;
}
const OB_STATE = { ok: 'Done', run: 'Working', you: 'Waits on you', bad: 'Went wrong', wait: 'Waits on another', mine: 'Yours to do', no: 'Not started' };
const OB_HUES = ['#ff6b3d', '#ffb000', '#10d67a', '#00b3ff', '#3d7bff', '#a64dff', '#ff3da6', '#14d1c4'];
function obColor(p) {
  if (p.kind === 'scratch') return p.color;
  const hex = p.color || '#9ca3af', v = [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
  if (Math.max(...v) - Math.min(...v) > 24) return obVivid(hex);
  let h = 0; for (const ch of p.id || p.name || '') h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return obVivid(OB_HUES[h % OB_HUES.length]);
}
const pmHTML = (p) => `<span class="ob-pm ${p.kind === 'scratch' ? 'none' : ''}" style="--c:${obColor(p)}">${pmSign(p)}</span>`;
function projSub(p) {
  const l = openItems(p.id), w = obWorkOf(p).length, parts = [];
  if (l.length) parts.push(`<span class="t-amber">${l.length} ${l.length === 1 ? 'waits' : 'wait'}</span>`);
  const due = l.find((i) => i.due); if (due) parts.push(esc(due.due));
  if (w) parts.push(paused() ? `${w} paused` : `${w} working`);
  return parts.join('<i>·</i>') || (p.quiet ? `Idle ${esc(p.ago)}` : 'Nothing waits');
}

/* ── Clusters. Projects the person keeps together ride one orbit, one under the other, and the piece of that orbit
      between them is drawn whole: nothing is drawn round them. The cluster's name stands at the head of that piece,
      with how many it holds: press it to go nearer, take it to carry them all. A cluster takes four places at most:
      when it holds more, the last place is a mark that counts the rest, and a press on it lists every one. What is
      idle is one more cluster, of small marks strung along its orbit, with the same mark at its end. ── */
const OB_SLOTS = 4;
const OB_SETS = { builder: [['apps', 'Apps', ['loftline', 'banter', 'lantern']], ['admin', 'Admin', ['books', 'mail']], ['sites', 'Sites', ['many-2', 'many-20', 'many-38']], ['family', 'Family', ['many-11', 'many-29', 'many-47']], ['clients', 'Clients', Array.from({ length: 96 }, (v, n) => `client-${n}`)]] };
const SETS = obStored('echo-mockup-sets');
/* The clusters of this life: those kept from an earlier visit, else the ones it starts with. A cluster the mock-up
   gained since that visit is added to them once. */
const OB_SETS_LATER = ['clients'];
function setsOf() {
  const first = () => (OB_SETS[S.demo] || []).map(([id, name, ids]) => ({ id: `g-${id}`, name, ids: [...ids] })), kept = SETS[S.demo] || (SETS[S.demo] = first()), seen = SETS['later seen'] || (SETS['later seen'] = []);
  OB_SETS_LATER.forEach((id) => { const key = `${S.demo}.${id}`, set = first().find((x) => x.id === `g-${id}`); if (seen.includes(key)) return; seen.push(key); if (set && !kept.some((x) => x.id === set.id)) kept.push(set); });
  return kept;
}
const setsSave = () => obStore('echo-mockup-sets', SETS);
/* While a project is carried, the clusters are as they would be if it were left where it is. */
const obGroups = () => (ORB.hold ? ORB.hold.sets : setsOf()).map((g) => ({ id: g.id, name: g.name, fresh: !!g.fresh, group: g.ids.map((x) => proj(x)).filter((p) => p && !p.quiet && !p.settled && p.id !== 'loose'), goals: [], mono: '', color: '#a1a1a1' })).filter((g) => g.group.length > 1);
const obIdleSet = () => ({ id: 'g-idle', name: 'Idle', idle: true, group: obIdle(), goals: [], mono: '', color: '#a1a1a1' });
const obGroupNow = () => (!S.grp ? null : S.grp === 'g-idle' ? obIdleSet() : obGroups().find((g) => g.id === S.grp) || null);
const obItemsOf = (p) => (p.group ? openItems('home').filter((i) => p.group.some((q) => q.id === i.p)) : openItems(p.id));
const obWorkOf = (p) => (p.group ? p.group.flatMap((q) => obWorkOf(q)) : p.kind === 'scratch' ? p.open.filter((t) => t.st === 'working').map((t) => ({ p, t })) : working(p.id));
const obPressOf = (p) => { const l = obItemsOf(p); return l.length ? l[0].rank : obWorkOf(p).length ? 50 : 90; };
const obBodyOf = (id) => id;
/* The projects on the page: those of the cluster one is in, else every one that is not idle. */
function obBodies(top) {
  const inside = !top && obGroupNow();
  if (inside) return obWindow(inside.group, 'idle', 12).items;
  return obActive();
}
/* Which projects of a cluster have a place of their own on the page: all four, or the first three when it holds
   more, and `rest` is then what the last place counts. The project in focus and the one in the hand always have a
   place: they take the third one's for as long as that lasts. */
function obShown(all) {
  if (all.length <= OB_SLOTS) return { list: all, rest: [] };
  const must = [ORB.hot, ORB.drag], list = all.filter((p, j) => j < OB_SLOTS - 1 || must.includes(p.id));
  for (let j = list.length - 1; j >= 0 && list.length > OB_SLOTS - 1; j -= 1) if (!must.includes(list[j].id)) list.splice(j, 1);
  return { list, rest: all.filter((p) => !list.includes(p)) };
}
/* What is placed on the page: a project alone, a cluster, or what is idle, as one. `without` is a project that is
   in the hand and of no cluster for now. */
function obUnits(top, without) {
  const inside = !top && obGroupNow(), bodies = obBodies(top).filter((p) => p.id !== without), sets = inside ? [] : obGroups(), seen = new Set(), units = [];
  bodies.forEach((p) => {
    if (seen.has(p.id)) return;
    const g = sets.find((x) => x.group.includes(p)) || null, all = g ? g.group.filter((q) => bodies.includes(q)) : [p];
    all.forEach((q) => seen.add(q.id));
    units.push(all.length > 1 ? { id: g.id, g, all, ...obShown(all) } : { id: all[0].id, g: null, list: all });
  });
  if (!inside && obIdle().length) units.push({ id: 'g-idle', g: null, idle: true, list: [] });
  return units;
}
const obUnitName = (un) => (un.idle ? 'Idle' : un.g.name || 'New cluster');
const obUnitCount = (un) => (un.idle ? obIdle().length : (un.all || un.list).length);
/* A project as it shows among others: its mark, its goals as thin rings, and on the side of the centre what it
   asks, from the top: two actions and, when there are more, a mark that counts the rest. The one in focus is drawn
   larger, its actions say their names and the rest are piled under their own signs; the others step back. */
function obBody(sc, p, x, y, toward, o = {}) {
  const u = ORB.U, tall = !!ORB.turn, lod = o.big ? 0 : ORB.lod || 0, z = o.big ? OB_BIG : (o.small ? OB_BACK : 1) * (lod > 1 ? OB_LEAST : 1), every = obItemsOf(p), items = lod > 1 ? [] : every.length > 3 ? every.slice(0, 2) : every, rest = every.length - items.length, goals = obRinged(p).slice(0, 3);
  const mark = 4.6 * u * z, layer = (j) => mark / 2 + (1.1 + j * 0.85) * u * z, outer = goals.length ? layer(goals.length - 1) : mark / 2, n = items.length + (rest ? 1 : 0), top = o.side === 'l';
  /* What it asks stands on the side of the centre: beside it on a wide page, under or over it on a tall one. */
  const aim = (Math.atan2(toward[1] - y, toward[0] - x) * 180) / Math.PI, flat = tall ? (top ? 90 : -90) : top ? 0 : 180, base = flat + Math.max(-OB_TILT, Math.min(OB_TILT, ((aim - flat + 540) % 360) - 180)), down = tall ? (top ? -1 : 1) : top ? 1 : -1, R = outer + (o.big ? OB_REACH[0] : lod > 1 ? 1.5 * z : OB_REACH[1] * z) * u, spread = o.big ? (tall && ORB.small ? 58 : n < 3 ? 56 : 40) : 34, size = (o.big ? 4.6 : 3.4 * z) * u;
  const at = (j) => pol([x, y], R, base + (j - (n - 1) / 2) * spread * down), out = tall ? (top ? 't' : 'b') : o.side || 'r', inn = tall ? (top ? 'b' : 't') : top ? 'r' : 'l';
  sc.nodes.push({ id: `p:${p.id}`, x, y, size: mark, cls: `ob-proj lod${lod} ${o.big ? 'hot' : ''} ${o.small ? 'far' : ''} ${o.held ? 'held' : ''}`, html: pmHTML(p), near: true, home: o.home, from: o.from,
    hit: tall ? (top ? [-9 * u, -8 * u, 9 * u, 2.4 * u] : [-9 * u, -2.4 * u, 9 * u, 8 * u]) : top ? [-22 * u, -3 * u, 2.4 * u, 3 * u] : [-2.4 * u, -3 * u, 22 * u, 3 * u],
    act: p.id === 'system' ? (every[0] ? `orbGo:item:${every[0].id}` : '') : `orbGo:project:${p.id}`,
    label: { side: out, show: 'always', gap: outer - mark / 2 + OB_NAME[o.big ? 0 : 1] * (tall ? 0.5 : 1) * u, html: `<b>${esc(p.name)}</b>${lod ? '' : `<small>${projSub(p)}</small>`}` } });
  goals.forEach((g, j) => sc.dials.push({ id: `d:${p.id}.${g.id}`, x, y, r: layer(j), w: 0.34 * u * z, segs: obOrder(g).map((k) => segOf(g.criteria[k])), home: o.home, on: `p:${p.id}` }));
  /* Work in progress turns round its project: one dot a thread. */
  obWorkOf(p).slice(0, 5).forEach((w, j) => obThreadDot(sc, w.p, w.t, `p:${p.id}`, [x, y], { r: outer + 1.5 * u * z, phase: j * 2.1 + p.name.length, speed: 0.00042 + j * 0.00007, tone: paused() ? 'amber' : 'sky', home: o.home }));
  /* On a tall page the name of an action stands under or over its mark, on as many as two lines. */
  const wide = n > 1 ? Math.hypot(at(0)[0] - at(1)[0], at(0)[1] - at(1)[1]) - 0.8 * u : 16 * u, under = (text) => ({ side: inn, gap: 0.9 * u, cls: 'ob-tt wrap mid', max: wide, html: `<b class="ob-an">${esc(text)}</b>` });
  items.forEach((i, j) => { const [ax, ay] = at(j), title = tall ? under(obName(i)) : obNameAt(obName(i), ax, ay, x, y, o.cx, o.cy); sc.nodes.push(obAction(i, ax, ay, size, { from: `p:${p.id}`, home: o.home, big: o.big, first: o.big && !j, far: o.small, name: o.big ? title : null, label: o.big ? null : { ...title, show: 'near' } })); });
  if (rest) {
    /* The rest: piled under their own signs when the project is in focus, one mark with their number when it is not.
       Where there is room for no more than that, the mark counts everything it asks. */
    const [ax, ay] = at(n - 1), look = o.big ? 'pile' : 'count', more = every.slice(items.length), side = tall ? inn : top ? 'r' : 'l', part = size * (look === 'pile' ? 0.56 : 0.82), said = lod > 1 ? `${rest} ${rest === 1 ? 'waits' : 'wait'}` : `${rest} more`;
    const shown = look === 'pile' ? more.slice(0, 3) : [], run = Math.max(0, shown.length - 1) * 0.6 * part;
    sc.nodes.push({ id: `k:${p.id}`, x: ax, y: ay, size: part, cls: `ob-stack k-${look} ${lod > 1 ? 'all' : ''} ${o.small ? 'far' : ''}`, html: look === 'pile' ? `<span class="ob-rest k-pile ${top ? 'r' : 'l'}">${shown.map((i, k) => `<i class="t-${obTone(KIND[i.kind])}" style="--k:${k}">${ic(KIND[i.kind].icon)}</i>`).join('')}</span>` : `<span class="ob-more">${lod > 1 ? rest : `+${rest}`}</span>`,
      act: `orbGo:project:${p.id}`, near: true, from: `p:${p.id}`, home: o.home, name: look === 'pile' ? { side, gap: (tall ? 0.9 : run / u + 0.9) * u, cls: 'ob-tt', html: `<b class="ob-an ob-anr">${rest} more</b>` } : null, label: look === 'pile' ? null : { side: tall ? inn : ay >= y ? 'b' : 't', gap: 0.5 * u, cls: 'ob-tt', show: 'near', html: `<b class="ob-an ob-anr">${said}</b>` } });
  }
  return outer;
}

/* How far a project's actions stand from its rings, in focus and not; how far they lean toward the centre; and how
   much the others step back from the one in focus. */
const OB_REACH = [6.6, 4.6], OB_TILT = 14, OB_BACK = 0.8;
/* How much of itself a mark keeps beside the one in focus: one of its cluster, and everything else. The rest of it
   is the ground of the page, so it is darker on the dark theme and lighter on the light one. */
const OB_DIM = [0.8, 0.42], OB_SOLO = 0;
/* How far from its rings a project's name starts, in focus and not: clear of the threads that turn round them. */
const OB_NAME = [3.9, 3.1];
/* A thread as a dot that turns round its project. Pointed at, it says its name; a first press chooses it, the next
   opens it, or the action it waits on. */
function obThreadSay(p, t) {
  const it = itemFor(p, t);
  return it ? `<span class="t-amber">Waits on you</span>${it.due ? `<i>·</i>${esc(it.due)}` : ''}` : t.st === 'working' ? `${paused() ? 'Paused' : 'Working'}${t.elapsed ? `<i>·</i>${t.elapsed} min` : ''}` : t.st === 'waiting' ? esc(t.waits || 'Waiting') : t.st === 'failed' ? '<span class="t-red">Failed</span>' : `${t.st === 'done' ? 'Done' : 'Idle'}${t.ago ? `<i>·</i>${esc(t.ago)}` : ''}`;
}
function obThreadDot(sc, p, t, around, at, d) {
  const u = ORB.U, it = itemFor(p, t), [x, y] = pol(at, d.r, (d.phase * 180) / Math.PI);
  sc.dots.push({ around, key: t.id, r: d.r, size: d.size, phase: d.phase, speed: d.speed, tone: d.tone });
  sc.nodes.push({ id: `td:${p.id}:${t.id}`, x, y, size: 1.8 * u, cls: 'ob-tdn', html: '', near: true, kb: true, from: around, home: d.home, orbit: { around, r: d.r, phase: d.phase, speed: d.speed }, ref: { dot: t.id, node: `th:${t.id}` },
    act: it ? `orbGo:item:${it.id}` : `orbThread:${p.id}:${t.id}`, label: { side: x < at[0] ? 'l' : 'r', show: 'near', cls: 'ob-tip', gap: 0.9 * u, html: `<b>${esc(t.title)}</b><small>${obThreadSay(p, t)}</small>` } });
}
/* The thread a focus names: a row of the list (th:), or a dot (td:). */
function obThreadAt(id) {
  if (!id || !/^t[hd]:/.test(id)) return null;
  const [pid, tid] = id.startsWith('td:') ? id.slice(3).split(':') : [S.p, id.slice(3)], p = proj(pid), t = p && p.threads.find((x) => x.id === tid);
  return t ? { p, t } : null;
}
/* ── Where everything is. One rule holds for every layout, for focus and for the hand: a unit stands on the place
      it wants, and where that place has no room, it stands on the nearest one that has. Who wants what is all that
      differs: the place the hand gave, the place Echo's own order gives, or the hand itself. ── */
/* How large the project in focus is drawn, to the others. */
const OB_BIG = 1.6;
/* How much a project says of itself, by the room the page has. All of it: its name and, under it, what waits and what
   works. Less: its name alone. Least: a shorter name, and one mark that counts what it asks. For each: the width
   of a letter of the name, of the line under it (none when 0), and the most letters of a name that are shown. The
   project in focus always says all of it. */
const OB_SAY = [[1.07, 0.73, 40], [0.96, 0, 16], [0.86, 0, 14]], OB_LEAST = 0.8;
const obPlain = (html) => html.replace(/<[^>]+>/g, '').replace(/&\w+;/g, '·').length;
/* How wide a project's name and the line under it are, in units. */
function obNameWide(p, big) {
  const [a, b, most] = OB_SAY[big ? 0 : ORB.lod || 0];
  return Math.max(Math.min(most, obPlain(esc(p.name))) * (big ? 1.36 : a), b ? (obPlain(projSub(p)) + 2) * (big ? 0.8 : b) : 0) + 1;
}
/* The room a project takes along the piece of orbit it rides with others: above and under its centre on a wide
   page, its rings or the fan of what it asks, whichever is taller; on a tall page, where they stand side by side,
   its name counts too. */
function obHalf(p, big) {
  const lod = big ? 0 : ORB.lod || 0, z = big ? OB_BIG : 1, n = lod > 1 ? Math.min(1, obItemsOf(p).length) : Math.min(3, obItemsOf(p).length), rings = Math.min(3, obRinged(p).length), outer = (2.3 + (rings ? 1.1 + (rings - 1) * 0.85 : 0)) * z;
  const R = outer + (big ? OB_REACH[0] : OB_REACH[1]), spread = big ? (n < 3 ? 56 : 40) : 34, size = big ? 4.6 : 3.4;
  const fan = n ? R * Math.sin(rad(((n - 1) / 2) * spread + OB_TILT)) + size / 2 + 0.3 : 0;
  return Math.max(outer + 0.5, 2.7, fan, ORB.turn ? obNameWide(p, big) / 2 + 0.3 : 0, ORB.turn && big && n > 1 ? fan + 5 : 0);
}
/* What a project takes of the page, as three boxes round its centre: what it asks, on the side of the centre; its
   rings and what turns round them; its name, on the other side. `dir` is the side its name is on: left or right on
   a wide page, and on a tall one, over it (left turned up) or under it. In focus it is larger and what it asks is
   named. Found once for each look of a project, then moved to where it stands. */
function obShape(p, dir, z, big) {
  const kept = ORB.shapes || (ORB.shapes = new Map()), lod = big ? 0 : ORB.lod || 0, key = `${p.id}|${dir}|${z}|${big}|${lod}|${ORB.turn ? 1 : 0}`;
  if (kept.has(key)) return kept.get(key);
  const u = ORB.U, zz = big ? OB_BIG : z * (lod > 1 ? OB_LEAST : 1), rings = Math.min(3, obRinged(p).length), outer = (2.3 + (rings ? 1.1 + (rings - 1) * 0.85 : 0)) * zz, every = obItemsOf(p), n = lod > 1 ? Math.min(1, every.length) : Math.min(3, every.length);
  const half = obHalf(p, big) * (big ? 1 : zz), disc = outer + 2.1 * zz, type = big ? 1 : zz < 1 ? 0.84 : 1, text = obNameWide(p, big) * type, lines = lod ? 1 : 2, name = ((big ? 3.4 : 2.7 * type) * lines) / 2;
  let boxes;
  if (ORB.turn) {
    /* Over or under it, its name, centred; on the other side, what it asks, and under those their names when it is in focus. */
    const deep = n ? outer + (big ? OB_REACH[0] + 2.3 + 4.4 : lod > 1 ? 3.4 * zz : (OB_REACH[1] + 1.7) * zz) : outer + 0.4, near = outer + OB_NAME[big ? 0 : 1] * 0.5, far = near + name * 2 + 0.3;
    const span = (a, b) => [Math.min(a, b) * u, Math.max(a, b) * u], [a0, a1] = span(0, -dir * deep), [n0, n1] = span(dir * near, dir * far);
    boxes = [[-half * u, a0, half * u, a1], [-disc * u, -disc * u, disc * u, disc * u], [-(text / 2) * u, n0, (text / 2) * u, n1]];
  } else {
    const said = big && n ? Math.max(...every.slice(0, 3).map((i) => Math.min(16, obName(i).length * 0.84))) + 4.4 : 0, inner = n ? outer + (big ? OB_REACH[0] + 2.3 + said : lod > 1 ? 3.4 * zz : (OB_REACH[1] + 1.7) * zz) : outer + 2.1 * zz, far = (outer + OB_NAME[big ? 0 : 1] + text) * u;
    const side = (a, b) => [Math.min(dir * a, dir * b), Math.max(dir * a, dir * b)], [a0, a1] = side(-inner * u, 0), [n0, n1] = side(0, far);
    boxes = [[a0, -half * u, a1, half * u], [-disc * u, -disc * u, disc * u, disc * u], [n0, -name * u, n1, name * u]];
  }
  kept.set(key, boxes);
  return boxes;
}
/* The room kept at the head of a cluster for its name: over its first project on a wide page; before it, as wide as
   the name, on a tall one, where the name is written along the row. */
const obHeadRoom = (un) => (ORB.turn ? obUnitName(un).length * 0.9 + 7 : OB_HEAD);
/* Which of the three sizes each project is drawn at: the one in focus is the largest, the others of its cluster
   keep theirs, and everything else steps back. Inside a cluster every project is of the one cluster. */
function obLookOf(units, hot) {
  const own = hot ? units.find((un) => un.list.some((p) => p.id === hot)) : null, flat = !!obGroupNow();
  return (p, un) => ({ big: !!own && p.id === hot, z: own && un !== own && !flat ? OB_BACK : 1 });
}
/* Where the projects of a unit stand, in units from the centre, for the place the unit has: always on an orbit of
   the grid. A project alone stands where its place meets the nearest orbit. The projects of a cluster ride the
   orbit of the cluster's place, one under the other, as close as their sizes allow, with room over the first for
   the cluster's name and, when it holds more than it shows, a last place for the mark that counts the rest; the one
   in focus is larger, and the others make room for it along the orbit. An orbit too small for them all, at
   the height they are given, is not theirs: they ride the nearest that holds them there. What is idle is a string of small marks along its orbit. */
const OB_GAP = 1.4, OB_HEAD = 4.4, OB_BEAD = 3.3, OB_BEADS = 7, OB_REST = 2.5;
function obForm(un, at, hot) {
  const s = at.x < 0 ? 1 : 0, dir = s ? -1 : 1, r0 = Math.hypot(at.x, at.y);
  if (un.idle) {
    const all = obIdle().length, n = Math.min(OB_BEADS, all) + (all > OB_BEADS ? 1 : 0), r = obRide(r0, 14), a0 = Math.atan2(at.y, r0 ? at.x : 1), step = (OB_BEAD / r) * dir, on = (j) => [r * Math.cos(a0 + j * step), r * Math.sin(a0 + j * step)];
    return { s, r, at: { x: r * Math.cos(a0), y: r * Math.sin(a0) }, pts: Array.from({ length: n }, (v, j) => on(j - (n - 1) / 2)), head: on(-(n - 1) / 2 - 1.1) };
  }
  if (un.list.length < 2) { const to = obSnap(at); return { s, r: obRide(r0), at: to, pts: [[to.x, to.y]], head: null }; }
  const run = (hs) => hs.reduce((out, h, j) => { out.push(j ? out[j - 1] + hs[j - 1] + h + OB_GAP : 0); return out; }, []);
  const more = un.rest && un.rest.length ? [ORB.turn ? 7.5 : OB_REST] : [], lead = obHeadRoom(un), hs0 = [...un.list.map((p) => obHalf(p, false)), ...more], hs = [...un.list.map((p) => obHalf(p, p.id === hot)), ...more], last = hs.length - 1, k = un.list.findIndex((p) => p.id === hot);
  /* The one in focus keeps its place in the run: the others move away from it. */
  const off0 = run(hs0), off = run(hs), rel = off.map((v, j) => -off0[last] / 2 + (k < 0 ? off0[j] : off0[k] + v - off[k]));
  const a = rel[0] - hs[0] - lead, b = rel[last] + hs[last], r = obRide(r0, Math.max((b - a) / 1.8, (at.y + b) / 0.9, (-at.y - a) / 0.9)), reach = 0.9 * r, y = Math.max(-reach - a, Math.min(reach - b, at.y));
  const on = (yy) => [dir * Math.sqrt(Math.max(0, r * r - yy * yy)), yy], pts = rel.map((v) => on(y + v));
  return { s, r, at: { x: on(y)[0], y }, pts: pts.slice(0, un.list.length), more: more.length ? pts[last] : null, head: on(y + rel[0] - hs[0] - (ORB.turn ? 2.2 : lead / 2)) };
}
/* How the page is seen: where the centre of the orbits is, and how many times their size they are drawn. */
const obCalm = () => ({ c: obHomeAt(), z: 1, pan: 0 });
/* Where the page is taller than it is wide, the whole picture is turned a quarter to the right: what is on the left
   of a wide page is then at the top, and what is on its right at the foot. Places are kept as they are on a wide
   page, and turned when they are drawn. */
const obPx = (frame, pt) => { const k = ORB.U * frame.z; return ORB.turn ? [frame.c[0] - pt[1] * k, frame.c[1] + pt[0] * k] : [frame.c[0] + pt[0] * k, frame.c[1] + pt[1] * k]; };
/* And back: the place, in units from the centre, of a point of the page. */
const obAt = (px, frame = obCalm()) => { const k = ORB.U * frame.z, dx = (px[0] - frame.c[0]) / k, dy = (px[1] - frame.c[1]) / k; return ORB.turn ? { x: dy, y: -dx } : { x: dx, y: dy }; };
/* What a unit takes of the page, as boxes, for where its projects stand and how each is drawn. */
function obFeet(un, form, look, frame) {
  const u = ORB.U, dir = form.s ? -1 : 1, boxes = [];
  if (un.idle) { const pad = 1.8 * u; form.pts.forEach((pt) => { const [x, y] = obPx(frame, pt); boxes.push([x - pad, y - pad, x + pad, y + pad]); }); }
  else un.list.forEach((p, j) => { const [x, y] = obPx(frame, form.pts[j]), how = look(p, un); obShape(p, dir, how.z, how.big).forEach((b) => boxes.push([b[0] + x, b[1] + y, b[2] + x, b[3] + y])); });
  if (form.head) { const [x, y] = obPx(frame, form.head), wide = (obUnitName(un).length * 0.9 + 5) * u, tall = 1.5 * u; boxes.push(ORB.turn || dir > 0 ? [x - 0.8 * u, y - tall, x + wide, y + tall] : [x - wide, y - tall, x + 0.8 * u, y + tall]); }
  /* The mark that counts the rest, and what is said beside it. */
  if (form.more) { const [x, y] = obPx(frame, form.more), disc = 2.2 * u, wide = 16 * u; boxes.push(ORB.turn ? [x - 7.5 * u, y - (dir < 0 ? 6.4 * u : disc), x + 7.5 * u, y + (dir < 0 ? disc : 6.4 * u)] : dir > 0 ? [x - disc, y - disc, x + wide, y + disc] : [x - wide, y - disc, x + disc, y + disc]); }
  return boxes;
}
/* Everything stands where it wants to. Where that has no room, on the page or beside what stands already, it
   stands on the nearest place that has, on its orbit or a near one, for as long as it must: what it wants is not
   changed. `units` come in the
   order of who stands first. `held` is the one in the hand: it is where the hand has it, and nothing makes room for
   it until it is left. */
/* The places near a place, nearest first, each of them on an orbit of the grid: a unit apart along every orbit. A
   place on another orbit counts as farther than it is, by `OB_STAY` times the way between the two orbits: what steps
   aside slides along its own orbit before it leaves it. */
const OB_REACH_FOR = 46, OB_STAY = 1.5;
function obNearby(w) {
  const kept = ORB.nearby || (ORB.nearby = new Map()), key = `${w.x.toFixed(2)}|${w.y.toFixed(2)}`;
  if (kept.has(key)) return kept.get(key);
  const r0 = Math.hypot(w.x, w.y), a0 = Math.atan2(w.y, r0 < 0.01 ? 1 : w.x), out = [];
  OB_GRID.forEach((r) => {
    if (Math.abs(r - r0) > OB_REACH_FOR) return;
    const most = Math.min(Math.floor(Math.PI * r), OB_REACH_FOR);
    for (let j = -most; j <= most; j += 1) { const a = a0 + j / r, x = r * Math.cos(a), y = r * Math.sin(a), d = Math.hypot(x - w.x, y - w.y); if (d <= OB_REACH_FOR) out.push([x, y, d + OB_STAY * Math.abs(r - r0)]); }
  });
  out.sort((p, q) => p[2] - q[2]);
  if (kept.size > 400) kept.clear();
  kept.set(key, out);
  return out;
}
function obSettle(units, want, frame, hot, held) {
  const pad = 0.7 * ORB.U, taken = [], out = new Map(), look = obLookOf(units, hot);
  const meets = (b) => taken.some((k) => b[0] < k[2] + pad && k[0] < b[2] + pad && b[1] < k[3] + pad && k[1] < b[3] + pad);
  units.forEach((un) => {
    const w = want(un);
    let found = null;
    if (un.id !== held) for (const [x, y] of obNearby(w)) {
      const form = obForm(un, { x, y }, hot), feet = obFeet(un, form, look, frame);
      if (feet.every(obFree) && !feet.some(meets)) { found = { form, feet, free: true }; break; }
    }
    if (!found) { const form = obForm(un, w, hot); found = { form, feet: obFeet(un, form, look, frame), free: false }; }
    if (un.id !== held) taken.push(...found.feet);
    out.set(un.id, found);
  });
  return out;
}
/* Echo's own placing, on the family of orbits: each unit in turn takes the best place that has room. By need, the
   more a unit presses the nearer its first orbit, and its place is the one nearest the middle of the page's height,
   on the side that carries less. In order, it is the next place down the left of an orbit, then down its right,
   then the same on a farther one. `given` are places that are taken already. */
function obArrange(units, mode, given) {
  const pad = 0.9 * ORB.U, frame = obCalm(), look = obLookOf(units, null), taken = [], out = new Map(), load = [0, 0];
  const meets = (b) => taken.some((k) => b[0] < k[2] + pad && k[0] < b[2] + pad && b[1] < k[3] + pad && k[1] < b[3] + pad);
  const feetAt = (un, at) => obFeet(un, obForm(un, at, null), look, frame), fits = (un, at) => { const feet = feetAt(un, at); return feet.every(obFree) && !feet.some(meets) ? feet : null; };
  const take = (un, at, feet) => { out.set(un.id, at); taken.push(...feet); load[at.x < 0 ? 1 : 0] += Math.max(...feet.map((b) => b[3])) - Math.min(...feet.map((b) => b[1])); };
  const on = (r, s, y) => ({ x: (s ? -1 : 1) * Math.sqrt(r * r - y * y), y });
  units.forEach((un) => { const at = given.get(un.id); if (at) take(un, at, feetAt(un, at)); });
  const rest = units.filter((un) => !out.has(un.id) && !un.idle);
  if (mode === 'order') {
    /* Two columns, the left one first: each about as tall as the other, centred on the middle of the page's height,
       on the nearest orbit that is tall enough for them. More than the page has room for in two columns goes to
       two more, on a farther orbit. */
    const tall = new Map(rest.map((un) => { const feet = feetAt(un, on(ORBITS[2], 1, 0)); return [un, (Math.max(...feet.map((b) => b[3])) - Math.min(...feet.map((b) => b[1]))) / ORB.U + OB_GAP]; }));
    const total = rest.reduce((t, un) => t + tall.get(un), 0), heightOf = (col) => col.reduce((t, un) => t + tall.get(un), 0), across = (ORB.turn ? ORB.W : ORB.H) / ORB.U / 100, page = 58 * across, room = 42 * across;
    const split = (full) => { const cols = [[]]; let used = 0; rest.forEach((un) => { const h = tall.get(un), col = cols[cols.length - 1]; if (col.length && full(cols.length, used, h)) { cols.push([un]); used = h; } else { col.push(un); used += h; } }); return cols; };
    const pair = split((n, used, h) => n === 1 && used + h / 2 > total / 2), most = Math.max(...pair.map(heightOf)), wide = [2, 3, 4].find((k) => 1.5 * ORBITS[k] - 2 >= most);
    const even = most <= page && wide !== undefined, cols = even ? pair : split((n, used, h) => used + h > room);
    cols.forEach((col, n) => {
      const r = ORBITS[even ? wide : [2, 5, 7][Math.min(2, Math.floor(n / 2))]], s = n % 2 ? 0 : 1, top = Math.floor(0.86 * r), height = heightOf(col);
      let y = Math.max(-top, -height / 2 + tall.get(col[0]) / 2 - 1);
      col.forEach((un) => { for (; y <= top && !out.has(un.id); y += 0.5) { const feet = fits(un, on(r, s, y)); if (feet) take(un, on(r, s, y), feet); } });
    });
  } else {
    const press = (un) => Math.min(...(un.all || un.list).map(obPressOf)), ranked = [...rest].sort((a, b) => press(a) - press(b)), n = ranked.length;
    ranked.forEach((un, j) => {
      const from = j < Math.max(1, Math.round(n * 0.3)) ? 1 : j < Math.max(2, Math.round(n * 0.65)) ? 2 : 3, pref = load[1] < load[0] ? 1 : 0;
      for (let k = from; k < ORBITS.length && !out.has(un.id); k += 1) {
        const r = ORBITS[k], top = Math.floor(0.86 * r);
        let best = null;
        for (const s of [pref, 1 - pref]) for (let d = 0; d <= top && !(best && best.cost <= d); d += 1) for (const y of d ? [-d, d] : [0]) {
          const at = on(r, s, y), cost = d + (s === pref ? 0 : 5), feet = best && best.cost <= cost ? null : fits(un, at);
          if (feet) best = { at, feet, cost };
        }
        if (best) take(un, best.at, best.feet);
      }
    });
  }
  /* What found no room anywhere waits far out, and what is idle keeps to the foot of the page, on the right. */
  rest.forEach((un, j) => { if (!out.has(un.id)) out.set(un.id, on(ORBITS[5], j % 2, 0)); });
  units.forEach((un) => { if (!out.has(un.id)) out.set(un.id, { x: 54, y: 27 }); });
  return out;
}
/* The order of the page, where it is laid out in order: the one that was set by hand, and after it what is new,
   as it came. */
function obOrderOf(units) {
  const kept = ORDERS[obPageKey()] || [], at = (un) => { const k = kept.indexOf(un.id); return k < 0 ? kept.length : k; };
  return units.map((un, n) => [un, at(un), n]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(([un]) => un);
}
/* Something worked out as on a full page, wide and at rest, whatever the page is. */
function obOnFullPage(run) {
  if (!ORB.turn && (ORB.k || 1) === 1) return run();
  const was = { W: ORB.W, H: ORB.H, U: ORB.U, turn: ORB.turn, kept: ORB.kept, lod: ORB.lod, k: ORB.k };
  Object.assign(ORB, { W: 1720, H: 1000, U: 10, turn: false, kept: null, lod: 0, k: 1, shapes: null });
  try { return run(); } finally { Object.assign(ORB, was, { shapes: null }); }
}
/* What each unit wants. Free: the place it was given by hand; a unit that has none yet is given one by need, among
   those that have, and keeps it. Else, Echo's own placing. */
function obWants(units, top) {
  const lay = obLay(), key = [lay, obPageKey(top), ORB.W, ORB.H, ORB.lod || 0, JSON.stringify(ORB.kept || 0), units.map((un) => `${un.id}:${un.list.map((p) => `${p.id}.${obPressOf(p)}.${obItemsOf(p).length}`).join('+')}${un.rest && un.rest.length ? `+${un.rest.length}.${Math.min(...un.rest.map(obPressOf))}` : ''}`).join(','), lay === 'order' ? (ORDERS[obPageKey(top)] || []).join(',') : ''].join('|');
  if (lay) {
    const kept = ORB.wants || (ORB.wants = new Map());
    if (!kept.has(key)) { if (kept.size > 12) kept.clear(); kept.set(key, obArrange(lay === 'order' ? obOrderOf(units) : units, lay, new Map())); }
    return kept.get(key);
  }
  const places = placesOf(top), k = ORB.k || 1, near = (p) => (k === 1 ? p : { x: p.x * k, y: p.y * k, t: p.t });
  /* A place kept from before there was a grid is brought onto it. */
  if (k === 1) units.forEach((un) => { const p = places[un.id], to = p && !un.idle ? obSnap(p) : null; if (to && Math.hypot(to.x - p.x, to.y - p.y) > 0.02) Object.assign(p, { x: +to.x.toFixed(2), y: +to.y.toFixed(2) }); });
  const given = new Map(units.filter((un) => places[un.id]).map((un) => [un.id, near(places[un.id])]));
  /* What has no place yet is given one as it would be on a full, wide page: the same on every screen, then turned
     and drawn nearer as this one needs. */
  if (given.size < units.length) { obOnFullPage(() => obArrange(units, 'needs', new Map(units.filter((un) => places[un.id]).map((un) => [un.id, places[un.id]])))).forEach((at, id) => { if (!places[id]) places[id] = { x: +at.x.toFixed(2), y: +at.y.toFixed(2), t: 0 }; }); placesSave(); }
  return new Map(units.map((un) => [un.id, near(places[un.id])]));
}
/* Focus. The whole picture goes toward the project in focus, as one piece: the orbits grow a little and their
   centre moves, and every place keeps its place among the others, so a cluster keeps its shape and the orbits stay
   circles. A project that is far from the middle of the page comes `near` of the way to it, and none comes nearer
   than `least` units; the picture goes as far toward that, and grows as much, as leaves everything that had room
   with room. A unit of the way is worth as much as `worth` of growth. */
const OB_ZOOM = { z: [1.18, 1.12, 1.06, 1], near: 0.5, least: 16, part: [1, 0.8, 0.6, 0.4, 0.2, 0], worth: 36 };
function obNear(units, rest, hot) {
  const u = ORB.U, calm = obCalm(), c = calm.c, own = units.find((un) => un.list.some((p) => p.id === hot));
  if (!own) return calm;
  const mine = rest.get(own.id), P = obPx(calm, mine.form.pts[own.list.findIndex((p) => p.id === hot)]), d0 = Math.hypot(P[0] - c[0], P[1] - c[1]);
  if (d0 <= 0.5 * u) return calm;
  const look = obLookOf(units, hot), others = units.filter((un) => un !== own).map((un) => [un, rest.get(un.id)]), big = obForm(own, mine.form.at, hot);
  const k = Math.max(OB_ZOOM.near, Math.min(1, (OB_ZOOM.least * u) / d0)), aim = [(c[0] - P[0]) * (1 - k), (c[1] - P[1]) * (1 - k)], tries = [];
  for (const z of OB_ZOOM.z) for (const fx of OB_ZOOM.part) for (const fy of OB_ZOOM.part) {
    const s = [aim[0] * fx, aim[1] * fy], d1 = Math.hypot(P[0] + s[0] - c[0], P[1] + s[1] - c[1]);
    tries.push({ z, s, pan: (d0 - d1) / d0, score: (d0 - d1) / u + OB_ZOOM.worth * (z - 1) });
  }
  tries.sort((a, b) => b.score - a.score || b.z - a.z);
  /* First with room for the project in focus as large as it will be; else as far as the others allow, and it finds
     its own room after. */
  for (const strict of [true, false]) for (const t of tries) {
    const frame = { c: [P[0] + t.s[0] + t.z * (c[0] - P[0]), P[1] + t.s[1] + t.z * (c[1] - P[1])], z: t.z, pan: +t.pan.toFixed(3) };
    if (others.every(([un, was]) => !was.free || obFeet(un, was.form, look, frame).every(obFree)) && (!strict || obFeet(own, big, look, frame).every(obFree))) return frame;
  }
  return calm;
}
/* The page as it is laid out now: at rest, and then as focus shows it. `top` is the page of every project, asked
   from inside a cluster. Each spot is a project where it stands; `units` are what was placed. */
function obLaid(top) {
  const hand = !top && ORB.carry ? ORB.carry : null, all = obUnits(top, top ? null : ORB.without), places = obLay() ? {} : placesOf(top);
  const age = (un) => ((hand && hand.id === un.id) || (ORB.first && ORB.first === un.id) ? -2 : un.idle ? 2 : places[un.id] && places[un.id].t ? -places[un.id].t / 1e14 : 1), rank = (list) => list.map((un, n) => [un, age(un), n]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(([un]) => un);
  const settle = (list) => { ORB.shapes = null; const wants = obWants(list, top); return obSettle(rank(list), (un) => (hand && hand.id === un.id ? hand.at : wants.get(un.id)), obCalm(), null, hand && !hand.left ? hand.id : null); };
  let units = all, rest;
  if (top || hand || ORB.without || ORB.drag) {
    /* With something in the hand the page says as much as it did, and what had no room is still not drawn. */
    units = top ? all : all.filter((un) => !(ORB.lostIds || []).includes(un.id) || (hand && hand.id === un.id));
    rest = settle(units);
  } else {
    /* Each project says as much as the page has room for: all of it, else its name alone, else a short name. What
       has no room even so is not drawn: a line under the headline counts it and lists it. */
    for (const lod of [0, 1, 2]) { ORB.lod = lod; rest = settle(all); if ([...rest.values()].every((v) => v.free)) break; }
    const lost = all.filter((un) => !rest.get(un.id).free);
    Object.assign(ORB, { lost: lost.flatMap((un) => (un.idle ? obIdle() : un.all || un.list)), lostIds: lost.map((un) => un.id) });
    if (lost.length) { units = all.filter((un) => !lost.includes(un)); rest = settle(units); }
  }
  const ranked = rank(units);
  /* On a small page, or one so full that its projects say less than all, there is no room to make round the
     project in focus: it is shown by itself. */
  const hot = top || ORB.drag ? null : ORB.hot, own = hot ? units.find((un) => un.list.some((p) => p.id === hot)) : null;
  let solo = !!own && (!!ORB.small || (ORB.lod || 0) > 0), frame = own && !solo ? obNear(units, rest, hot) : obCalm();
  let laid = own && !solo ? obSettle([own, ...ranked.filter((un) => un !== own)], (un) => rest.get(un.id).form.at, frame, hot, null) : rest;
  /* And so it is wherever making room for it would leave something without room. */
  if (own && !solo && units.some((un) => rest.get(un.id).free && !laid.get(un.id).free)) { solo = true; frame = obCalm(); laid = rest; }
  const spots = [];
  spots.units = units.map((un) => {
    const { form } = laid.get(un.id), pts = form.pts.map((pt) => obPx(frame, pt)), [x, y] = obPx(frame, [form.at.x, form.at.y]);
    un.list.forEach((p, j) => spots.push({ p, s: form.s, x: pts[j][0], y: pts[j][1], unit: un.id, g: un.g, at: j }));
    const calm = rest.get(un.id);
    return { id: un.id, s: form.s, x, y, r: form.r, g: un.g, idle: !!un.idle, list: un.list, all: un.all || un.list, rest: un.rest || [], pts, head: form.head ? obPx(frame, form.head) : null, more: form.more ? obPx(frame, form.more) : null, place: calm.form.at, free: calm.free, vpts: calm.form.pts, vmore: calm.form.more || null };
  });
  if (solo) { const q = spots.find((s) => s.p.id === hot), r = obRide(Math.max(13.25, Math.min(17.75, laid.get(own.id).form.r))), at = obPx(frame, [(q.s ? -1 : 1) * r, 0]); Object.assign(q, { x: at[0], y: at[1] }); spots.solo = hot; }
  spots.frame = frame;
  spots.lost = top ? [] : ORB.lost || [];
  return spots;
}
/* The orbits themselves. At rest none is drawn. An orbit shows for what is in the hand, the brightest; for the
   project in focus; and, faintly, for what the pointer is on (that one is lit as the page is drawn, from `units` and
   `pids`). A nearer view shows the orbit of the project that is open. `lit` says which: the unit in the hand, the
   unit in focus, the project that is open. `cam` is a nearer view of it all. */
const OB_RING = { hand: 0.6, focus: 0.42, open: 0.2, point: 0.28 };
function obOrbits(sc, spots, cam, lit = {}, id = 'o') {
  const u = ORB.U, frame = spots.frame, [x, y] = cam ? zoomTo(cam, frame.c[0], frame.c[1]) : frame.c, z = (cam ? cam.z : 1) * frame.z, rings = new Map();
  spots.units.filter((un) => un.r > 1).forEach((un) => {
    const key = un.r.toFixed(2), ring = rings.get(key) || { r: un.r, o: 0, units: [], pids: [] };
    ring.units.push(un.id); ring.pids.push(...un.list.map((p) => p.id));
    ring.o = Math.max(ring.o, un.id === lit.hand ? OB_RING.hand : 0, un.id === lit.focus ? OB_RING.focus : 0, lit.open && un.all.some((p) => p.id === lit.open) ? OB_RING.open : 0);
    rings.set(key, ring);
  });
  rings.forEach((ring, key) => sc.rings.push({ id: `${id}:${key}`, x, y, r: ring.r * u * z, o: ring.o, units: ring.units, pids: ring.pids, dash: true, home: true }));
}
/* Home: the orbits, every project on its own, and each cluster along its piece of orbit. Inside a cluster it is the
   same page, with the way back at the centre. */
function obHome(sc) {
  const u = ORB.U, group = obGroupNow(), ids = obBodies().map((p) => p.id);
  /* Nothing is in focus until something is chosen. */
  if (ORB.hot === undefined || (ORB.hot && !ids.includes(ORB.hot))) ORB.hot = null;
  const spots = obLaid(), frame = spots.frame, mid = frame.c, hot = spots.find((q) => q.p.id === ORB.hot) || null, hand = ORB.carry, c = obHomeAt();
  ORB.frame = frame;
  const solo = !!spots.solo, lit = { hand: hand && !hand.left ? ORB.bound || hand.id : null, focus: hot && !solo ? hot.unit : null };
  if (group) {
    const top = obLaid(true).units.find((un) => un.id === group.id), pg = obWindow(group.group, 'idle', 12);
    sc.cam = { from: top ? [top.x, top.y] : c, to: c, z: 2.6 };
    obOrbits(sc, spots, null, lit, 'q');
    /* The centre leads back out of the cluster: a round button with the arrow of the way back. What the cluster is
       called and what waits in it are said over the headline. Under the centre, a long cluster's pages. */
    if (pg && (pg.above || pg.below)) sc.nodes.push({ id: 'pager', x: mid[0], y: mid[1] + 2.9 * u, size: 0, cls: 'ob-void', html: '', near: false, home: true, label: { side: 'b', show: 'always', gap: 1.4 * u, html: `<span class="ob-pgl"><button data-a="orbPage:idle:-12" aria-label="Earlier" ${pg.above ? '' : 'disabled'}>${ic('up')}</button><em>${pg.above + 1} to ${pg.above + pg.items.length} of ${group.group.length}</em><button data-a="orbPage:idle:12" aria-label="Later" ${pg.below ? '' : 'disabled'}>${ic('down')}</button></span>` } });
    sc.nodes.push({ id: `g:${group.id}`, x: mid[0], y: mid[1], size: 4.8 * u, cls: 'ob-gc ob-out', html: `<span data-tip="Back to Echo  Esc" aria-label="Back to Echo">${ic('arrowLeft')}</span>`, act: 'orbGroup:', near: true, kb: false, home: true });
  } else {
    const left = ORB.fromGroup && spots.units.find((un) => un.id === ORB.fromGroup);
    if (left) sc.fold = { from: c, to: [left.x, left.y], z: 1 / 2.6 };
    ORB.fromGroup = null;
    obOrbits(sc, spots, null, lit);
  }
  ORB.lanes.clear();
  const drawn = new Map(), held = new Set(), inHand = (id) => !!hand && !hand.left && hand.id === id, unitOf = hot ? hot.unit : null, slot = (key, at, size) => sc.nodes.push({ id: key, x: at[0], y: at[1], size, cls: 'ob-slot', html: '', near: false, kb: false, home: true });
  spots.forEach((q) => {
    const { p, s, x, y, unit } = q, on = q === hot, small = !!hot && !on && !group && unit !== unitOf, mine = inHand(p.id) && !hand.set;
    /* Beside the one that is shown by itself, nothing else is drawn. */
    if (solo && !on) return;
    ORB.lanes.set(p.id, [x, y]);
    /* The project in the hand is under the hand; where it would stand among others, an empty ring keeps its place. */
    const [bx, by] = mine ? obPx(frame, [hand.at.x, hand.at.y]) : [x, y], side = (mine ? hand.at.x < 0 : s) ? 'l' : 'r';
    if (mine && ORB.bound) slot('slot', [x, y], 4.6 * u);
    const before = sc.nodes.length, outer = obBody(sc, p, bx, by, mid, { big: on, small, side, held: mine, cx: mid[0], cy: mid[1], home: true, from: group ? `g:${group.id}` : undefined });
    /* How much of itself it keeps beside the one in focus. */
    const dim = !hot || on ? 1 : solo ? OB_SOLO : small ? OB_DIM[1] : OB_DIM[0];
    for (let k = before; k < sc.nodes.length; k += 1) Object.assign(sc.nodes[k], { pid: p.id, dim }, group ? {} : { unit });
    drawn.set(p.id, { x, y, on, outer: mine && ORB.bound ? 2.3 * u : outer });
    if (mine || inHand(unit)) held.add(`p:${p.id}`);
  });
  /* Where what is in the hand would go, when that is not where the hand is: an empty ring for each of its marks. */
  if (hand && !hand.left && !ORB.bound && hand.land && obFar(hand.land, hand.at) > 0.8) {
    const un = spots.units.find((x) => x.id === hand.id), form = un ? obForm(un, hand.land, null) : null;
    if (form) form.pts.forEach((pt, j) => slot(`ghost:${j}`, obPx(frame, pt), (un.idle ? 2.7 : 4.6) * u));
  }
  ORB.discs = drawn;
  if (!group && !solo) spots.units.forEach((un) => {
    if (!un.head) return;
    const dim = hot && solo ? OB_SOLO : hot && unitOf !== un.id ? OB_DIM[1] : 1, naming = ORB.naming === un.id, deg = (pt) => { const a = (Math.atan2(pt[1] - mid[1], pt[0] - mid[0]) * 180) / Math.PI; return un.s ? (a + 360) % 360 : a; }, r = un.r * u * frame.z, turn = un.s ? -1 : 1, name = obUnitName(un), wide = (name.length * 0.9 + 5) * u, left = ORB.turn ? !!un.idle && un.pts.length > 0 && un.pts[0][0] > un.head[0] : !!un.s, away = ORB.turn ? (un.s ? 't' : 'b') : un.s ? 'l' : 'r';
    if (un.idle) obQuiet(sc, un, dim);
    /* The name, at the head of the piece of orbit: press it to go nearer, take it to carry them all. */
    sc.nodes.push({ id: `g:${un.id}`, x: un.head[0], y: un.head[1], size: 0.9 * u, cls: `ob-tag ${un.idle ? 'idle' : ''} ${ORB.bound === un.id ? 'on' : ''}`, html: '<i class="ob-knot"></i>', act: naming ? '' : `orbGroup:${un.id}`, near: true, home: true, unit: un.id, dim, hit: left ? [-wide, -1.5 * u, 0.8 * u, 1.5 * u] : [-0.8 * u, -1.5 * u, wide, 1.5 * u],
      label: { side: left ? 'l' : 'r', show: 'always', gap: 1.1 * u, html: naming ? `<form data-form="orbName" data-set="${un.id}"><input id="obName" autocomplete="off" spellcheck="false" maxlength="24" placeholder="Name" aria-label="Name of the cluster" value="${esc(un.g.name)}"></form>` : `<b>${esc(name)}</b><em>${obUnitCount(un)}</em>` } });
    if (inHand(un.id)) held.add(`g:${un.id}`);
    if (un.idle) return;
    /* The rest of a cluster that holds more than it shows: one mark in its last place, with how many it counts and
       what they ask beside it. A press on it lists them all. */
    const back = !!hot && unitOf !== un.id, markOf = 3.6 * u * (back ? OB_BACK : 1);
    if (un.more) {
      const waits = un.rest.reduce((t, p) => t + openItems(p.id).length, 0), works = un.rest.reduce((t, p) => t + obWorkOf(p).length, 0), said = [waits ? `<span class="t-amber">${waits} ${waits === 1 ? 'waits' : 'wait'}</span>` : '', works ? `${works} ${paused() ? 'paused' : 'working'}` : ''].filter(Boolean).join('<i>·</i>');
      sc.nodes.push({ id: `k:${un.id}`, x: un.more[0], y: un.more[1], size: markOf, cls: `ob-stack k-count k-rest ${back ? 'far' : ''}`, html: `<span class="ob-more ${un.rest.length > 99 ? 'long' : ''}">+${un.rest.length}</span>`, act: `orbList:${un.id}`, near: true, home: true, unit: un.id, dim, hit: ORB.turn ? [-7.5 * u, un.s ? -6.4 * u : -2.2 * u, 7.5 * u, un.s ? 2.2 * u : 6.4 * u] : un.s ? [-16 * u, -2.2 * u, 2.2 * u, 2.2 * u] : [-2.2 * u, -2.2 * u, 16 * u, 2.2 * u],
        label: { side: away, show: 'always', gap: (ORB.turn ? 0.9 : 1.5) * u, html: `<b>${un.rest.length} more</b>${said ? `<small>${said}</small>` : ''}` } });
      if (inHand(un.id)) held.add(`k:${un.id}`);
    }
    /* The piece of orbit the cluster rides, drawn whole from its name to its last place, and broken at each mark. */
    const stops = [[un.head, 1.3 * u, ''], ...un.pts.map((pt, j) => [pt, drawn.get(un.list[j].id).outer + 1.5 * u, un.list[j].id]), ...(un.more ? [[un.more, markOf / 2 + 1.2 * u, 'rest']] : [])];
    stops.slice(1).forEach(([pt, gap, key], j) => { const [from, lead] = stops[j], a = deg(from) + turn * ((lead / r) * 180) / Math.PI, b = deg(pt) - turn * ((gap / r) * 180) / Math.PI, open = turn * (b - a) > 0.4; sc.arcs.push({ id: `arc:${un.id}:${key}`, x: mid[0], y: mid[1], r, a0: turn > 0 ? a : b, a1: turn > 0 ? b : a, o: open ? 0.5 * dim : 0, home: true, held: inHand(un.id) }); });
  });
  /* What is held goes with the hand at once, and carries its actions with it. */
  sc.nodes.forEach((n) => { if (held.has(n.id) || (n.from && held.has(n.from)) || (n.unit && inHand(n.unit))) n.held = true; });
  const next = hot ? obItemsOf(hot.p)[0] : null;
  sc.def = next ? `i:${next.id}` : ORB.hot ? `p:${ORB.hot}` : null;
}
/* What is idle: small marks strung along their orbit, and after the last a mark that counts the ones not shown
   and lists them all. */
function obQuiet(sc, un, dim) {
  const u = ORB.U, idle = obIdle(), shown = idle.slice(0, OB_BEADS), more = idle.length - shown.length, side = ORB.turn ? (un.s ? 't' : 'b') : un.s ? 'l' : 'r';
  shown.forEach((p, k) => sc.nodes.push({ id: `p:${p.id}`, x: un.pts[k][0], y: un.pts[k][1], size: 2.7 * u, cls: 'ob-proj idle faint', html: pmHTML(p), near: true, kb: false, act: `orbGo:project:${p.id}`, home: true, unit: 'g-idle', dim, label: { side, show: 'near', cls: 'ob-tip', gap: 1.2 * u, html: `<b>${esc(p.name)}</b><small>${projSub(p)}</small>` } }));
  if (more > 0) sc.nodes.push({ id: 'k:g-idle', x: un.pts[shown.length][0], y: un.pts[shown.length][1], size: 2.7 * u, cls: 'ob-stack k-count idle', html: `<span class="ob-more">+${more}</span>`, act: 'orbList:g-idle', near: true, kb: false, home: true, unit: 'g-idle', dim, label: { side, show: 'near', cls: 'ob-tip', gap: 1.2 * u, html: `<b>${more} more</b><small>All ${idle.length} idle projects</small>` } });
}

/* A project's layers: one ring a goal, closer and thinner the more there are. */
function obLayers(m) {
  const u = ORB.U, r0 = 9.4 * u, dr = m > 1 ? Math.min(3.6 * u, (13.5 * u) / (m - 1)) : 0, wd = m > 1 ? Math.max(0.9 * u, Math.min(2 * u, dr * 0.56)) : 2 * u;
  return { r: (k) => r0 + k * dr, wd, outer: r0 + Math.max(0, m - 1) * dr + wd / 2 };
}
const goalFacts = (g) => [g.standing ? 'Kept true' : `${doneOf(g)} of ${g.criteria.length}`, g.due ? `Due ${g.due}` : '', g.achieved ? `Achieved ${g.achieved}` : g.waits || ''].filter(Boolean).map(esc).join('<i>·</i>');
function goalChips(g) {
  const count = (test) => g.criteria.filter((c) => !c.done && test(c)).length;
  const you = count((c) => c.state === 'you' || (c.by === 'you' && !c.state)), run = count((c) => c.state === 'working'), bad = count((c) => c.state === 'stopped');
  return [you ? `<span class="s-you">${you} ${you === 1 ? 'waits' : 'wait'} on you</span>` : '', run ? `<span class="s-run">${run} under way</span>` : '', bad ? `<span class="s-bad">${bad} stopped</span>` : ''].filter(Boolean).join('<i>·</i>');
}
/* A project as the centre, to the left of the page: its goals are close layers, one ring of checks each. What needs
   you stands round them, large, each action tied to the check it unblocks: five at most, the fifth a stack of the
   rest. The right of the page is words: the goals by name and what is at work, or, once a goal is chosen, that goal. */
function obProject(sc, p, c, sel) {
  const u = ORB.U, H = ORB.H, host = `p:${p.id}`, work = obWorkOf(p), every = openItems(p.id), tabs = obTabsOf(p), tab = sel ? 'goals' : tabs.includes((ORB.tab || {})[p.id]) ? ORB.tab[p.id] : tabs[0] || 'goals';
  const ringed = sel && sel.achieved ? p.goals.filter((g) => g.achieved) : obRinged(p), past = ringed.some((g) => !g.achieved) ? p.goals.filter((g) => g.achieved) : [];
  if (sel) { const at = ringed.indexOf(sel); ORB.page[`g.${p.id}`] = Math.max(Math.min(ORB.page[`g.${p.id}`] || 0, at), at - 7); }
  const goals = obWindow(ringed, `g.${p.id}`, 8).items, m = goals.length, lay = obLayers(m), f = !ORB.turn ? 1 : ORB.small ? 0.54 : 0.78, zr = (ORB.turn && (sel || ORB.small) ? 0.78 : sel || tab === 'goals' ? 1.1 : 0.78) * f, outer = (m ? lay.outer : 6 * u) * zr, size = (sel ? 4.2 : tab === 'actions' ? 5.2 : 3.2) * u * f, R = Math.max(outer + size / 2 + 4.8 * u * f, (Math.min(14, every.length) * (size * 1.08 + 1.3 * u)) / (2 * Math.PI)), lz = { r: (k) => lay.r(k) * zr, wd: lay.wd * (sel || tab === 'goals' ? 1.1 : 0.45) }, edge = ORB.turn ? ORB.W : Math.max(ORB.W * 0.4, c[0] + R + size + 6 * u);
  /* On a tall page the project stands under the headline, smaller, and its lists under it. */
  /* A goal on a small page is its checks: the project is not drawn over them, only kept, out of sight, as what
     the page comes from and goes back to. */
  if (ORB.turn && ORB.small && sel) {
    sc.nodes.push({ id: host, x: ORB.W / 2, y: -30 * u, size: 9 * u * f, cls: 'ob-proj focus back', html: pmHTML(p), near: false, kb: false });
    sc.px = 3.5 * u; ORB.pw = ORB.W - 7 * u; obRoot.style.setProperty('--pw', `${ORB.pw.toFixed(1)}px`);
    obGoalTab(sc, p, sel, 3.5 * u, (ORB.ptop || 22 * u) - 3 * u, H - 16.5 * u, every);
    return;
  }
  if (ORB.turn) c = [ORB.W / 2, (ORB.ptop || 22 * u) - 4.5 * u + R + size * 0.6];
  sc.nodes.push({ id: host, x: c[0], y: c[1], size: 9 * u * f, cls: `ob-proj focus ${sel ? 'back' : ''}`, html: pmHTML(p), near: !!sel, kb: false, act: sel ? `orbGo:project:${p.id}` : '',
    label: { side: 'b', show: 'always', gap: R + size * 0.65 + 3.4 * u * f - 4.5 * u * f, html: `<b class="ob-pn">${esc(p.name)}</b><small>${[p.goals.length ? `${p.goals.length} ${p.goals.length === 1 ? 'goal' : 'goals'}` : '', work.length ? `${work.length} ${paused() ? 'paused' : 'working'}` : ''].filter(Boolean).join('<i>·</i>')}</small>` } });
  const tied = new Map();
  goals.forEach((g, k) => {
    const count = g.criteria.length;
    sc.dials.push({ id: `d:${p.id}.${g.id}`, x: c[0], y: c[1], r: lz.r(k), w: lz.wd * (sel && g !== sel ? 0.4 : 1), segs: obOrder(g).map((n) => segOf(g.criteria[n])), mute: !!sel && g !== sel, on: `p:${p.id}` });
    obOrder(g).forEach((n, slot) => {
      const cr = g.criteria[n], it = every.find((x) => { const at = checkOfItem(x); return at && at[0] === g && at[1] === n && !tied.has(x.id); });
      if (it) tied.set(it.id, [k, midOf(slot, count), slot]);
      if (it || sel || tab !== 'goals') return;
      const [x, y] = pol(c, lz.r(k), midOf(slot, count));
      sc.nodes.push({ id: `c:${p.id}.${g.id}.${n}`, x, y, size: 2.4 * u, cls: `ob-tick s-${segOf(cr)}`, html: '', near: true, kb: false, act: `orbGo:goal:${p.id}:${g.id}`, from: host,
        label: { side: y < c[1] ? 't' : 'b', align: x < c[0] ? 'end' : 'start', show: 'near', cls: 'ob-tip', gap: 1.2 * u, html: `<b>${esc(cr.text)}</b><small>${esc(checkLine(p, cr))}</small>` } });
    });
  });
  goals.forEach((g, k) => sc.nodes.push({ id: `gr:${p.id}.${g.id}`, x: c[0], y: c[1], size: 0, cls: 'ob-band', html: '', near: true, kb: false, band: [lz.r(k), lz.wd / 2 + 0.5 * u], act: `orbGo:goal:${p.id}:${g.id}`, ref: { dial: `d:${p.id}.${g.id}`, node: `g:${p.id}.${g.id}` } }));
  if (tab !== 'threads' && !sel && p.threads.some((t) => t.st !== 'done')) sc.nodes.push({ id: `tb:${p.id}`, x: c[0], y: c[1], size: 0, cls: 'ob-band', html: '', near: true, kb: false, band: [outer + 2.4 * u, 0.9 * u], act: `orbTab:${p.id}:threads` });
  sc.body = [c[0], c[1], R + size];
  /* Its threads turn round it, one dot each, evenly spaced. */
  const live = p.threads.filter((t) => t.st !== 'done').slice(0, 10);
  live.forEach((t, j) => { const run = t.st === 'working' && !paused(); obThreadDot(sc, p, t, host, c, { r: outer + 2.4 * u, size: tab === 'threads' ? 0.95 : 0.36, phase: rad(206) + (j * 2 * Math.PI) / live.length, speed: 0.00017, tone: itemFor(p, t) ? 'amber' : run ? 'sky' : t.st === 'failed' ? 'red' : 'dim' }); });
  /* What it asks: a mark each, on the check it waits on, or beside the others when it is tied to none. */
  const sep = ((size * 1.08 + 1.3 * u) / R) * (180 / Math.PI), spots = every.slice(0, Math.min(14, Math.floor(360 / sep + 0.01))).map((it, j) => { const t = tied.get(it.id); return { it, t, a: t ? ((t[1] % 360) + 360) % 360 : 150 + j * sep }; }).sort((a, b) => a.a - b.a);
  /* Round the project they keep apart all the way round: evenly when they are many, else each as near its check as the others allow. */
  if (spots.length * sep > 300) spots.forEach((s, j) => { s.a = spots[0].a + (j * 360) / spots.length; });
  else { spots.forEach((s, j) => { if (j) s.a = Math.max(s.a, spots[j - 1].a + sep); }); for (let j = spots.length - 1; j >= 0; j -= 1) spots[j].a = Math.min(spots[j].a, j < spots.length - 1 ? spots[j + 1].a - sep : spots[0].a + 360 - sep); }
  spots.forEach(({ it, t, a }) => {
    /* Its title shows when it is pointed at: beside it, away from the project, where the page leaves room; else over or under it. */
    const [x, y] = pol(c, R, a), big = size, name = obName(it), wide = (3.4 + name.length * 0.84) * u, word = (3.4 + Math.max(...name.split(' ').map((w) => w.length)) * 0.84) * u, out = Math.cos(rad(a)) >= 0 ? 1 : -1;
    const room = out > 0 ? edge - 1.5 * u - (x + big * 0.65) : x - big * 0.65 - 1.5 * u, beside = Math.abs(Math.cos(rad(a))) > 0.42 && room > word, two = beside && room < wide;
    /* On a tall page the list is right under the project and names every one of them: a mark says nothing more. */
    const mark = obAction(it, x, y, big, { from: host, off: !!sel && it.g !== sel.id, label: ORB.turn ? null : { side: beside ? (out > 0 ? 'r' : 'l') : Math.sin(rad(a)) < 0 ? 't' : 'b', show: 'near', cls: `ob-tt ${two ? 'wrap' : ''}`, max: two ? room - u : 0, gap: (beside ? 1.7 : 1.1) * u, html: `<b class="ob-an">${esc(name)}</b>` } });
    sc.nodes.push({ ...mark, cls: `${mark.cls} pa`, tie: t ? [`d:${p.id}.${goals[t[0]].id}`, t[2]] : null, kin: 'act', ref: { node: `ar:${it.id}`, kin: 'act', self: `i:${it.id}` } });
  });
  const x0 = ORB.turn ? 3.5 * u : edge, top = ORB.turn ? c[1] + R + size * 0.65 + (ORB.small ? 10.4 : 11) * u : ORB.ptop || 31 * u, bottom = H - 16.5 * u;
  sc.px = x0;
  ORB.pw = ORB.turn ? ORB.W - 7 * u : Math.max(36 * u, Math.min(72 * u, ORB.W - x0 - 5 * u)); obRoot.style.setProperty('--pw', `${ORB.pw.toFixed(1)}px`);
  if (sel) obGoalTab(sc, p, sel, x0, top, bottom, every);
  else if (tab === 'threads') obThreadList(sc, p, x0, top, bottom);
  else if (tab === 'actions') obActionList(sc, p, x0, top, bottom, every, tied, goals);
  else obGoalList(sc, p, ringed, x0, top, bottom, work, past);
}
/* A list of the right-hand side scrolls in its place: every row is on the page, and what lies outside the list's own
   room is cut off. `end` is where its last row ends. With more than eight goals, the rings follow the list. */
function obList(sc, key, x0, top, bottom, end, rings) {
  const u = ORB.U;
  sc.list = { key, x: x0, top: top + 2.5 * u, bottom, height: end - (top + 2.5 * u) + 2.4 * u, rings: rings || null };
}
/* What the project asks, as a list: the same actions as the marks on the left. */
function obActionList(sc, p, x0, top, bottom, every, tied, goals) {
  const u = ORB.U, host = `p:${p.id}`, rowH = 7.2 * u;
  sc.nodes.push({ id: 'eb:g', x: x0, y: top, size: 0, cls: 'ob-eb', html: '', near: false, kb: false, from: host, label: { side: 'r', show: 'always', gap: 0, html: obTabsHTML(p, 'actions') } });
  let y = top + 3.4 * u;
  every.forEach((it) => {
    const k = KIND[it.kind], t = tied.get(it.id);
    sc.nodes.push({ id: `ar:${it.id}`, list: true, x: x0, y: y + rowH / 2, size: 0, cls: 'ob-goal row th ar', html: '', near: true, hit: [-1.5 * u, -rowH / 2 + 0.3 * u, ORB.pw - 1.5 * u, rowH / 2 - 0.3 * u], act: `orbGo:item:${it.id}`, from: host, tie: t ? [`d:${p.id}.${goals[t[0]].id}`, t[2]] : null, ref: { node: `i:${it.id}`, kin: 'act' },
      label: { side: 'r', show: 'always', gap: 0, html: `<b class="ob-gn"><span class="ob-ai t-${obTone(k)}">${ic(k.icon)}</span><span>${esc(obName(it))}</span></b><small><span class="t-${obTone(k)}">${esc(k.label)}</span>${it.due ? `<i>·</i><span class="t-amber">${esc(it.due)}</span>` : ''}<i>·</i>${esc(it.ask)}</small>` } });
    y += rowH;
  });
  obList(sc, `a.${p.id}`, x0, top, bottom, y);
}
/* A goal's ring, small, to lead its row: done in ink, what waits on you in amber, the rest a faint track. */
function obMini(g) {
  const n = g.criteria.length, done = doneOf(g) / n, you = g.criteria.filter((c) => !c.done && c.state === 'you').length / n, C = 2 * Math.PI * 9;
  return `<i class="ob-gr"><svg viewBox="-12 -12 24 24" aria-hidden="true"><circle r="9" class="t"/><circle r="9" class="d" stroke-dasharray="${(done * C).toFixed(2)} ${C.toFixed(2)}" transform="rotate(-90)"/>${you ? `<circle r="9" class="y" stroke-dasharray="${(you * C).toFixed(2)} ${C.toFixed(2)}" transform="rotate(${(-90 + done * 360).toFixed(1)})"/>` : ''}</svg></i>`;
}
/* The goals by name: the open ones, then the achieved ones under their own heading, then what is at work. Rows
   are roomy while there are few, and never tighter than a name and its line need. */
function obGoalList(sc, p, goals, x0, top, bottom, work, past = []) {
  const u = ORB.U, host = `p:${p.id}`, m = goals.length, rows = work.slice(0, 3), workH = work.length ? (6 + rows.length * 2.9 + (work.length > 3 ? 2.9 : 0)) * u : 0;
  const pastH = past.length ? 4.4 * u + past.length * 5.8 * u : 0;
  const rowH = Math.max(6.6 * u, Math.min((m <= 3 ? 12 : m === 4 ? 10 : 7.6) * u, (bottom - top - 6.4 * u - workH - pastH) / Math.max(1, m)));
  if (p.goals.length) sc.nodes.push({ id: 'eb:g', x: x0, y: top, size: 0, cls: 'ob-eb', html: '', near: false, kb: false, from: host, label: { side: 'r', show: 'always', gap: 0, html: obTabsHTML(p, 'goals') } });
  let y = top + 3.4 * u;
  goals.forEach((g) => {
    const at = y + rowH / 2, chips = goalChips(g), open = (test) => g.criteria.find((x) => !x.done && test(x));
    const next = rowH >= 9.8 * u ? open((x) => x.state === 'you' || (x.by === 'you' && !x.state)) || open((x) => x.state === 'working') || open((x) => x.state === 'stopped') : null;
    sc.nodes.push({ ref: { dial: `d:${p.id}.${g.id}` }, id: `g:${p.id}.${g.id}`, list: true, x: x0, y: at, size: 0, cls: 'ob-goal row gl', html: '', near: true, hit: [-1.5 * u, -rowH / 2 + 0.3 * u, ORB.pw - 1.5 * u, rowH / 2 - 0.3 * u], act: `orbGo:goal:${p.id}:${g.id}`, from: host,
      label: { side: 'r', show: 'always', gap: 0, html: `<b class="ob-gn">${obMini(g)}<span>${esc(g.name)}</span></b><small>${goalFacts(g)}${chips ? `<i>·</i>${chips}` : ''}</small>${next ? `<small class="ob-next s-${segOf(next)}"><em></em><span>${esc(next.text)}</span></small>` : ''}` } });
    y += rowH;
  });
  if (past.length) {
    sc.nodes.push({ id: 'eb:ach', list: true, x: x0, y: y + 2.4 * u, size: 0, cls: 'ob-eb ob-ach', html: '', near: false, kb: false, from: host, label: { side: 'r', show: 'always', gap: 0, html: `<em>Achieved<span>${past.length}</span></em>` } });
    y += 4.4 * u;
    past.forEach((g) => {
      sc.nodes.push({ id: `g:${p.id}.${g.id}`, list: true, x: x0, y: y + 2.9 * u, size: 0, cls: 'ob-goal row gl met', html: '', near: true, hit: [-1.5 * u, -2.6 * u, ORB.pw - 1.5 * u, 2.6 * u], act: `orbGo:goal:${p.id}:${g.id}`, from: host,
        label: { side: 'r', show: 'always', gap: 0, html: `<b class="ob-gn">${obMini(g)}<span>${esc(g.name)}</span></b><small>${goalFacts(g)}</small>` } });
      y += 5.8 * u;
    });
  }
  if (work.length) {
    sc.nodes.push({ id: 'wk', list: true, x: x0, y: y + 3.4 * u, size: 0, cls: 'ob-eb ob-wk', html: '', near: false, kb: false, from: host,
      label: { side: 'r', show: 'always', gap: 0, html: `<em>${paused() ? 'Paused' : 'At work'}</em>${rows.map(({ t }) => `<span><i></i>${esc(t.title)}</span>`).join('')}${work.length > rows.length ? `<span class="rest">${work.length - rows.length} more</span>` : ''}` } });
    y += workH;
  }
  obList(sc, `g.${p.id}`, x0, top, bottom, y, m > 8 ? { key: `g.${p.id}`, rowH, count: m } : null);
}
/* Goals and threads share the right-hand side: two tabs when a project has both. */
const obTabsOf = (p) => [['actions', openItems(p.id).length], ['goals', p.goals.length], ['threads', p.threads.length]].filter(([, n]) => n).map(([id]) => id);
const obTabsHTML = (p, tab) => { const name = { actions: 'Actions', goals: 'Goals', threads: 'Threads' }, count = { actions: openItems(p.id).length, goals: p.goals.length, threads: p.threads.length }, tabs = obTabsOf(p);
  return tabs.length < 2 ? `<em>${name[tab]}${count[tab] > 4 ? `<span>${count[tab]}</span>` : ''}</em>` : `<span class="ob-tabs" role="tablist">${tabs.map((id) => `<button role="tab" class="${id === tab ? 'on' : ''}" data-a="orbTab:${p.id}:${id}" aria-selected="${id === tab}">${name[id]}<i>${count[id]}</i></button>`).join('')}</span>`; };
const TH_ORDER = { working: 1, waiting: 2, failed: 0, idle: 3, done: 4 };
function obThreadList(sc, p, x0, top, bottom) {
  const u = ORB.U, host = `p:${p.id}`, rank = (t) => (itemFor(p, t) ? -1 : TH_ORDER[t.st] ?? 3), list = [...p.threads].sort((a, b) => rank(a) - rank(b)), rowH = 6.8 * u;
  if (!list.length) return;
  sc.nodes.push({ id: 'eb:g', x: x0, y: top, size: 0, cls: 'ob-eb', html: '', near: false, kb: false, from: host, label: { side: 'r', show: 'always', gap: 0, html: obTabsHTML(p, 'threads') } });
  let y = top + 3.4 * u;
  list.forEach((t) => {
    const it = itemFor(p, t), st = it ? 'you' : t.st === 'working' ? (paused() ? 'no' : 'run') : t.st === 'failed' ? 'bad' : t.st === 'done' ? 'ok' : 'no';
    const said = obThreadSay(p, t);
    sc.nodes.push({ id: `th:${t.id}`, list: true, x: x0, y: y + rowH / 2, size: 0, cls: 'ob-goal row th', html: '', near: true, kb: true, ref: { dot: t.id }, hit: [-1.5 * u, -rowH / 2 + 0.3 * u, ORB.pw - 1.5 * u, rowH / 2 - 0.3 * u], act: it ? `orbGo:item:${it.id}` : `orbThread:${p.id}:${t.id}`, from: host,
      label: { side: 'r', show: 'always', gap: 0, html: `<b class="ob-gn"><i class="ob-td s-${st}"></i><span>${esc(t.title)}</span></b><small>${said}</small>` } });
    y += rowH;
  });
  obList(sc, `t.${p.id}`, x0, top, bottom, y);
}
/* One goal, chosen: its ring stays lit on the project, and its checks leave it to stand here in a column. */
function obGoalTab(sc, p, g, x0, top, bottom, every) {
  const u = ORB.U, host = `p:${p.id}`, count = g.criteria.length, all = doneOf(g) === count, chips = goalChips(g);
  const close = g.standing ? '' : g.achieved ? `<span class="st t-emerald">${ic('check')}Achieved ${esc(g.achieved)}</span>` : g.close === 'you' ? `<button class="btn ${all ? 'primary' : ''}" data-a="goalAchieve:${p.id}:${g.id}">Mark as achieved</button>` : all ? `<span class="st t-emerald">${ic('check')}Achieved</span>` : '';
  sc.nodes.push({ id: 'eb:g', x: x0, y: top, size: 0, cls: 'ob-eb ob-pgr', html: '', near: true, hit: [-1 * u, -1.8 * u, 18 * u, 1.8 * u], act: `orbGo:project:${p.id}`, from: host, label: { side: 'r', show: 'always', gap: 0, html: `<em>${ic('left')}Goals</em>` } });
  sc.nodes.push({ id: `g:${p.id}.${g.id}`, x: x0, y: top + 3.4 * u, size: 0, cls: 'ob-goal tab', html: '', near: false, kb: false, from: host,
    label: { side: 'r', show: 'always', gap: 0, html: `<h2>${esc(g.name)}</h2><small>${goalFacts(g)}${chips ? `<i>·</i>${chips}` : ''}</small><small class="ob-loop">${ic(g.loop.on ? 'loop' : 'pause')}${g.loop.on ? `Loop ${esc(g.loop.every)}` : 'No loop'}</small>` } });
  const y1 = top + 16.5 * u, rowC = Math.max(3.6 * u, Math.min(6.4 * u, (bottom - y1 - (close ? 6 * u : 0)) / Math.max(1, count)));
  g.criteria.forEach((cr, n) => {
    const y = y1 + (n + 0.5) * rowC, seg = segOf(cr), it = every.find((x) => { const at = checkOfItem(x); return at && at[0] === g && at[1] === n; });
    const mine = !cr.done && cr.by === 'you' && !cr.state ? `<button class="btn sm" data-a="markMet:${p.id}:${g.id}:${n}">Mark as met</button>` : '';
    const label = { side: 'r', show: 'always', gap: 1.4 * u, html: `<b class="ob-ct2">${esc(cr.text)}</b><span class="ob-sub"><small class="s-${it ? 'you' : seg}">${it ? `${esc(KIND[it.kind].label)}${it.due ? `<i>·</i>${esc(it.due)}` : ''}` : esc(checkLine(p, cr))}</small>${mine}</span>` };
    const t = !it && cr.t && p.threads.find((x) => x.id === cr.t), more = { id: `c:${p.id}.${g.id}.${n}`, near: true, kb: true, from: host, hit: [-3.1 * u, -rowC / 2 + 0.2 * u, ORB.pw - 3.1 * u, rowC / 2 - 0.2 * u], label, tie: [`d:${p.id}.${g.id}`, obOrder(g).indexOf(n)], style: { '--rh': `${(rowC - 0.4 * u).toFixed(1)}px` } };
    if (it) sc.nodes.push({ ...obAction(it, x0 + 1.6 * u, y, 3.3 * u, { label: null }), ...more, pair: `i:${it.id}`, cls: `ob-act ob-row t-${obTone(KIND[it.kind])} ${rowC < 5.6 * u ? 'one' : ''}` });
    else sc.nodes.push({ ...more, act: t ? `orbThread:${p.id}:${t.id}` : 'orbNone', x: x0 + 1.6 * u, y, size: 2.7 * u, cls: `ob-check ob-row s-${seg} ${rowC < 5.6 * u ? 'one' : ''}`, html: seg === 'ok' ? markOf('ok') : seg === 'run' ? `<i class="mk run">${ic('loader')}</i>` : seg === 'bad' ? markOf('warn') : markOf('') });
  });
  if (close) sc.nodes.push({ id: 'gf', x: x0, y: y1 + count * rowC + 3.2 * u, size: 0, cls: 'ob-eb ob-foot', html: '', near: false, kb: false, from: host, label: { side: 'r', show: 'always', gap: 0, html: close } });
}
/* An action, seen from inside its project: the project fills the corner, its layers sweep up the left of the page,
   turned so that the check this answer unblocks faces the page, with the action on it. Above, in words, the goal
   and its checks. */
function obInside(sc, p, i, c) {
  /* Only the ring of the goal the action serves, its step turned toward the action, which stands just outside it. */
  const u = ORB.U, g = goalOf(p, i.g), at = checkOfItem(i), body = 18 * u, ring = 24 * u, wide = 1.15 * u, size = 5.4 * u, rot = at ? -45 - midOf(obOrder(at[0]).indexOf(at[1]), at[0].criteria.length) : 0;
  sc.nodes.push({ id: `p:${p.id}`, x: c[0], y: c[1], size: body * 2, cls: 'ob-proj corner', html: pmHTML(p), near: true, kb: false, act: p.id === 'system' ? 'orbGo:home' : `orbGo:project:${p.id}` });
  if (g) sc.dials.push({ id: `d:${p.id}.${g.id}`, x: c[0], y: c[1], r: ring, w: wide, rot, segs: obOrder(g).map((n) => segOf(g.criteria[n])), on: `p:${p.id}` });
  const [bx, by] = pol(c, g ? ring + wide / 2 + size / 2 + 1.4 * u : body + 5.5 * u, -45);
  sc.nodes.push({ ...obAction(i, bx, by, size), cls: `ob-act focus t-${obTone(KIND[i.kind])}`, near: false, act: '' });
  const order = g ? obOrder(g) : [], segs = order.map((n) => segOf(g.criteria[n])), tone = obTone(KIND[i.kind]);
  const rows = order.map((n, k) => { const s = segs[k], now = at && at[1] === n, join = `${k && s === 'ok' && segs[k - 1] === 'ok' ? 'jp' : ''} ${s === 'ok' && segs[k + 1] === 'ok' ? 'jn' : ''}`;
    return `<li class="s-${s} ${now ? 'now' : ''} ${join}" ${now ? `style="--k:var(--${tone})"` : ''}><i></i><span>${esc(g.criteria[n].text)}</span><small>${now ? esc(KIND[i.kind].label) : OB_STATE[s]}</small></li>`; }).join('');
  const html = g ? `<button class="cx-g" data-a="orbGo:goal:${p.id}:${g.id}"><em>Goal</em><b>${esc(g.name)}</b><small>${goalFacts(g)}</small></button><ul class="ob-cl spine">${rows}</ul>`
    : `<button class="cx-g" data-a="${p.id === 'system' ? 'orbGo:home' : `orbGo:project:${p.id}`}"><em>Project</em><b>${esc(p.name)}</b><small>${projSub(p)}</small></button>`;
  sc.nodes.push({ id: 'cx', x: 2.1 * u, y: 10.5 * u, size: 0, cls: 'ob-cx', html: '', near: false, kb: false, label: { side: 'r', show: 'always', gap: 0, html } });
}

function obScene() {
  const W = ORB.W, H = ORB.H, sc = { nodes: [], dials: [], rings: [], arcs: [], lines: [], dots: [], def: null, cam: null, fold: null, px: 0, level: obLevel() }, home = obHomeAt();
  if (sc.level === 'home') {
    obHome(sc);
    return sc;
  }
  /* A nearer view starts from where the project stands at home, or from the mark that counts it. */
  const i = obItem(), p = sc.level === 'action' ? proj(i.p) : proj(S.p), spots = obLaid(), spot = spots.find((q) => q.p.id === p.id), far = spot ? null : spots.units.find((un) => un.rest.includes(p)) || (p.quiet ? spots.units.find((un) => un.idle) : null), from = spot ? [spot.x, spot.y] : far ? far.more || [far.x, far.y] : home;
  if (sc.level === 'action') {
    /* On a tall page an action is its words and its answers: the project is not drawn in the corner. */
    const c = ORB.turn ? [W / 2, H * 1.2] : [0, H];
    sc.cam = { from, to: c, z: ZOOM * 2.6 };
    obOrbits(sc, spots, sc.cam, { open: p.id });
    if (!ORB.turn) obInside(sc, p, i, c);
    return sc;
  }
  const c = [W * 0.2, H * 0.535], first = openItems(p.id)[0];
  sc.cam = { from, to: c, z: ZOOM };
  obOrbits(sc, spots, sc.cam, { open: p.id });
  obProject(sc, p, c, sc.level === 'goal' ? goalOf(p, S.g) : null);
  sc.def = first ? `i:${first.id}` : null;
  return sc;
}

/* ── Drawing: every mark is kept by its name from one scene to the next, and falls to where it now belongs. Going
      into a project the whole galaxy grows past the edges of the page, orbits and bodies together, and coming back
      it returns the same way. ── */
function obApply(sc) {
  const seen = new Set(), cam = sc.cam, was = ORB.cam, L = sc.list || null;
  /* Each list keeps where it was scrolled to. */
  if ((L ? L.key : '') !== (ORB.list ? ORB.list.key : '')) ORB.sy = ORB.syTo = L ? ORB.scroll[L.key] || 0 : 0;
  ORB.list = L;
  if (L) { const most = Math.max(0, L.height - (L.bottom - L.top)); ORB.sy = Math.min(ORB.sy, most); ORB.syTo = Math.min(ORB.syTo, most); ORB.lt = L.top; }
  sc.nodes.forEach((n) => {
    seen.add(n.id);
    let e = ORB.nodes.get(n.id);
    const ny = n.list ? n.y - ORB.sy : n.y, box = $(n.list ? '#obList' : '#obNodes');
    if (!e) {
      const el = document.createElement('div'), f = n.size && !/ob-row|ob-tick/.test(n.cls || '') && n.from && ORB.nodes.get(n.from), back = n.home && was ? zoomTo(was, n.x, n.y) : null;
      e = back ? { el, x: back[0], y: back[1], s: n.size * was.z } : { el, x: f ? f.x : n.x, y: f ? f.y : ny, s: f ? Math.min(n.size, f.s) : n.size };
      Object.assign(e, { o: 0, n: -1, html: null, vx: 0, vy: 0, vs: 0 });
      ORB.nodes.set(n.id, e);
    }
    if (e.el.parentNode !== box) box.append(e.el);
    Object.assign(e, { list: !!n.list, tx: n.x, ty: ny, ts: n.size, to: 1, near: n.near !== false, kb: n.kb !== false, act: n.act || '', hit: n.hit || null, tie: n.tie || null, ref: n.ref || null, band: n.band || null, kin: n.kin || null, big: !!n.big, orbit: n.orbit || null, pair: n.pair || null, gone: false, home: !!n.home, slow: false, unit: n.unit || null, pid: n.pid || null, dim: n.dim === undefined ? 1 : n.dim });
    if (e.dm === undefined) e.dm = e.dim;
    const tag = (l, cls) => `<div class="ob-l ${l.side} ${l.align || ''} ${cls} ${l.cls || ''}" style="--g:${(l.gap || 0).toFixed(1)}px${l.max ? `;max-width:${l.max.toFixed(0)}px` : ''}">${l.html}</div>`;
    const html = `<div class="ob-b">${n.html || ''}</div>${n.name ? tag(n.name, 'always ob-nm') : ''}${n.label ? tag(n.label, n.label.show) : ''}`;
    if (e.html !== html) { e.el.innerHTML = html; e.html = html; e.ttSize = null; }
    e.tt = n.name && n.name.cls === 'ob-tt' ? n.name : n.label && /ob-t(t|ip)/.test(n.label.cls || '') ? n.label : null;
    e.ttAlways = !!(n.name && n.name.cls === 'ob-tt') || !!(n.label && n.label.show === 'always' && e.tt);
    const cls = `ob-n ${n.cls || ''}`;
    if (e.cls !== cls) { e.el.className = cls; e.cls = cls; e.curOn = false; e.restOn = false; e.litOn = false; e.leadOn = e.el.classList.contains('first'); }
    e.el.dataset.id = n.id;
    if (n.style) Object.entries(n.style).forEach(([k, v]) => e.el.style.setProperty(k, v));
    if (n.act) e.el.dataset.a = n.act; else delete e.el.dataset.a;
    /* What is held follows the hand at once. */
    if (n.held) Object.assign(e, { x: n.x, y: n.y, vx: 0, vy: 0 });
  });
  ORB.nodes.forEach((e, id) => {
    if (seen.has(id) || e.gone) return;
    Object.assign(e, { to: 0, gone: true, near: false });
    delete e.el.dataset.a;
    const out = cam || sc.fold;
    if (out && e.home) { [e.tx, e.ty] = zoomTo(out, e.tx, e.ty); e.ts *= out.z; e.slow = true; }
  });
  const sync = (map, list, make) => {
    const ids = new Set(list.map((x) => x.id));
    list.forEach((x) => { let e = map.get(x.id); if (!e) { e = Object.assign(make(x), { vx: 0, vy: 0, vr: 0, vw: 0, vt: 0, rot: x.rot || 0 }); map.set(x.id, e); } Object.assign(e, { t: x, gone: false, slow: false }); });
    map.forEach((e, id) => {
      if (ids.has(id) || e.gone) return;
      e.gone = true;
      const out = cam || sc.fold;
      if (out && e.t.home && e.t.r !== undefined) { const [x, y] = zoomTo(out, e.t.x, e.t.y); e.t = { ...e.t, x, y, r: e.t.r * out.z, w: (e.t.w || 0) * out.z }; e.slow = true; }
    });
  };
  const back = (x) => (x.home && was ? zoomTo(was, x.x, x.y) : null);
  sync(ORB.dials, sc.dials, (x) => { const b = back(x); return b ? { el: obEl('g', '#obDials'), x: b[0], y: b[1], r: x.r * was.z, w: x.w * was.z, o: 0, drawn: '' } : { el: obEl('g', '#obDials'), x: x.x, y: x.y, r: x.r * 0.6, w: x.w, o: 0, drawn: '' }; });
  sync(ORB.rings, sc.rings, (x) => { const b = back(x); return b ? { el: obEl('circle', '#obRings'), x: b[0], y: b[1], r: x.r * was.z, o: 0 } : { el: obEl('circle', '#obRings'), x: x.x, y: x.y, r: x.r, o: 0 }; });
  sync(ORB.lines, sc.lines, () => ({ el: obEl('line', '#obLines'), o: 0 }));
  sync(ORB.arcs, sc.arcs || [], (x) => ({ el: obEl('path', '#obArcs'), x: x.x, y: x.y, r: x.r, a0: x.a0, a1: x.a1, va0: 0, va1: 0, o: 0 }));
  ORB.def = sc.def; ORB.body = sc.body || null; ORB.cam = cam || null; ORB.dots = sc.dots || [];
  if (ORB.kb && !(ORB.nodes.get(ORB.kb) && !ORB.nodes.get(ORB.kb).gone && ORB.nodes.get(ORB.kb).near)) ORB.kb = null;
}
const arcPath = (r, a0, a1) => { const p0 = pol([0, 0], r, a0), p1 = pol([0, 0], r, a1); return `M${p0[0].toFixed(2)} ${p0[1].toFixed(2)}A${r.toFixed(2)} ${r.toFixed(2)} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${p1[0].toFixed(2)} ${p1[1].toFixed(2)}`; };
const segSpan = (r, w, n, count) => { const gap = Math.min(180 / count, ((w * 1.9 + 3) / r) * (180 / Math.PI)) / 2, a0 = -90 + (360 * n) / count; return [a0 + gap, a0 + 360 / count - gap]; };
function obPoint(ref, toward) {
  if (Array.isArray(ref)) return ref;
  const e = ORB.nodes.get(ref === '@cur' ? ORB.foc || ORB.cur : ref);
  if (!e || e.gone) return null;
  if (!toward) return [e.x, e.y, e.s / 2];
  const d = Math.hypot(toward[0] - e.x, toward[1] - e.y) || 1, k = Math.min(d / 2, e.s / 2 + ORB.U * 0.9) / d;
  return [e.x + (toward[0] - e.x) * k, e.y + (toward[1] - e.y) * k];
}
/* Where the title of a mark lies on the page, so that a line drawn to the mark can stop short of its words. */
function obTitleBox(e) {
  const l = e && !e.gone ? e.tt : null;
  if (!l) return null;
  if (!e.ttSize) { const el = e.el.querySelector('.ob-tt, .ob-tip'); if (!el) return null; e.ttSize = [el.offsetWidth, el.offsetHeight]; }
  const [w, h] = e.ttSize, half = e.s / 2, g = l.gap || 0;
  const x = l.side === 'r' ? e.x + half + g : l.side === 'l' ? e.x - half - g - w : l.align === 'start' ? e.x - half : l.align === 'end' ? e.x + half - w : e.x - w / 2;
  const y = l.side === 't' ? e.y - half - g - h : l.side === 'b' ? e.y + half + g : e.y - h / 2;
  return [x, y, x + w, y + h];
}
/* A line from a to b ends where it would enter the box, a margin before it. */
function obStopAt(a, b, box, pad) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  let t0 = 0, t1 = 1;
  for (const [p, q] of [[-dx, a[0] - box[0] + pad], [dx, box[2] + pad - a[0]], [-dy, a[1] - box[1] + pad], [dy, box[3] + pad - a[1]]]) {
    if (p === 0) { if (q < 0) return b; } else if (p < 0) t0 = Math.max(t0, q / p); else t1 = Math.min(t1, q / p);
  }
  return t0 > t1 || t0 <= 0 ? b : [a[0] + dx * t0, a[1] + dy * t0];
}
function obDist(e) {
  /* A band gives way to a mark that lies on it. */
  if (e.band) return Math.max(0, Math.abs(Math.hypot(ORB.px - e.x, ORB.py - e.y) - e.band[0]) - e.band[1]) + 0.3 * ORB.U;
  const inBox = (x0, y0, x1, y1) => Math.hypot(Math.max(x0 - ORB.px, 0, ORB.px - x1), Math.max(y0 - ORB.py, 0, ORB.py - y1));
  if (e.hit) return inBox(e.x + e.hit[0], e.y + e.hit[1], e.x + e.hit[2], e.y + e.hit[3]);
  if (e.orbit) { const box = e.curOn && e.tt ? obTitleBox(e) : null, dot = Math.hypot(ORB.px - e.x, ORB.py - e.y) - 1.5 * ORB.U; return box ? Math.min(dot, inBox(...box) - 0.1 * ORB.U) : dot; }
  const body = Math.max(0, Math.hypot(ORB.px - e.x, ORB.py - e.y) - e.s / 2), box = e.tt && (e.ttAlways || e.curOn || e.focOn) ? obTitleBox(e) : null;
  return box ? Math.min(body, inBox(...box)) : body;
}
/* Every mark has weight: it leaves slowly, gathers speed and settles, and all of them keep the same time. */
const SPRING = 13;
/* How fast what leaves the page fades, in milliseconds to a third: a mark that is no longer there, and one that
   the page carries off as it grows past its edges. What comes in takes 130. */
const OB_QUIT = [55, 80];
function obStep(dt, now) {
  const still = ORB.snap || ORB.calm, h = Math.min(0.034, dt / 1000), fade = still ? 1 : 1 - Math.exp(-dt / 130), quit = still ? 1 : 1 - Math.exp(-dt / OB_QUIT[0]), slow = still ? 1 : 1 - Math.exp(-dt / OB_QUIT[1]), u = ORB.U, reach = 1.2 * u, usable = !ORB.block && !ORB.kbMode && !ORB.drag;
  const glide = (e, key, vel, target) => { if (still) { e[key] = target; e[vel] = 0; return; } e[vel] += (SPRING * SPRING * (target - e[key]) - 2 * SPRING * e[vel]) * h; e[key] += e[vel] * h; };
  /* The list follows the wheel smoothly, and the thumb at once. Its rows keep their own motion, carried by it. */
  const L = ORB.list, room = L ? L.bottom - L.top : 0, most = L ? Math.max(0, L.height - room) : 0;
  let dy = 0;
  if (L) {
    ORB.syTo = Math.max(0, Math.min(most, ORB.syTo));
    const next = still || ORB.bar ? ORB.syTo : ORB.sy + (ORB.syTo - ORB.sy) * (1 - Math.exp(-dt / 55));
    dy = (Math.abs(ORB.syTo - next) < 0.4 ? ORB.syTo : next) - ORB.sy;
    ORB.sy += dy; ORB.scroll[L.key] = ORB.syTo;
  }
  const inList = !!L && ORB.py >= L.top && ORB.py <= L.bottom;
  const pod = ORB.pod || null, away = (e) => !!pod && !!e.unit && e.unit !== pod && !e.gone, aside = (e) => away(e) && !e.big && !/ (far|hot|idle)( |$)/.test(e.cls || '');
  /* How much of itself each mark keeps: less beside what is in focus or pointed at; all of it once it is pointed at. */
  const lit = ORB.lit || null, keeps = (e) => (e.gone ? e.dm : e.pid && e.pid === lit ? 1 : away(e) ? Math.min(e.dim, OB_DIM[1]) : e.dim);
  const was = ORB.ref || null, lens = (id, e) => (!was || !was.kin || e.kin !== was.kin ? 1 : id === was.node || id === was.self ? 1.12 : 0.92);
  /* A turn takes most of a minute: slow enough to rest the eye on. */
  const time = ORB.calm ? 0 : (now === undefined ? performance.now() : now) * 0.33;
  let best = null, bd = Infinity;
  ORB.nodes.forEach((e, id) => {
    const o = e.orbit, host = o && ORB.nodes.get(o.around);
    if (host && !e.gone) {
      const deg = (((paused() ? 0 : time) * o.speed + o.phase) * 180) / Math.PI, side = Math.cos(rad(deg)) < 0 ? 'l' : 'r';
      [e.tx, e.ty] = pol([host.x, host.y], o.r, deg); Object.assign(e, { x: e.tx, y: e.ty, vx: 0, vy: 0 });
      if (e.tt && e.tt.side !== side) { e.tt = { ...e.tt, side }; const l = e.el.querySelector('.ob-l'); if (l) { l.classList.remove('l', 'r'); l.classList.add(side); } }
    }
    if (e.list && dy) { e.y -= dy; e.ty -= dy; }
    glide(e, 'x', 'vx', e.tx); glide(e, 'y', 'vy', e.ty); glide(e, 's', 'vs', e.ts * lens(id, e) * (aside(e) ? OB_BACK : 1)); e.o += (e.to - e.o) * (e.slow ? slow : e.gone ? quit : fade); e.dm += (keeps(e) - e.dm) * fade;
    if (e.gone && e.o < 0.02) { e.el.remove(); ORB.nodes.delete(id); return; }
    if (e.near && usable && (!e.list || inList)) { e.d = obDist(e); if (e.d < bd) { bd = e.d; best = id; } } else e.d = Infinity;
  });
  const kb = ORB.kb && ORB.nodes.get(ORB.kb) ? ORB.kb : null, def = ORB.def && ORB.nodes.get(ORB.def) && !ORB.nodes.get(ORB.def).gone ? ORB.def : null;
  ORB.cur = usable && bd < reach ? best : ORB.kbMode ? (kb || def) : def;
  const rest = !(usable && bd < reach) && !(ORB.kbMode && kb);
  const foc = obFocus(), twin = foc && (foc.startsWith('ar:') ? `i:${foc.slice(3)}` : foc.startsWith('i:') ? `ar:${foc.slice(2)}` : foc.startsWith('td:') ? `th:${foc.split(':')[2]}` : foc.startsWith('th:') && S.p ? `td:${S.p}:${foc.slice(3)}` : foc.startsWith('c:') ? (ORB.nodes.get(foc) || {}).pair || null : foc.startsWith('i:') && ORB.level === 'goal' ? [...ORB.nodes.keys()].find((k) => (ORB.nodes.get(k).pair || '') === foc) || null : null), fth = obThreadAt(foc);
  ORB.foc = foc;
  ORB.pod = ORB.level === 'home' && !ORB.drag && !rest && ORB.cur && ORB.cur.startsWith('g:') && ORB.cur !== 'g:g-idle' && !obGroupNow() ? ORB.cur.slice(2) : null;
  ORB.lit = ORB.level === 'home' && !rest && ORB.cur && ORB.nodes.get(ORB.cur) ? ORB.nodes.get(ORB.cur).pid : null;
  /* The brightest name is the action in focus. */
  const lead = ORB.level === 'home' ? foc : null;
  const ref = ORB.cur && !rest && ORB.nodes.get(ORB.cur) ? ORB.nodes.get(ORB.cur).ref : null, hand = (ORB.ref = ref, !rest) && !ORB.drag && ORB.cur && ORB.nodes.get(ORB.cur) && ORB.nodes.get(ORB.cur).act ? 'pointer' : '';
  if (ORB.hand !== hand) { ORB.hand = hand; obRoot.style.cursor = hand; }
  ORB.nodes.forEach((e, id) => {
    const cur = id === ORB.cur, n = cur ? 1 : e.d < reach ? Math.round(clamp01(1 - e.d / reach) * 20) / 20 : 0;
    e.el.style.transform = `translate3d(${e.x.toFixed(1)}px,${(e.list ? e.y - ORB.lt : e.y).toFixed(1)}px,0)`;
    e.el.style.opacity = e.o.toFixed(2);
    const dm = e.dm > 0.995 ? '' : `opacity(${e.dm.toFixed(2)})`;
    if (e.dmShown !== dm) { e.dmShown = dm; e.el.style.filter = dm; }
    if (e.sShown !== Math.round(e.s * 2)) { e.sShown = Math.round(e.s * 2); e.el.style.setProperty('--s', `${Math.max(0, e.s).toFixed(1)}px`); }
    if (e.n !== n) { e.n = n; e.el.style.setProperty('--n', n); }
    if (!!e.curOn !== cur) { e.curOn = cur; e.el.classList.toggle('cur', cur); }
    if (e.big && !!e.leadOn !== (id === lead)) { e.leadOn = id === lead; e.el.classList.toggle('first', e.leadOn); }
    const off = aside(e);
    if (!!e.offOn !== off) { e.offOn = off; e.el.classList.toggle('aside', off); }
    const fo = !!foc && (id === foc || id === twin);
    if (!!e.focOn !== fo) { e.focOn = fo; e.el.classList.toggle('foc', fo); }
    const lit = !!ref && ref.node === id;
    if (!!e.litOn !== lit) { e.litOn = lit; e.el.classList.toggle('on', lit); }
    if (cur && !!e.restOn !== rest) { e.restOn = rest; e.el.classList.toggle('rest', rest); }
  });
  const over = ORB.level === 'home' && !ORB.drag && !rest && ORB.cur ? ORB.nodes.get(ORB.cur) : null, pointed0 = over ? [over.pid, over.unit, ORB.pod].filter(Boolean) : [];
  ORB.rings.forEach((e, id) => {
    const t = e.t, on = pointed0.length && t.pids && pointed0.some((k) => t.pids.includes(k) || t.units.includes(k)) ? OB_RING.point : 0;
    glide(e, 'x', 'vx', t.x); glide(e, 'y', 'vy', t.y); glide(e, 'r', 'vr', t.r); e.o += ((e.gone ? 0 : Math.max(t.o, on)) - e.o) * (e.slow ? slow : e.gone ? quit : fade);
    if (e.gone && e.o < 0.004) { e.el.remove(); ORB.rings.delete(id); return; }
    e.el.setAttribute('cx', e.x.toFixed(1)); e.el.setAttribute('cy', e.y.toFixed(1)); e.el.setAttribute('r', Math.max(0, e.r).toFixed(1)); e.el.setAttribute('stroke-opacity', e.o.toFixed(3));
    e.el.setAttribute('class', t.dash ? 'dash' : '');
  });
  /* A piece of orbit follows its orbit; what is in the hand, or changes side, is where it belongs at once. */
  ORB.arcs.forEach((e, id) => {
    const t = e.t;
    if (t.held || Math.abs(t.a0 - e.a0) > 50) Object.assign(e, { x: t.x, y: t.y, r: t.r, a0: t.a0, a1: t.a1, vx: 0, vy: 0, vr: 0, va0: 0, va1: 0 });
    glide(e, 'x', 'vx', t.x); glide(e, 'y', 'vy', t.y); glide(e, 'r', 'vr', t.r); glide(e, 'a0', 'va0', t.a0); glide(e, 'a1', 'va1', t.a1); e.o += ((e.gone ? 0 : t.o) - e.o) * (e.slow ? slow : e.gone ? quit : fade);
    if (e.gone && e.o < 0.004) { e.el.remove(); ORB.arcs.delete(id); return; }
    const r = Math.max(1, e.r), p0 = pol([e.x, e.y], r, e.a0), p1 = pol([e.x, e.y], r, Math.max(e.a0, e.a1));
    e.el.setAttribute('d', `M${p0[0].toFixed(1)} ${p0[1].toFixed(1)}A${r.toFixed(1)} ${r.toFixed(1)} 0 0 1 ${p1[0].toFixed(1)} ${p1[1].toFixed(1)}`); e.el.setAttribute('stroke-opacity', e.o.toFixed(3));
  });
  const fe = foc && ORB.nodes.get(foc), pointed = (ORB.cur && !rest && ORB.nodes.get(ORB.cur) ? ORB.nodes.get(ORB.cur).tie : null) || (fe && fe.tie) || (twin && ORB.nodes.get(twin) ? ORB.nodes.get(twin).tie : null);
  /* A ring that steps back loses its colours; the one pointed at thickens while the others thin. */
  ORB.dials.forEach((e, id) => {
    const t = e.t, lit = pointed && pointed[0] === id ? pointed[1] : -1, away = !!ref && !!ref.dial && ref.dial !== id, mute = !!t.mute || away;
    /* A project's rings ride with its mark and keep their size to it, wherever it goes; a ring that leaves keeps the
       size it had to the mark as it fades. */
    const host = t.on && ORB.nodes.get(t.on), rides = !!host && !host.gone && host.ts > 0;
    if (rides) {
      Object.assign(e, { x: host.x, y: host.y, vx: 0, vy: 0 });
      if (e.q === undefined) Object.assign(e, { q: t.r / host.ts, vq: 0 });
      if (!e.gone) { e.base = host.ts; glide(e, 'q', 'vq', t.r / host.ts); }
    } else { glide(e, 'x', 'vx', t.x); glide(e, 'y', 'vy', t.y); glide(e, 'r', 'vr', t.r); }
    const k = rides ? (e.gone ? host.s : Math.min(host.s, host.ts)) / e.base : 1;
    if (rides) e.r = e.q * e.base * k;
    glide(e, 'w', 'vw', t.w * (ref && ref.dial ? (away ? 0.7 : 1.45) : 1)); glide(e, 'rot', 'vt', t.rot || 0); e.o += ((e.gone ? 0 : 1) - e.o) * (e.slow ? slow : e.gone ? quit : fade);
    if (e.gone && e.o < 0.02) { e.el.remove(); ORB.dials.delete(id); return; }
    const r = Math.max(1, e.r), w = Math.max(0.2, e.w * k), runs = obRuns(t.segs), made = t.segs.join(), key = `${Math.round(r * 2)}|${Math.round(w * 4)}|${Math.round(e.rot * 2)}`, state = `${lit}|${mute}`;
    if (made !== e.made) { e.made = made; e.drawn = ''; e.state = ''; e.el.innerHTML = runs.map(([s]) => `<path class="sg-${s}"/>`).join(''); }
    if (key !== e.drawn) { e.drawn = key; runs.forEach(([, from, to], n) => { const el = e.el.children[n]; el.setAttribute('stroke-width', w.toFixed(1)); el.setAttribute('d', arcPath(r, segSpan(r, w, from, t.segs.length)[0] + e.rot, segSpan(r, w, to, t.segs.length)[1] + e.rot)); }); }
    if (state !== e.state) { e.state = state; runs.forEach(([, from, to], n) => e.el.children[n].classList.toggle('lit', lit >= from && lit <= to)); e.el.setAttribute('class', [lit >= 0 ? 'tied' : '', mute ? 'mute' : ''].filter(Boolean).join(' ')); }
    e.el.setAttribute('transform', `translate(${e.x.toFixed(1)} ${e.y.toFixed(1)})`); e.el.setAttribute('opacity', (e.o * (host && host.dm !== undefined ? host.dm : 1)).toFixed(2));
  });
  ORB.lines.forEach((e, id) => {
    const t = e.t, a0 = obPoint(t.a), b0 = obPoint(t.b), span = a0 && b0 ? Math.hypot(b0[0] - a0[0], b0[1] - a0[1]) || 1 : 0, ok = !e.gone && a0 && b0 && !(t.ra !== undefined && t.ra + t.rb >= span);
    e.o += ((ok ? t.o : 0) - e.o) * (e.gone ? quit : fade);
    if (e.gone && e.o < 0.01) { e.el.remove(); ORB.lines.delete(id); return; }
    if (a0 && b0) { const along = (from, to, far) => [from[0] + ((to[0] - from[0]) * far) / span, from[1] + ((to[1] - from[1]) * far) / span], a = t.ra !== undefined ? along(a0, b0, t.ra) : obPoint(t.a, b0), end = t.ra !== undefined ? along(b0, a0, t.rb) : obPoint(t.b, a0), box = t.b === '@cur' ? obTitleBox(ORB.nodes.get(ORB.cur)) : null, b = box ? obStopAt(a, end, box, 0.8 * u) : end; e.el.setAttribute('x1', a[0].toFixed(1)); e.el.setAttribute('y1', a[1].toFixed(1)); e.el.setAttribute('x2', b[0].toFixed(1)); e.el.setAttribute('y2', b[1].toFixed(1)); }
    e.el.setAttribute('stroke-opacity', e.o.toFixed(3));
  });
  while (ORB.dotEls.length < ORB.dots.length) ORB.dotEls.push(obEl('circle', '#obDots'));
  ORB.dotEls.forEach((el, n) => {
    const d = ORB.dots[n], e = d && ORB.nodes.get(d.around), at = e && !e.gone ? pol([e.x, e.y], d.r, (((paused() ? 0 : time) * d.speed + d.phase) * 180) / Math.PI) : null;
    el.setAttribute('visibility', at ? 'visible' : 'hidden');
    if (at) { el.setAttribute('cx', at[0].toFixed(1)); el.setAttribute('cy', at[1].toFixed(1)); d.k = (d.k ?? 1) + ((ref && ref.dot ? (ref.dot === d.key ? 1.9 : 0.72) : fth && fth.t.id === d.key ? 1.9 : 1) - (d.k ?? 1)) * fade; el.setAttribute('r', ((d.size || 0.36) * d.k * u).toFixed(1)); el.setAttribute('class', `dt-${d.tone}`); el.setAttribute('opacity', (e.o * (e.dm === undefined ? 1 : e.dm)).toFixed(2)); }
  });
  ORB.snap = false;
  obListDraw(L, room, most);
  /* With more goals than the rings can show, the rings are those of the rows in sight. */
  if (L && L.rings) { const at = Math.max(0, Math.min(L.rings.count - 8, Math.round(ORB.sy / L.rings.rowH))); if (at !== (ORB.page[L.rings.key] || 0)) { ORB.page[L.rings.key] = at; obApply(obScene()); } }
}
/* The list's own box, the fade at the edge it runs under, and its thumb: drawn again only when they change. */
function obListDraw(L, room, most) {
  const u = ORB.U, on = !!L && most > 0.5, ft = L ? Math.min(1.2 * u, ORB.sy) : 0, fb = L ? Math.min(3 * u, most - ORB.sy) : 0;
  const key = L ? [L.top, L.bottom, L.x, ORB.pw, on, Math.round(ft * 2), Math.round(fb * 2), Math.round(ORB.sy * 2), Math.round(most)].join('|') : 'none';
  if (key === ORB.listDrawn) return;
  ORB.listDrawn = key;
  const bar = $('#obBar'), box = $('#obList');
  bar.classList.toggle('on', on);
  if (!L) return;
  box.style.top = `${L.top.toFixed(1)}px`; box.style.height = `${room.toFixed(1)}px`;
  box.style.setProperty('--ft', `${ft.toFixed(1)}px`); box.style.setProperty('--fb', `${fb.toFixed(1)}px`);
  if (!on) return;
  const size = Math.max(3.2 * u, (room * room) / L.height), at = (ORB.sy / most) * (room - size);
  bar.style.left = `${(L.x + ORB.pw + 0.9 * u).toFixed(1)}px`; bar.style.top = `${L.top.toFixed(1)}px`; bar.style.height = `${room.toFixed(1)}px`;
  bar.firstChild.style.height = `${size.toFixed(1)}px`; bar.firstChild.style.transform = `translateY(${at.toFixed(1)}px)`;
}
/* What the keys or a press chose is brought into sight in its list: a mark of the picture, by its row. */
const obRowOf = (id) => (!id ? null : id.startsWith('i:') ? `ar:${id.slice(2)}` : id.startsWith('td:') ? `th:${id.split(':')[2]}` : id);
function obReveal(id) {
  const L = ORB.list, e = L && ORB.nodes.get(obRowOf(id));
  if (!e || !e.list || e.gone || !e.hit) return;
  const u = ORB.U, room = L.bottom - L.top, a = e.ty + ORB.sy + e.hit[1] - 1.2 * u - L.top, b = e.ty + ORB.sy + e.hit[3] + 3 * u - L.top;
  if (a < ORB.syTo) ORB.syTo = Math.max(0, a); else if (b > ORB.syTo + room) ORB.syTo = b - room;
}
function obFrame(now) {
  requestAnimationFrame(obFrame);
  if (S.view !== 'orbit' || S.device === 'phone' || obRoot.classList.contains('hidden')) { ORB.last = 0; return; }
  const dt = ORB.last ? Math.min(64, now - ORB.last) : 16;
  ORB.last = now;
  obStep(dt, now);
}

/* ── The parts that are plain page: where you are, the stage of an action, the voice ── */
/* The briefing, in one short sentence: how much waits on you, and what has a date. */
function obBriefOf(list, none) {
  const n = list.length, dated = list.filter((i) => i.due);
  if (!n) return none;
  const head = `${NUMBERS[n] || `${n} things`} ${n === 1 ? 'waits' : 'wait'} on you`;
  return `${head}${!dated.length ? '' : n === 1 ? `, ${lowFirst(dated[0].due)}` : dated.length === 1 ? `, one ${lowFirst(dated[0].due)}` : `, ${few(dated.length)} with a date`}.`;
}
/* What the page has no room to draw, counted: a press lists it. */
const obLostHTML = () => { const n = (ORB.lost || []).length; return n ? `<button class="ob-lost" data-a="orbList:g-lost" aria-haspopup="dialog">${ic('dots')}<span>${n} more ${n === 1 ? 'project' : 'projects'}</span></button>` : ''; };
/* Under it, what waits by name from the first: the first three, then how many more. A press on one chooses it. */
function obThen(list) {
  if (!list.length) return '';
  const link = (i) => `<a role="button" class="t-${obTone(KIND[i.kind])}" data-a="orbHot:${i.id}">${esc(obName(i))}</a>`, [a, ...next] = list.slice(0, 3), rest = list.length - 1 - next.length;
  return `<p class="ob-then">First ${link(a)}${next.length ? `, then ${next.map(link).join(' and ')}` : ''}${rest > 0 ? `<i>·</i><a role="button" data-a="orbHot:${list[3].id}">${rest} more</a>` : ''}</p>`;
}
/* The conversation with the orchestrator of the place on screen can be opened wherever there is no action to answer. */
const obCanTalk = (level, i) => !i && level !== 'action';
const obTalks = (level, i) => S.sheet === '1' && obCanTalk(level, i);
/* The faces of home and of a project: its orbit, and its boards of widgets, which are the detail view's own boards.
   The boards are named at the centre of the bar, and the path itself leads back to the orbit: Echo at home, the
   project's name on a project. A goal is part of its project's page, and keeps the same path and the same boards.
   Inside a cluster the bar is the same: the boards named there are home's, and a project opened from it has its own. */
const obCanBoard = (level) => (level === 'home' || level === 'project' || level === 'goal') && P.length > 0 && S.p !== 'loose';
const obBoards = (level) => S.face === 'board' && isRoot() && obCanBoard(level);
/* The boards are named at the centre of the bar, after the name of the orbits: three at most, five on a wide screen, the board on screen always
   among them; the rest, and New board, are in a menu behind three dots. The names keep their place whichever is on
   screen: on a board, New board stands after them, outside the centred row. In a small window, or when the names would come too near what is beside them, they all give way to one
   button on the right of the bar, which opens the same menu with every board in it. */
const OB_FACES_SMALL = 900, OB_FACES_WIDE = 1536, OB_FACES_GAP = 24, OB_FACES_SIDE = 36;
/* What the orbits are called where the boards are named: the first of the names, and no board. */
const OB_FACE_NAME = 'Overview';
function obFacesShown(level) {
  const on = obBoards(level), scope = scopeNow(), all = boardsOf(scope), at = on ? boardNow(scope) : null, shown = ORB.facesIn ? [] : all.slice(0, ORB.W >= OB_FACES_WIDE ? 5 : 3);
  if (at && shown.length && !shown.some(([id]) => id === at)) shown[shown.length - 1] = all.find(([id]) => id === at);
  return { on, at, all, shown, rest: all.filter((b) => !shown.includes(b)) };
}
/* `path` is what stands on the left of the bar: with the page's width and the boards, it says how much room there is. */
function obFacesHTML(level, path) {
  if (!obCanBoard(level)) return '';
  const small = ORB.W < OB_FACES_SMALL, scope = scopeNow(), key = [ORB.W, S.edit, obBoards(level) ? boardNow(scope) : '', boardsOf(scope).map(([, name]) => name).join('/'), path].join('|');
  if (ORB.facesKey !== key) Object.assign(ORB, { facesKey: key, facesIn: small, facesFit: small });
  if (ORB.facesIn) return '';
  const { on, at, shown, rest } = obFacesShown(level);
  const more = rest.length ? `<button class="more" data-a="orbBoards" data-tip="More boards" aria-label="More boards" aria-haspopup="menu">${ic('dots')}</button>` : '';
  const add = on && !rest.length ? `<button class="add" data-a="newBoard" data-tip="New board" aria-label="New board">${ic('plus')}</button>` : '';
  const orbit = `<button class="orbit ${on ? '' : 'on'}" data-a="orbFace:orbit" data-n="${OB_FACE_NAME}"><span>${OB_FACE_NAME}</span></button>`;
  return `<div class="ob-faces">${orbit}${shown.map(([id, name]) => boardNameHTML(scope, id, name, at === id, `orbFace:board:${id}`)).join('')}${more}${add}</div>`;
}
/* Measured once for each state of the bar, with the room that New board takes after the names. */
function obFacesFit(level) {
  const faces = $('#obHead .ob-faces'), path = $('#obHead .ob-crumb');
  if (ORB.facesFit || !faces || !path) return;
  ORB.facesFit = true;
  const r = faces.getBoundingClientRect();
  if (r.left >= path.getBoundingClientRect().right + OB_FACES_GAP && r.right + OB_FACES_SIDE <= $('#obTop').getBoundingClientRect().left - OB_FACES_GAP) return;
  ORB.facesIn = true;
  setHTML($('#obHead'), obHeadHTML(level));
  setHTML($('#obTop'), obTopHTML(level));
}
/* The buttons on the right of the bar. On a board, its own, as in the detail view's header. In a small window, the
   one that opens the boards: it names the board on screen. With the screen filled, the day and the hour. Last, a
   cross: the orbit view is left for the other view, which the person knows as the dashboard. */
function obTopHTML(level) {
  const hb = (a, icon, tip, on = false) => `<button class="tb ${on ? 'on' : ''}" data-a="${a}" data-tip="${tip}" aria-label="${tip.replace(/  .$/, '')}">${ic(icon)}</button>`;
  const tools = !obBoards(level) ? '' : S.edit ? `${hb('newWidget', 'layoutPlus', 'Add a widget')}<button class="btn sm primary" data-a="toggleEdit">Done</button>` : `${hb('newWidget', 'layoutPlus', 'Add a widget')}${hb('toggleEdit', 'pen', 'Edit the board')}`;
  const { at, all } = obCanBoard(level) && ORB.facesIn ? obFacesShown(level) : {}, name = at ? all.find(([id]) => id === at)[1] : '', menu = 'data-a="orbBoards" data-tip="Boards" aria-label="Boards" aria-haspopup="menu"';
  const boards = !all ? '' : name && S.edit ? `<button class="ob-allb tb on" ${menu}>${ic('grid')}</button>${boardNameHTML(scopeNow(), at, name, true, '')}`
    : `<button class="ob-allb ${name ? 'btn sm' : 'tb'}" ${menu}>${ic('grid')}${name ? `<span>${esc(name)}</span>` : ''}</button>`;
  const clock = document.documentElement.classList.contains('obfull') ? `<span class="ob-clock">${NOW.day}, ${NOW.time}</span>` : '';
  const lay = level === 'home' && !obBoards(level) && P.length ? hb('orbLayout', 'sliders', 'Layout') : '';
  return `${clock}${boards}${tools}${lay}${hb('orbFull', 'expand', 'Full screen  F')}${hb('orbToggle', 'x', 'Back to the dashboard  V')}`;
}
/* Back and forward are the detail view's own: they stand after the path, on every page. */
const obNavHTML = () => `<span class="ob-nav"><button data-a="histBack" data-tip="Back  Alt ←" aria-label="Back" ${PAST.length ? '' : 'disabled'}>${ic('arrowLeft')}</button><button data-a="histForward" data-tip="Forward  Alt →" aria-label="Forward" ${FUTURE.length ? '' : 'disabled'}>${ic('arrowRight')}</button></span>`;
/* The path. Every name in it is a button, the last one too: it is the page on screen, and a press on it brings that
   page back to how it opens, out of a goal, off a board, with nothing in focus. */
function obHeadHTML(level) {
  const first = (list, a) => esc(obBriefOf(list, a));
  const group = obGroupNow(), boards = obBoards(level), where = (p) => `${p.id === 'system' ? '' : `<span class="mono pmk" style="--c:${obColor(p)}">${pmSign(p)}</span>`}<span>${esc(p.name)}</span>`;
  const echo = `<button class="ob-home ${level === 'home' && !group ? 'here' : ''}" data-a="${group ? 'orbGroup:' : boards ? 'orbHome' : level === 'home' ? 'orbCalm' : 'orbGo:home'}">${eyeMark('sm')}<b>Echo</b></button>`, path = (rest = '') => `<div class="ob-crumb">${echo}${rest}${obNavHTML()}</div>`;
  if (level === 'home') {
    if (!P.length) return `${path()}<div class="ob-brief"><h1>Echo is ready on ${esc(MACHINES[0].name)}.</h1><button class="btn primary" data-a="newProject">${ic('folderPlus')}New project</button></div>`;
    if (group) {
      const list = obItemsOf(group), here = group.idle ? '<button class="here" data-a="orbCalm"><span>Idle</span></button>' : ORB.naming === group.id ? `<form data-form="orbName" data-set="${group.id}"><input id="obName" autocomplete="off" spellcheck="false" maxlength="24" placeholder="Name" aria-label="Name of the cluster" value="${esc(group.name)}"></form>` : `<button class="here ob-rn" data-a="orbRename:${group.id}" data-tip="Rename"><span>${esc(group.name || 'Cluster')}</span></button>`;
      const crumb = path(`<i>/</i>${here}`), top = `${crumb}${obFacesHTML(level, crumb)}`;
      return boards ? top : `${top}<div class="ob-brief"><h1>${first(list, group.idle ? `${capFirst(few(group.group.length))} idle projects.` : `Nothing waits in ${group.name}.`)}</h1>${obThen(list)}${obLostHTML()}</div>`;
    }
    const list = openItems('home'), top = `${path()}${obFacesHTML(level, path())}`;
    return boards ? top : `${top}<div class="ob-brief"><h1>${first(list, briefLine('home')[0])}</h1>${obThen(list)}${obLostHTML()}</div>`;
  }
  const i = obItem(), p = level === 'action' ? proj(i.p) : proj(S.p);
  const set = group || obGroups().find((x) => x.group.some((q) => q.id === p.id));
  const crumb = path(`<i>/</i>${set ? `<button data-a="${group ? 'orbGo:home' : `orbGroup:${set.id}`}"><span>${esc(set.name || 'Cluster')}</span></button><i>/</i>` : ''}<button class="here" data-a="${level !== 'project' ? `orbGo:project:${p.id}` : boards ? 'orbFace:orbit' : 'orbCalm'}">${where(p)}</button>`);
  if (level === 'action') return crumb;
  const top = `${crumb}${obFacesHTML(level, crumb)}`;
  if (boards) return top;
  const list = openItems(p.id);
  return `${top}<div class="ob-pbrief"><h1>${first(list, p.kind === 'scratch' ? `${capFirst(few(p.threads.length))} ${p.threads.length === 1 ? 'thread' : 'threads'} with no project.` : briefLine(p.id)[0])}</h1>${obThen(list)}</div>`;
}
function obChoicesHTML(i) {
  const at = ORB.pick[i.id] ?? recOf(i);
  return `<div class="ob-chs" role="group" aria-label="Choices">${i.opts.map((o, n) => {
    const [kind, arg] = (o.visual || '').split(':');
    const pic = kind === 'icon' || kind === 'cover' ? `<span class="ob-vis">${iconSvg(arg, Math.round(ORB.U * 7.4))}</span>` : '';
    return `<button class="ob-ch ${n === at ? 'on' : ''} ${o.later ? 'later' : ''}" data-a="orbPick:${i.id}:${n}" aria-pressed="${n === at}">${n < 9 ? `<kbd>${n + 1}</kbd>` : ''}${pic}<span class="ob-ct"><b>${esc(o.label)}</b>${o.rec ? recTag(o) : ''}${o.hint && o.hint !== o.label ? `<small>${esc(o.hint)}</small>` : ''}${kind === 'day' ? `<span class="ob-day">${dayVisual(+arg)}</span>` : ''}</span></button>`;
  }).join('')}</div>`;
}
/* A list made into steps: one at a time, each with the input it needs. */
function obStepHTML(i) {
  const w = wzOf(i), s = stepNow(i), saved = w.vals[s.id];
  const prog = `<div class="ob-prog">${i.steps.map((x, k) => `<button class="${w.vals[x.id] !== undefined ? 'done' : ''} ${k === w.at ? 'now' : ''}" data-a="wzGo:${i.id}:${k}" aria-label="Step ${k + 1}"></button>`).join('')}<span>${w.at + 1} / ${i.steps.length}</span><b>${esc(s.head)}</b></div>`;
  const body = s.kind === 'choice' ? `<div class="ob-chs">${s.opts.map((o, k) => `<button class="ob-ch ${(S.pqAt && S.pqAt[i.id] !== undefined ? S.pqAt[i.id] === k : saved === o.label || (saved === undefined && o.rec)) ? 'on' : ''}" data-a="wzPick:${i.id}:${k}"><kbd>${k + 1}</kbd><span class="ob-ct"><b>${esc(o.label)}</b>${o.rec ? recTag(o) : ''}<small>${esc(o.hint)}</small></span></button>`).join('')}</div>`
    : s.kind === 'text' ? `<blockquote class="ob-draft">${esc(saved || s.draft)}</blockquote><div class="ob-row"><button class="btn primary" data-a="orbKeep:${i.id}">Keep it<kbd>Enter</kbd></button></div>`
    : `<form class="ob-field" data-form="orbStep" data-item="${i.id}">${ic(s.kind === 'secret' ? 'lock' : 'pen')}<input id="obStepInput" type="${s.kind === 'secret' ? 'password' : 'text'}" autocomplete="off" spellcheck="false" aria-label="${esc(s.q)}" placeholder="${esc(s.hold)}" value="${s.kind === 'value' ? esc(saved || '') : ''}"><button class="btn primary">${w.at === i.steps.length - 1 ? 'Send' : 'Next'}<kbd>Enter</kbd></button></form>`;
  return `${prog}<h3>${esc(s.q)}</h3><p class="ob-help">${esc(s.help)}</p>${body}<div class="ob-row">${w.at > 0 ? `<button class="btn ghost" data-a="wzBack:${i.id}">${ic('left')}Back</button>` : ''}${s.link ? `<button class="btn ghost" data-a="soon">${ic('external')}${esc(s.link)}</button>` : ''}</div>`;
}
function obStageHTML(i) {
  const k = KIND[i.kind];
  const head = `<header class="ob-hd"><div class="ob-hk"><span class="kind t-${obTone(k)}">${ic(k.icon)}${esc(k.label)}</span>${i.due ? `<span class="due">${ic('flag')}${esc(i.due)}</span>` : ''}${i.age ? `<span>${ic('clock')}${esc(i.age)}</span>` : ''}</div><h1>${esc(i.ask)}</h1><p class="ob-line">${rich(i.line)}</p>${i.blocks ? `<p class="ob-blk">${ic('layers')}<span>${esc(i.blocks)}</span></p>` : ''}</header>`;
  const tools = `<div class="ob-tools"><button class="ob-tl" data-a="orbExplain:${i.id}">${ic('sparkles')}<span>Explain</span><kbd>X</kbd></button><button class="ob-tl snz-btn" data-a="snoozeMenu:${i.id}">${ic('clock')}<span>Snooze</span><kbd>S</kbd></button><button class="ob-tl" data-a="orbToggle">${ic('details')}<span>Open in the dashboard</span><kbd>V</kbd></button></div>${i.rule ? `<label class="ob-rule"><input type="checkbox" data-rule="${i.id}" ${i.ruleOn ? 'checked' : ''}><span>Do this yourself next time: <b>${esc(i.rule)}</b></span></label>` : ''}`;
  return `<div class="ob-st" data-item="${i.id}"><div class="ob-st-l"><div class="ob-sc">${head}<div class="ob-ctx"><div class="ob-ctx-in" style="zoom:${(ORB.U / 8.6).toFixed(3)}">${i.steps ? stepsListHTML(i) : ''}${evidenceHTML(i)}${i.note ? `<p class="dt-note">${ic('shield')}${esc(i.note)}</p>` : ''}</div></div></div></div>
    <div class="ob-st-r">${i.steps ? obStepHTML(i) : obChoicesHTML(i)}${tools}</div></div>`;
}
/* The last thing said to Echo and its answer, as a caption over the voice. */
function obCaption(level, i) {
  const c = ORB.cap, asking = i && dcModeOf(i) === 'ask';
  let q = '', a = '', typing = false;
  if (c) {
    const log = c.item ? chatOf(itemOf(c.item)) : convoOf(c.scope), said = log[c.at], rest = log.slice(c.at + 1).filter((m) => m.r !== 'user');
    q = said ? said.text : ''; const last = rest[rest.length - 1];
    if (last) { typing = last.r === 'typing'; a = typing ? (last.text || 'Looking at what the thread knows') : last.text; }
  }
  const foc0 = obFocus(), foc = foc0 && foc0.startsWith('c:') && ORB.nodes.get(foc0) && ORB.nodes.get(foc0).pair ? ORB.nodes.get(foc0).pair : foc0, fid = foc && /^(i|ar):/.test(foc) ? foc.slice(foc.indexOf(':') + 1) : null, first = c || asking || level === 'action' ? null : fid ? itemOf(fid) : ORB.def && ORB.def.startsWith('i:') ? itemOf(ORB.def.slice(2)) : null;
  const chk = !c && !asking && foc && foc.startsWith('c:') ? foc.slice(2).split('.') : null;
  if (chk) {
    const p = proj(chk[0]), g = p && goalOf(p, chk[1]), cr = g && g.criteria[+chk[2]], e = ORB.nodes.get(foc), s = cr ? segOf(cr) : 'no';
    if (cr) return `<button class="ob-sug" data-a="${e && e.act ? e.act : 'orbNone'}"><span class="kind s-${s}">${ic(s === 'ok' ? 'check' : s === 'run' ? 'loader' : 'circle')}${esc(OB_STATE[s])}</span><b>${esc(cr.text)}</b><span class="due ${s === 'you' || s === 'mine' ? '' : 'plain'}">${esc(checkLine(p, cr))}</span>${e && e.act !== 'orbNone' ? '<kbd>Enter</kbd>' : ''}</button>`;
  }
  const th = !c && !asking && level !== 'action' ? obThreadAt(foc) : null;
  if (th) { const it = itemFor(th.p, th.t); return `<button class="ob-sug" data-a="${it ? `orbGo:item:${it.id}` : `orbThread:${th.p.id}:${th.t.id}`}"><span class="kind t-sky">${ic('message')}Thread</span><b>${esc(th.t.title)}</b><span class="due">${obThreadSay(th.p, th.t)}</span><kbd>Enter</kbd></button>`; }
  if (first) { const k = KIND[first.kind]; return `<button class="ob-sug" data-a="orbGo:item:${first.id}"><span class="kind t-${obTone(k)}">${ic(k.icon)}${esc(k.label)}</span><b>${esc(first.ask)}</b>${first.due ? `<span class="due">${esc(first.due)}</span>` : ''}<kbd>Enter</kbd></button>`; }
  const chips = asking ? suggestionsOf(i).map((x) => `<button class="disc-q" data-a="orbAskQ:${i.id}:${encodeURIComponent(x)}">${esc(x)}</button>`).join('') : '';
  return `${q ? `<p class="q">${esc(q)}</p>` : ''}${a ? `<p class="a ${typing ? 'shimmer' : ''}">${rich(a)}</p>` : ''}${chips ? `<div class="ob-qs">${chips}</div>` : ''}`;
}
/* What stands at the foot of the page: over the composer, the end of the conversation or the whole of it; and the
   composer. Where there is a conversation the composer is the detail view's own, whole. */
function obVoiceHTML(level, i) {
  const asking = i && dcModeOf(i) === 'ask', listening = S.talk === 'listening', scope = scopeNow(), talk = obTalks(level, i), boards = obBoards(level), p = scope === 'home' ? null : proj(scope);
  /* The conversation rises from the composer: the log of the detail view's right column, as it is drawn there. */
  const sheet = `<section class="ob-sheet" aria-label="Conversation"><header class="ob-sh-head"><span>${eyeMark('xs')}<b>${whoIs(scope)}</b>${p ? `<em>${esc(p.name)}</em>` : ''}</span><button type="button" class="tb" data-a="orbSheet" data-tip="Close  Esc" aria-label="Close the conversation">${ic('down')}</button></header><div class="cv-log" id="obLog">${logHTML(scope)}</div></section>`;
  /* The line above the composer is the end of that conversation: a press on it opens the rest. On a board it says
     nothing of the orbit. */
  const tap = !!ORB.cap && !ORB.cap.item && obCanTalk(level, i), cap = boards && !ORB.cap ? '' : obCaption(level, i);
  const above = talk ? sheet : `<div class="ob-cap ${tap ? 'tap' : ''}"${tap ? ' data-a="orbSheet"' : ''}>${tap && cap ? '<span class="ob-cap-hint">Open the conversation<kbd>C</kbd></span>' : ''}${cap}</div>`;
  return [above, obCanTalk(level, i) ? obComposerHTML(scope, talk, listening) : obAnswerHTML(i, asking, listening)];
}
/* The composer of the orbit view, one for every page. It is the detail view's composer, part for part, set in the
   order of this view: the microphone first, then what a message can carry, and on the right the conversation and
   Send. The key that holds the microphone open is said by its hint. */
const OB_MIC = 'data-a="orbTalk" data-tip="Hold to talk  Space" aria-label="Talk"';
function obComposerHTML(scope, talk, listening) {
  const box = document.createElement('template');
  box.innerHTML = composerHTML('side', scope);
  const shell = box.content.querySelector('.comp-shell'), foot = shell.querySelector('.comp-foot'), part = (sel) => foot.querySelector(sel), mic = part('.mic');
  shell.classList.add('ob-comp');
  shell.querySelector('.comp').classList.toggle('listening', listening);
  if (listening) shell.querySelector('textarea').placeholder = 'Listening…';
  /* A small page has room for the first words of the invitation only. */
  else if (ORB.small) { const field = shell.querySelector('textarea'); field.placeholder = field.placeholder.split(/[.,] /)[0].replace(/\.$/, ''); }
  mic.outerHTML = `<button type="button" class="cbtn mic" ${OB_MIC}>${ic('mic')}</button>`;
  foot.prepend(part('.mic'));
  foot.append(part('.attach'), part('#routeSlot'), part('.model'), part('.grow'));
  foot.insertAdjacentHTML('beforeend', `<button type="button" class="cbtn ob-convb ${talk ? 'on' : ''}" data-a="orbSheet" data-tip="${talk ? 'Close the conversation' : 'Conversation'}  C" aria-label="Conversation" aria-expanded="${talk}">${ic('message')}</button>`);
  foot.append(part('.send'));
  return box.innerHTML;
}
/* On an action, the same composer answers it: what it carries is an answer, in words or with a file, or a question
   about it first. It goes to the thread that asks, with that thread's model: neither is to choose here. */
function obAnswerHTML(i, asking, listening) {
  const hold = listening ? 'Listening…' : asking ? 'Ask about it first' : ORB.note !== null && i.opts && i.opts[ORB.note] ? i.opts[ORB.note].hint : 'Answer in your own words';
  return `<div class="comp-shell narrow ob-comp ob-answer"><div class="comp ${listening ? 'listening' : ''}"><div class="comp-att" data-for="obPrompt"></div><textarea id="obPrompt" class="prompt" rows="1" aria-label="${esc(hold)}" placeholder="${esc(hold)}"></textarea>
    <div class="comp-foot"><button type="button" class="cbtn mic" ${OB_MIC}>${ic('mic')}</button><button type="button" class="cbtn attach" data-a="attach" data-tip="Attach files" aria-label="Attach files">${ic('clip')}</button><span class="grow"></span>
    <button type="button" class="ob-askb ${asking ? 'on' : ''}" data-a="orbAsk:${i.id}" data-tip="${asking ? 'Back to answering' : 'Ask about it first'}  A" aria-pressed="${asking}">${ic('message')}Ask about it</button><button type="button" class="send" data-a="send" aria-label="Send">${ic('arrowUp')}</button></div></div></div>`;
}
/* The field one writes in, whichever composer is on screen. */
const obField = () => $('#obStepInput') || $('#obComp textarea.prompt') || $('#obPrompt');
/* The composer rests as one line, and opens to its full height while it is used: in focus, holding words or files,
   or with one of its menus open. */
function obCompSync() {
  const box = $('#obComp'), field = box && $('textarea.prompt', box);
  if (!box) return;
  if (!field) { box.classList.remove('open'); return; }
  attSync();
  box.classList.toggle('open', box.contains(document.activeElement) || !!field.value.trim() || (ATT[field.id] || []).length > 0 || (box.classList.contains('open') && $('#overlays').children.length > 0));
}
document.addEventListener('focusin', (event) => { if (event.target.closest && event.target.closest('#obComp')) obCompSync(); });
document.addEventListener('focusout', (event) => { if (event.target.closest && event.target.closest('#obComp')) setTimeout(obCompSync, 0); });
document.addEventListener('input', (event) => { if (event.target.closest && event.target.closest('#obComp')) obCompSync(); });
document.addEventListener('pointerdown', (event) => { if (!(event.target.closest && event.target.closest('#obComp, #overlays'))) setTimeout(obCompSync, 0); });
/* A press on a button of the voice, or on the veil behind the conversation, never takes the focus from the words:
   the composer keeps its size until the press is over, so what was pressed is still under the pointer when it is
   let go. */
obRoot.addEventListener('mousedown', (event) => { if (event.target.closest('#obVoice button, #obVoice [data-a], #obScrim')) event.preventDefault(); });
/* Nor does a press in a menu opened from the composer: the words keep their focus while a model, or where the
   message goes, is chosen. */
document.addEventListener('mousedown', (event) => { const at = document.activeElement; if (S.view === 'orbit' && at && at.closest('#obComp') && event.target.closest && event.target.closest('#overlays') && !event.target.closest('input, textarea, select')) event.preventDefault(); });
function orbRender() {
  if (document.documentElement.classList.contains('small-screen')) { $('#viewport').setAttribute('content', 'width=device-width, initial-scale=1'); if (S.device === 'phone') S.device = 'desktop'; }
  const on = S.view === 'orbit' && S.device !== 'phone';
  obRoot.classList.toggle('hidden', !on);
  document.documentElement.dataset.view = on ? 'orbit' : 'detail';
  document.documentElement.dataset.face = on && obBoards(obLevel()) ? 'board' : '';
  const corner = $('#corner');
  if (corner && !$('.ob-enter', corner)) corner.insertAdjacentHTML('afterbegin', `<button class="tb ob-enter" data-a="orbToggle" data-tip="${OB_FACE_NAME}  V" aria-label="${OB_FACE_NAME}">${ic('orbit')}</button>`);
  if (!on) return;
  const r = obRoot.getBoundingClientRect();
  if (r.width !== ORB.W || r.height !== ORB.H) {
    /* A page taller than it is wide is turned. The unit is what fits a full picture, and never so small that words cannot be read; where that
       leaves less than a full page, places are drawn nearer the centre by `k`. */
    const turn = r.height > r.width * 1.05, small = Math.min(r.width, r.height) < 620, long = turn ? r.height : r.width, short = turn ? r.width : r.height, U = Math.max(small ? 7.6 : 6.8, Math.min(short / 100, long / 172));
    Object.assign(ORB, { W: r.width, H: r.height, U, turn, small, k: Math.max(0.5, Math.min(1, long / U / 168, short / U / 92)), snap: true, lost: [], lostIds: [] });
    obRoot.classList.toggle('turn', turn); obRoot.classList.toggle('small', small);
    obRoot.style.setProperty('--u', `${ORB.U.toFixed(2)}px`); ORB.nodes.forEach((e) => { e.ttSize = null; });
  }
  /* The board, which lies outside the orbit view's own box, ends above the composer: it needs the same unit. */
  document.documentElement.style.setProperty('--orb-u', `${ORB.U.toFixed(2)}px`);
  obBefore();
  const level = obLevel(), i = level === 'action' ? obItem() : null, scope = level === 'home' ? 'home' : (i ? i.p : S.p);
  if (level !== 'home') ORB.back = i ? i.p : S.p;
  /* A goal is part of its project's page: going in and out of it moves nothing. */
  if ((ORB.level === 'project' && level === 'goal') || (ORB.level === 'goal' && level === 'project')) ORB.snap = true;
  if (level !== ORB.level || (i ? i.id : '') !== ORB.shown) { if (ORB.level) { ORB.cap = null; ORB.note = null; S.sheet = ''; } ORB.kb = ORB.keep; ORB.keep = null; if (level === 'home' && ORB.back) { ORB.hot = null; ORB.back = null; } }
  const fresh = (i ? i.id : '') !== ORB.shown;
  ORB.level = level; ORB.shown = i ? i.id : '';
  obRoot.dataset.level = level;
  const sc = obScene();
  obApply(sc);
  if (ORB.kb !== ORB.kbSeen) { ORB.kbSeen = ORB.kb; obReveal(ORB.kb); }
  obRoot.style.setProperty('--px', `${sc.px.toFixed(1)}px`);
  setHTML($('#obHead'), obHeadHTML(level));
  /* The tabs sit a clear step under the header, wherever it ends: room enough to read as a new part of the page. */
  const brief = (level === 'project' || level === 'goal') && $('#obHead .ob-pbrief');
  if (brief) { const want = Math.min(31 * ORB.U, Math.max(16 * ORB.U, brief.getBoundingClientRect().bottom - r.top + 8 * ORB.U)); if (Math.abs(want - (ORB.ptop || 0)) > 1) { ORB.ptop = want; obApply(obScene()); } }
  if (setHTML($('#obStage'), i ? obStageHTML(i) : '') && i && fresh && !ORB.calm) { const st = $('.ob-st'); st.classList.add('enter'); }
  const talk = obTalks(level, i), boards = obBoards(level), [above, comp] = obVoiceHTML(level, i);
  setHTML($('#obScrim'), talk ? '<button type="button" data-a="orbSheet" aria-label="Close the conversation"></button>' : '');
  if (setHTML($('#obAbove'), above)) { const log = $('#obLog'); if (log) log.scrollTop = 1e6; }
  /* The composer is drawn again only when it changes, and keeps what was being typed in it. */
  const was = obField(), kept = was && was.closest('#obComp') ? { id: was.id, text: was.value, on: document.activeElement === was, at: was.selectionStart } : null;
  if (setHTML($('#obComp'), comp)) { const field = obField(); if (kept && field && field.id === kept.id) { field.value = kept.text; if (kept.on) { field.focus(); field.setSelectionRange(kept.at, kept.at); } } }
  obCompSync();
  setHTML($('#obTop'), obTopHTML(level));
  obFacesFit(level);
  if (level === 'home' && obMeasure()) obApply(obScene());
  if (level === 'home' && setHTML($('#obHead'), obHeadHTML(level)) && obMeasure()) obApply(obScene());
  if (ORB.calm || ORB.snap) obStep(16, 0);
}
/* Back and forward are the detail view's own, as in T3 Code. A place is also the view it is seen in, its face and the
   cluster one is in; it is recorded when the page is drawn, whatever led there. */
const placeNow = () => JSON.stringify({ ...viewNow(), view: S.view, face: S.face, grp: S.grp || '' });
const HIST = { seen: null, quiet: false };
const goBeforeOrbit = go;
go = (patch) => { if (obNarrow() && S.view !== 'orbit' && S.sb !== 'off') S.sb = 'off'; return goBeforeOrbit(patch); };
/* ── A small window. The dashboard's sidebar is a drawer there: closed until it is asked for, over the page when
      it is open, and closed again by a press beside it or by going somewhere. ── */
function obNarrow() { return innerWidth <= 900; }
if (obNarrow() && !LAUNCH.get('sb')) S.sb = 'off';
document.addEventListener('click', (event) => { if (event.target.id === 'app' && obNarrow() && S.sb !== 'off') A.sideToggle(); });
/* ── The phone. It is the same app at a phone's size, not another design: the frame holds this very page, which
      lays itself out for the room it has. What the bar chooses (the life, the situation, the theme, the view)
      opens it again as chosen. ── */
const obPhoneHash = () => { const h = new URLSearchParams(location.hash.slice(1)); h.delete('device'); h.set('embed', '1'); return `${h}`; };
function renderPhone() {
  const node = $('#phone'), key = [S.demo, S.scenario, S.theme, S.view].join('|');
  if (S.device !== 'phone') { node.classList.add('hidden'); node.innerHTML = ''; node.dataset.key = ''; return; }
  node.classList.remove('hidden');
  if (node.dataset.key === key) return;
  node.dataset.key = key;
  node.innerHTML = `<div class="ph-frame ph-app"><div class="ph-status"><b>${NOW.time}</b><span>${ic('bars')}</span></div><iframe title="Echo on a phone" src="${esc(`${location.href.split('#')[0]}#${obPhoneHash()}`)}"></iframe></div>`;
}
function obTravel(from, to) {
  if (!from.length) return;
  const was = S.grp || '', view = S.view;
  closeOverlays();
  to.push(JSON.parse(placeNow()));
  Object.assign(S, from.pop(), { edit: false, sheet: '', reply: null });
  if (S.view === 'orbit' && view !== 'orbit') Object.assign(ORB, { snap: true, level: '' });
  if ((S.grp || '') !== was) { ORB.fromGroup = was || null; ORB.page.idle = 0; Object.assign(ORB, { hot: null, kb: null, back: null, naming: null }); }
  checkRoute();
  HIST.quiet = true;
  try { render(); } finally { HIST.quiet = false; }
}
A.histBack = () => obTravel(PAST, FUTURE);
A.histForward = () => obTravel(FUTURE, PAST);
const renderBeforeOrbit = render;
render = () => {
  /* What a board opens that the orbit view has no place for, a thread, a widget's own page, the machines, is shown
     in the detail view. */
  if (S.view === 'orbit' && S.face === 'board' && ['thread', 'widget', 'fleet'].includes(S.v)) S.view = 'detail';
  /* "No project" has a page in the orbit view only: the detail view lists its threads at home. */
  if ((S.view !== 'orbit' || S.device === 'phone') && S.p === 'loose' && S.v === 'project') Object.assign(S, { v: 'home', p: null });
  const now = placeNow();
  if (HIST.seen !== null && HIST.seen !== now && !HIST.quiet) { PAST.push(JSON.parse(HIST.seen)); FUTURE.length = 0; }
  renderBeforeOrbit();
  /* One composer of the conversation is on the page at a time: in the orbit view, the one at its foot. */
  if (S.view === 'orbit' && S.device !== 'phone') setHTML($('#cvComp'), '');
  orbRender();
  HIST.seen = placeNow();
};
/* What is sent from the orbit view's composer is followed in the line above it. */
const sendBeforeOrbit = sendMessage;
sendMessage = (input) => {
  /* On an action, what is sent answers it, or asks about it; its files go with the words. */
  if (input && input.id === 'obPrompt') {
    const i = obItem(), text = input.value.trim(), log = i ? chatOf(i) : [], at = log.length;
    if (!i || !text) return;
    const files = (ATT.obPrompt || []).splice(0);
    obSubmit(text);
    if (files.length && log[at] && log[at].r === 'user') { log[at].files = files; render(); }
    obCompSync();
    return;
  }
  if (S.view === 'orbit' && input && input.id === 'prompt' && input.value.trim()) { const scope = scopeNow(); ORB.cap = { scope, at: convoOf(scope).length }; }
  sendBeforeOrbit(input);
  if (S.view === 'orbit') obCompSync();
};

/* What Explain asks, and how the orchestrator answers it: what is being decided, between what, and why its choice. */
const OB_EXPLAIN = 'Explain this to me: what is decided, and why you recommend what you do.';
const replyBeforeOrbit = replyFor;
replyFor = (i, text) => {
  if (text !== OB_EXPLAIN) return replyBeforeOrbit(i, text);
  const rec = i.opts && i.opts[recOf(i)], rest = (i.opts || []).filter((o) => o !== rec && !o.later).map((o) => o.label);
  return [i.line, rest.length && rec ? `It comes down to ${rec.label} or ${rest.join(rest.length > 1 ? ', or ' : '')}.` : '', rec ? `I recommend ${rec.label}: ${lowFirst(rec.hint || rec.label)}` : '', i.blocks ? `${i.blocks}, so it matters now.` : ''].filter(Boolean).join(' ');
};
/* An answer sets work in motion: the check it unblocked is then under way. */
const answerBeforeOrbit = answer;
answer = (id, n, text = '') => {
  const i = itemOf(id), p = i && proj(i.p), c = i && !i.done && p && p.goals.length ? criterionFor(p, i) : null;
  answerBeforeOrbit(id, n, text);
  if (c && i.done && !c.done && c.state === 'you') { c.state = 'working'; render(); }
};

/* ── What every press does ── */
const obRun = (act) => { const [name, ...args] = act.split(':'); if (A[name]) A[name](null, ...args); };
const ORDINALS = [['first', 'one', '1'], ['second', 'two', '2'], ['third', 'three', '3'], ['fourth', 'four', '4']];
function obSubmit(text) {
  const i = obLevel() === 'action' ? obItem() : null, input = $('#obPrompt');
  if (!i || !text) return;
  if (input) input.value = '';
  if (dcModeOf(i) === 'ask') { ORB.cap = { item: i.id, at: chatOf(i).length }; askQuestion(i.id, text); return; }
  if (i.steps) { stepSubmit(i, text); return; }
  const low = text.toLowerCase(), said = ORB.note === null ? i.opts.findIndex((o, n) => low === o.label.toLowerCase() || (ORDINALS[n] && ORDINALS[n].some((w) => new RegExp(`\\b${w}\\b`).test(low)) && low.split(' ').length < 5)) : -1;
  if (said >= 0) answer(i.id, said); else answer(i.id, 0, text);
}
function obListen(on) {
  if (on && S.talk !== 'listening') { S.talk = 'listening'; render(); return; }
  if (!on && S.talk === 'listening') {
    S.talk = 'idle'; render();
    const input = obField(), i = obLevel() === 'action' ? obItem() : null;
    if (input) { input.value = i ? (dcModeOf(i) === 'ask' ? suggestionsOf(i)[0] || 'why this one?' : i.steps ? '' : 'the first one') : HEARD[(uid += 1) % HEARD.length]; input.focus(); input.dispatchEvent(new Event('input', { bubbles: true })); }
  }
}
function obUp() {
  const level = obLevel(), i = obItem();
  if (level === 'action') { const p = proj(i.p); if (p.id === 'system') A.orbGo(null, 'home'); else if (S.g && i.g === S.g && goalOf(p, S.g) && ORB.via === 'goal') A.orbGo(null, 'goal', p.id, S.g); else A.orbGo(null, 'project', p.id); }
  else if (level === 'goal') A.orbGo(null, 'project', S.p);
  else if (level === 'project') A.orbGo(null, 'home');
  else if (obGroupNow()) A.orbGroup(null, '');
  else if (ORB.hot) { Object.assign(ORB, { hot: null, kb: null }); render(); }
}
/* The action, or the thread, in focus: what a press or the keys chose; else the first thing that waits. */
function obFocus() {
  const live = (id) => { const n = ORB.nodes.get(id); if (n) return !n.gone; const k = id.slice(id.indexOf(':') + 1), i = itemOf(k); return /^t[hd]:/.test(id) || (!!i && !i.done); };
  const kb = ORB.kb && live(ORB.kb) ? ORB.kb : null, act = kb && /^(i|ar|th|td):/.test(kb), def = ORB.def && ORB.def.startsWith('i:') ? ORB.def : null;
  if (ORB.level === 'home') return act && obOwner(kb) === ORB.hot ? kb : ORB.hot ? def : null;
  if (ORB.level === 'project') return act ? kb : def;
  if (ORB.level === 'goal') return kb && /^(c|i):/.test(kb) ? kb : null;
  return null;
}
/* On a project, what is chosen shows in its own tab: an action among the actions, a thread among the threads, a goal
   among the goals. True when the tab changed. */
function obShowTab(id) {
  const p = ORB.level === 'project' && S.p ? proj(S.p) : null, tab = /^(i|ar):/.test(id) ? 'actions' : /^(th|td):/.test(id) ? 'threads' : /^(d|gr):/.test(id) ? 'goals' : null;
  if (!p || !tab) return false;
  const tabs = obTabsOf(p), now = tabs.includes((ORB.tab || {})[p.id]) ? ORB.tab[p.id] : tabs[0];
  if (!tabs.includes(tab) || now === tab) return false;
  (ORB.tab || (ORB.tab = {}))[p.id] = tab;
  return true;
}
/* A first press on a mark of the picture, an action or a thread's dot, chooses it: it shows in its tab, in sight;
   the next press opens it. A press on a row of a list opens it at once. */
function obChoose(id) {
  if (!id || !/^(i|td):/.test(id) || !['home', 'project', 'goal'].includes(ORB.level)) return false;
  if (ORB.level === 'home' && obOwner(id) !== ORB.hot) return false;
  if (ORB.level === 'goal' && id.startsWith('td:')) {
    /* With a goal open, a thread's dot leads to the check that thread works on; a thread of another goal, or of
       none, is shown among the project's threads. */
    const [, pid, tid] = id.split(':'), p = proj(pid), g = p && goalOf(p, S.g), at = g ? g.criteria.findIndex((c) => !c.done && c.t === tid) : -1, row = at < 0 ? null : `c:${pid}.${g.id}.${at}`;
    if (row && ORB.kb === row) return false;
    if (row) { Object.assign(ORB, { kb: row, kbMode: false }); orbRender(); return true; }
    (ORB.tab || (ORB.tab = {}))[pid] = 'threads';
    Object.assign(ORB, { keep: id, kbMode: false });
    A.orbGo(null, 'project', pid);
    return true;
  }
  const norm = (x) => { const e = x && ORB.nodes.get(x); return e && e.pair ? e.pair : x ? x.replace(/^ar:/, 'i:').replace(/^td:[^:]+:/, 'th:') : x; };
  /* What is in focus but not in sight is first shown in its tab; a press then opens it. */
  if (!obShowTab(id) && norm(obFocus()) === norm(id)) return false;
  Object.assign(ORB, { kb: id, kbMode: false });
  orbRender();
  return true;
}
function obMove(dx, dy) {
  const cur = ORB.nodes.get(ORB.cur), from = cur ? [cur.tx, cur.ty] : [ORB.W / 2, ORB.H / 2];
  let best = null, bs = Infinity;
  ORB.nodes.forEach((e, id) => {
    if (!e.near || !e.kb || e.gone || id === ORB.cur) return;
    const vx = e.tx - from[0], vy = e.ty - from[1], d = Math.hypot(vx, vy) || 1, along = (vx * dx + vy * dy) / d;
    if (along > 0.3 && d / along ** 2 < bs) { bs = d / along ** 2; best = id; }
  });
  ORB.kbMode = true;
  if (best) ORB.kb = best;
  if (best && obShowTab(best)) { orbRender(); return; }
  obReveal(ORB.kb); ORB.kbSeen = ORB.kb;
  /* At home the keys carry the focus with them. */
  const own = ORB.level === 'home' ? obOwner(ORB.kb) : null;
  if (own && ORB.lanes.has(own) && own !== ORB.hot) { ORB.hot = own; orbRender(); }
}
Object.assign(A, {
  orbToggle: () => {
    closeOverlays();
    /* The same place seen in the other view is not a step of the way. */
    HIST.quiet = true;
    try {
      if (S.view === 'orbit') { S.view = 'detail'; render(); return; }
      S.view = 'orbit'; ORB.snap = true; ORB.level = '';
      const i = obItem();
      if (S.v === 'home' || S.v === 'project' || S.v === 'goal' || (i && !i.done)) render();
      else go(S.p && proj(S.p) ? { v: 'project', tab: 'board', board: 'today', t: null, g: null, key: null } : { v: 'home', p: null, tab: 'board', board: 'today', t: null, g: null, key: null });
    } finally { HIST.quiet = false; }
  },
  orbGo: (el, kind, a, b) => {
    ORB.via = obLevel();
    if (kind === 'home') go({ v: 'home', p: null, g: null, t: null, key: null, tab: 'board', board: 'today' });
    if (kind === 'project') go({ v: 'project', p: a, g: null, t: null, key: null, tab: 'board', board: 'today' });
    if (kind === 'goal') go({ v: 'goal', p: a, g: b, t: null, key: null });
    if (kind === 'item') go({ v: 'item', key: `i:${a}`, t: null, ...(ORB.via === 'goal' ? {} : { g: null }) });
  },
  orbPick: (el, id, n) => {
    const i = itemOf(id), o = i.opts[+n];
    if (o.ask) { ORB.note = +n; ORB.pick[id] = +n; (S.dcMode || (S.dcMode = {}))[id] = 'answer'; render(); const input = $('#obPrompt'); if (input) input.focus(); return; }
    answer(id, +n);
  },
  orbAsk: (el, id) => { const m = S.dcMode || (S.dcMode = {}); m[id] = m[id] === 'ask' ? 'answer' : 'ask'; ORB.note = null; render(); if (m[id] === 'ask') { const input = $('#obPrompt'); if (input) input.focus(); } },
  orbAskQ: (el, id, q) => { const i = itemOf(id); ORB.cap = { item: id, at: chatOf(i).length }; askQuestion(id, decodeURIComponent(q)); },
  orbKeep: (el, id) => stepSubmit(itemOf(id), ''),
  orbNone: () => {},
  /* Opening the conversation is to write in it; closing it puts the composer back at rest, unless it holds words. */
  orbSheet: () => { S.sheet = S.sheet === '1' ? '' : '1'; render(); const input = obField(); if (!input) return; if (S.sheet) input.focus(); else if (!input.value.trim() && !(ATT[input.id] || []).length) input.blur(); obCompSync(); },
  orbBoards: (el) => {
    const { at, rest } = obFacesShown(obLevel());
    /* With no names in the bar, the menu holds them all, the orbits first. */
    const first = ORB.facesIn ? [{ label: OB_FACE_NAME, icon: 'orbit', on: !at, run: () => { closeOverlays(); A.orbFace(null, 'orbit'); } }, { sep: true }] : [];
    menu(el, [...first, ...rest.map(([id, name]) => ({ label: name, icon: 'grid', on: id === at, run: () => { closeOverlays(); A.orbFace(null, 'board', id); } })), { sep: true },
      { label: 'New board', icon: 'plus', run: () => A.newBoard() }], { width: 220 });
  },
  /* How the page is laid out, and the places given by hand put back to Echo's own. */
  orbLayout: (el) => menu(el, [{ head: 'Layout' }, ...OB_LAYOUTS.map(([id, label, hint]) => ({ label, hint, on: obLay() === id, run: () => { closeOverlays(); S.lay = id; ORB.hot = null; render(); } })), { sep: true },
    { label: 'Reset places', icon: 'undo', run: () => { closeOverlays(); delete PLACES[obPageKey()]; delete ORDERS[obPageKey()]; placesSave(); ORB.hot = null; render(); } }], { width: 280 }),
  orbHome: () => { S.face = 'orbit'; if (obLevel() === 'home') render(); else A.orbGo(null, 'home'); },
  orbFace: (el, face, board) => { S.face = face === 'board' ? 'board' : 'orbit'; if (S.face === 'board' && S.v === 'goal') Object.assign(S, { v: 'project', g: null }); if (board) S.board = board; S.tab = 'board'; S.edit = false; render(); },
  orbExplain: (el, id) => { const i = itemOf(id); (S.dcMode || (S.dcMode = {}))[id] = 'ask'; ORB.note = null; ORB.cap = { item: id, at: chatOf(i).length }; askQuestion(id, OB_EXPLAIN); },
  orbTalk: () => obListen(S.talk !== 'listening'),
  orbTab: (el, id, tab) => { (ORB.tab || (ORB.tab = {}))[id] = tab; render(); },
  orbRename: (el, id) => { ORB.naming = id; render(); const input = $('#obName'); if (input) { input.focus(); input.select(); } },
  /* The page as it opens: nothing in focus, its first tab, its lists at their top. */
  orbCalm: () => { if (S.p && ORB.tab) delete ORB.tab[S.p]; Object.assign(ORB, { hot: null, kb: null, scroll: {}, syTo: 0 }); render(); },
  orbGroup: (el, id) => { ORB.fromGroup = S.grp || null; S.grp = id || ''; S.face = 'orbit'; ORB.page.idle = 0; Object.assign(ORB, { hot: null, kb: null, back: null, naming: null }); go({ v: 'home', p: null, g: null, t: null, key: null, tab: 'board', board: 'today' }); },
  orbPage: (el, key, by) => { ORB.page[key] = Math.max(0, (ORB.page[key] || 0) + +by); render(); },
  orbHot: (el, id) => { const i = itemOf(id); Object.assign(ORB, { kbMode: false, kb: `i:${id}` }); if (i && obLevel() === 'home') ORB.hot = i.p; render(); },
  orbThread: (el, pid, tid) => { S.view = 'detail'; if (pid === 'loose') A.openLoose(null, tid); else A.openThread(null, pid, tid); },
  orbFull: () => { if (document.fullscreenElement) document.exitFullscreen(); else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {}); },
});
document.addEventListener('fullscreenchange', () => { document.documentElement.classList.toggle('obfull', !!document.fullscreenElement); setTimeout(render, 60); });
addEventListener('resize', () => { if (S.view === 'orbit') render(); });

/* ── The hand. A project is taken by its mark and a cluster by its name, and what is taken stays under the hand: it
      goes where the hand goes, from orbit to orbit of the grid, and nothing else moves until it is left. Over a
      project, or along the piece of orbit a cluster rides, the place it would take among them opens and is drawn as
      an empty ring: left there, the two are a cluster, or it joins the one that is. Left on the free page it stays
      where it is left, and what is near steps aside a little; where nothing near could make room for it, an empty
      ring shows the nearest place that has room, and it goes there. Where the page is laid out in order, leaving it
      sets its turn. ── */
/* Where a carried project would join the others: on the mark of one, or along the piece of orbit a cluster rides,
   from its name to one place past its last project. Among the others of its own cluster it stays one of them for
   longer. What steps aside when something is left beside it goes a few units, `OB_ASIDE`: the first is how far it
   goes gladly, the second how far at most. */
const OB_JOIN = { on: 2.4, own: 7, along: 3.6, past: 2 }, OB_ASIDE = [8, 24], OB_LAND_TRIES = 140;
/* The clusters as they are without one project. */
const obSetsWithout = (id) => setsOf().map((x) => ({ id: x.id, name: x.name, ids: x.ids.filter((v) => v !== id && v !== 'loose') })).filter((x) => x.ids.length > 1);
/* The page as it lies with nothing in the hand, and without one project when one is named. */
const obLaidUnits = (without) => { const was = ORB.without, hand = ORB.carry; ORB.without = without; ORB.carry = null; const units = obLaid().units; ORB.without = was; ORB.carry = hand; return units; };
const obFar = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function obBind(g, at) {
  const was = setsOf().find((x) => x.ids.includes(g.id)), sets = obSetsWithout(g.id), size = obHalf(proj(g.id), false), r = Math.hypot(at.x, at.y);
  Object.assign(ORB, { hold: { sets }, bound: null, first: null });
  let near = null, least = Infinity;
  g.base.forEach((un) => {
    if (un.idle) return;
    const ys = un.vpts.map((pt) => pt[1]), n = un.list.length;
    const along = n > 1 && (at.x < 0) === !!un.s && Math.abs(r - un.r) < OB_JOIN.along && at.y > ys[0] - obHalf(un.list[0], false) - obHeadRoom(un) - OB_JOIN.past && at.y < ys[n - 1] + obHalf(un.list[n - 1], false) + OB_GAP + 2 * size + OB_JOIN.past;
    un.list.forEach((p, j) => {
      if (p.id === 'system' || p.id === 'loose') return;
      const d = Math.hypot(at.x - un.vpts[j][0], at.y - ys[j]), reach = along ? Infinity : g.mates.includes(p.id) ? OB_JOIN.own : obHalf(p, false) * 0.6 + OB_JOIN.on;
      if (d < reach && d < least) { least = d; near = { p, un, after: at.y > ys[j] }; }
    });
    /* Left on the mark that counts the rest of a cluster, it is one of them: the last. */
    if (un.vmore && Math.hypot(at.x - un.vmore[0], at.y - un.vmore[1]) < OB_JOIN.on + 1.2) { least = 0; near = { p: un.list[n - 1], un, after: true, last: true }; }
  });
  if (!near) return;
  let set = near.un.g ? sets.find((x) => x.id === near.un.g.id) : null;
  if (!set) {
    /* Two projects make a cluster: the one it had, when it comes back to it, else a new one where the other stands. */
    const back = was && g.mates.includes(near.p.id);
    set = back ? { id: was.id, name: was.name, ids: was.ids.filter((id) => id !== g.id) } : { id: 'g-new', name: '', ids: [near.p.id], fresh: true };
    if (!back) placesOf()['g-new'] = { x: near.un.place.x / ORB.k, y: near.un.place.y / ORB.k, t: (placesOf()[near.p.id] || {}).t || 0 };
    sets.push(set);
  }
  set.ids.splice(near.last ? set.ids.length : set.ids.indexOf(near.p.id) + (near.after ? 1 : 0), 0, g.id);
  /* The cluster grows where it is, when the others can make room for it; else it goes where it has room; and
     where neither can be, there is nothing to join here. */
  const roomy = () => obLaid().units.every((un) => (un.free ? true : un.id !== set.id && !g.roomy.has(un.id)));
  Object.assign(ORB, { bound: set.id, first: set.id });
  if (roomy()) return;
  ORB.first = null;
  const moved = obLaid().units.find((un) => un.id === set.id), from = g.before.get(set.id) || near.un.place;
  if (roomy() && moved && obFar(moved.place, from) <= OB_ASIDE[1]) return;
  delete placesOf()['g-new'];
  Object.assign(ORB, { hold: { sets: obSetsWithout(g.id) }, bound: null });
}
/* The place a cluster has when its name stands at `head`: on the same orbit, as far along it as its name is from
   its middle. A cluster is held by its name, so its name is what stays under the hand. */
function obPlaceFor(un, head) {
  const r0 = Math.hypot(head.x, head.y) || 1, dir = head.x < 0 ? -1 : 1;
  if (un.idle) { const all = obIdle().length, n = Math.min(OB_BEADS, all) + (all > OB_BEADS ? 1 : 0), r = obRide(r0, 14), a = Math.atan2(head.y, head.x) + ((n - 1) / 2 + 1.1) * (OB_BEAD / r) * dir; return { x: r * Math.cos(a), y: r * Math.sin(a) }; }
  /* How far its name stands over its middle, read from the cluster laid on an orbit that surely holds it. */
  const flat = obForm(un, { x: dir * 89, y: 0 }, null);
  if (!flat.head) return head;
  const y = head.y - (flat.head[1] - flat.at.y), on = (r) => (Math.abs(y) < r ? { x: dir * Math.sqrt(r * r - y * y), y } : { x: dir * 0.01, y: Math.sign(y) * r });
  /* The orbit under the hand, or the nearest one that holds the cluster at that height. */
  return on(obForm(un, on(r0), null).r);
}
/* Where what is in the hand would stand if it were left now. Where the hand is, when it has room there once the
   others have stepped aside a little; else the nearest place to the hand of which that is true; else the nearest
   where they step aside farther, but never across the page; else where it was taken from. Found again only when
   the hand has gone to another place. */
function obLanding(hand) {
  const key = `${hand.id}|${hand.at.x.toFixed(2)}|${hand.at.y.toFixed(2)}`;
  if (ORB.land && ORB.land.key === key) return ORB.land.at;
  const was = ORB.carry, calm = obCalm(), judged = new Set();
  ORB.carry = { ...hand, left: true };
  const units = obUnits(false, null), me = units.find((un) => un.id === hand.id), look = obLookOf(units, null);
  let found = null, second = null;
  if (me) for (const [x, y] of [[hand.at.x, hand.at.y], ...obNearby(hand.at).slice(0, OB_LAND_TRIES)]) {
    /* A place where it has no room by itself, or one that was judged already, is passed over at once. */
    const form = obForm(me, { x, y }, null), name = `${form.at.x.toFixed(1)}|${form.at.y.toFixed(1)}`;
    if (judged.has(name) || !obFeet(me, form, look, calm).every(obFree)) continue;
    judged.add(name);
    ORB.carry = { ...hand, at: { x, y }, left: true };
    const laid = obLaid().units, own = laid.find((un) => un.id === hand.id);
    if (!own || !own.free || obFar(own.place, form.at) > 1.2) continue;
    /* How far the farthest of the others steps aside; one that had room and would have none counts as too far. */
    /* What is idle goes where it must: it is the others that are not sent far. */
    const push = Math.max(0, ...laid.filter((un) => un !== own && hand.before.has(un.id)).map((un) => (!un.free ? (hand.roomy.has(un.id) ? Infinity : 0) : un.idle ? 0 : obFar(un.place, hand.before.get(un.id)))));
    /* Where the hand is comes first: it is taken whenever the others need not go far at all. */
    if (push <= OB_ASIDE[judged.size === 1 ? 1 : 0]) { found = own.place; break; }
    if (push <= OB_ASIDE[1] && !second) second = own.place;
  }
  ORB.carry = was;
  ORB.land = { key, at: found || second || hand.from, back: !found && !second };
  return ORB.land.at;
}
function obCarry(event) {
  const g = ORB.grab, u = ORB.U;
  if (!g.on) {
    if (Math.hypot(event.clientX - g.x, event.clientY - g.y) < 0.9 * u) return false;
    /* Nothing is in focus while things are moved: the page is as it lies. */
    Object.assign(ORB, { hot: null, kb: null, naming: null, land: null });
    const spots = obLaid(), own = spots.find((q) => q.p.id === g.id), unit = spots.units.find((un) => un.id === g.id), places = placesOf();
    if (!(g.set ? unit && unit.head : own)) { ORB.grab = null; return false; }
    /* Each project of a cluster has the place it stands on, for when it leaves it. */
    spots.forEach((q) => { if (q.g) { const at = obAt([q.x, q.y]); places[q.p.id] = { x: +(at.x / ORB.k).toFixed(2), y: +(at.y / ORB.k).toFixed(2), t: 0 }; } });
    /* A project is held by its mark, a cluster by its name: that is what stays under the hand. */
    const r = obRoot.getBoundingClientRect(), held = g.set ? unit.head : [own.x, own.y];
    Object.assign(g, { on: true, dx: g.x - r.left - held[0], dy: g.y - r.top - held[1], from: g.set ? unit.place : obAt(held), mates: own && own.g && !g.set ? own.g.group.map((p) => p.id).filter((id) => id !== g.id) : [] });
    /* The page as it lies without what is in the hand: what it may join, and what must not be pushed far. */
    if (!g.set) ORB.hold = { sets: obSetsWithout(g.id) };
    g.base = obLaidUnits(g.set ? null : g.id).filter((un) => un.id !== g.id);
    /* What may not be pushed far, or out of its room: everything else, as it was seen when the carry began. */
    const seen = spots.units.filter((un) => un.id !== g.id);
    g.before = new Map(seen.map((un) => [un.id, un.place]));
    g.roomy = new Set(seen.filter((un) => un.free).map((un) => un.id));
    ORB.drag = g.id;
    obRoot.classList.add('dragging');
    try { obRoot.setPointerCapture(event.pointerId); } catch (e) { /* a pointer that is already gone */ }
  }
  /* On the free page it goes from orbit to orbit: it is always on one. */
  const raw = obAt([ORB.px - g.dx, ORB.py - g.dy]), on = obLay() ? raw : obSnap(raw), unit = g.set ? obUnits().find((un) => un.id === g.id) : null;
  ORB.carry = { id: g.id, set: !!g.set, at: unit ? obPlaceFor(unit, on) : on, from: g.from, before: g.before, roomy: g.roomy };
  /* The threads with no project are of no cluster, and inside a cluster there is none to make. */
  if (!g.set && !S.grp && g.id !== 'system' && g.id !== 'loose') obBind(g, on);
  if (!ORB.bound && !obLay()) ORB.carry.land = obLanding(ORB.carry);
  obApply(obScene());
  if (ORB.calm) obStep(16);
  return true;
}
function obDrop() {
  const g = ORB.grab;
  ORB.grab = null;
  if (!g || !g.on) return;
  const places = placesOf(), hand = ORB.carry, bound = ORB.bound, free = !!hand && !bound && !obLay(), to = free ? obLanding(hand) : null, back = free && ORB.land.back;
  /* Left where it has no room and none can be made near, nothing changes: it is back where it was, in its cluster too. */
  if (ORB.hold && !back) {
    /* A cluster that was joined keeps the place it has now, before everything placed earlier. */
    const grown = bound && ORB.first ? obLaid().units.find((un) => un.id === bound) : null;
    if (grown) places[bound] = { x: +(grown.place.x / ORB.k).toFixed(2), y: +(grown.place.y / ORB.k).toFixed(2), t: Date.now() };
    const fresh = ORB.hold.sets.find((x) => x.fresh);
    if (fresh) { fresh.id = `g-${Date.now().toString(36)}`; places[fresh.id] = places['g-new']; ORB.naming = fresh.id; }
    delete places['g-new'];
    SETS[S.demo] = ORB.hold.sets.map((x) => ({ id: x.id, name: x.name, ids: x.ids }));
    setsSave();
  }
  Object.assign(ORB, { hold: null, drag: null, bound: null, first: null, swallow: performance.now() });
  if (hand && !bound) {
    if (obLay() === 'order') {
      /* Its turn is before the one it was left nearest to, or after it when it was left under it. */
      const units = obLaid().units.filter((un) => !un.idle), order = obOrderOf(units).map((un) => un.id).filter((id) => id !== g.id), near = units.filter((un) => un.id !== g.id).reduce((best, un) => (!best || obFar(un.place, hand.at) < obFar(best.place, hand.at) ? un : best), null);
      if (near) order.splice(order.indexOf(near.id) + (hand.at.y > near.place.y ? 1 : 0), 0, g.id);
      ORDERS[obPageKey()] = order;
    } else if (obLay() === 'needs') {
      /* Echo places everything here: the project goes back, and the page says how to place it by hand. */
      toast('This layout keeps what needs you nearest the centre.', [['Place by hand', () => { S.lay = ''; render(); }]]);
    } else if (!back) {
      /* It stays where it lands, before everything placed earlier. */
      places[g.id] = { x: +(to.x / ORB.k).toFixed(2), y: +(to.y / ORB.k).toFixed(2), t: Date.now() };
    }
  }
  Object.assign(ORB, { carry: null, land: null });
  placesSave();
  obRoot.classList.remove('dragging');
  obApply(obScene());
  if (ORB.naming) { const input = $('#obName'); if (input) { input.focus(); input.select(); } }
  if (ORB.calm) obStep(16);
}
/* A cluster takes the name it is given, once it is made and whenever its name is pressed. */
function obNamed2(form) {
  const set = setsOf().find((x) => x.id === form.dataset.set), text = $('input', form).value.trim();
  ORB.naming = null;
  if (set) { set.name = text || set.name || 'Cluster'; setsSave(); }
  render();
}
document.addEventListener('focusout', (event) => { const form = event.target.closest && event.target.closest('[data-form=orbName]'); if (form && ORB.naming) obNamed2(form); });
obRoot.addEventListener('pointerdown', (event) => {
  if (ORB.level !== 'home' || event.button || event.target.closest('input, button')) return;
  const tag = event.target.closest('.ob-tag'), el = tag || event.target.closest('.ob-proj:not(.idle)');
  if (el && el.dataset.id) { const id = el.dataset.id.slice(2); ORB.grab = { id, set: !!tag || id.startsWith('g-'), x: event.clientX, y: event.clientY, on: false }; }
});
obRoot.addEventListener('pointermove', (event) => {
  const r = obRoot.getBoundingClientRect();
  ORB.px = event.clientX - r.left; ORB.py = event.clientY - r.top; ORB.kbMode = false;
  if (ORB.grab && obCarry(event)) return;
  ORB.block = !!event.target.closest('#obStage, #obVoice, #obScrim, #obTop, #obHead > *, .ob-l button');
  if (ORB.calm) obStep(16);
});
/* The wheel turns the list when the pointer is over the right-hand side of a project's page. */
obRoot.addEventListener('wheel', (event) => {
  const L = ORB.list;
  if (!L || event.ctrlKey || event.target.closest('#obVoice, #obStage, #obTop')) return;
  const r = obRoot.getBoundingClientRect(), x = event.clientX - r.left, y = event.clientY - r.top, u = ORB.U, room = L.bottom - L.top, most = Math.max(0, L.height - room);
  if (most <= 0 || x < L.x - 3 * u || y < L.top - 5 * u || y > L.bottom + 2 * u) return;
  event.preventDefault();
  ORB.syTo = Math.max(0, Math.min(most, ORB.syTo + (event.deltaMode === 1 ? event.deltaY * 32 : event.deltaMode === 2 ? event.deltaY * room : event.deltaY)));
  if (ORB.calm) obStep(16, 0);
}, { passive: false });
/* The thumb is taken and carried; a press on its track brings it under the pointer. */
const obBarEl = $('#obBar', obRoot);
obBarEl.addEventListener('pointerdown', (event) => {
  const L = ORB.list;
  if (!L || event.button) return;
  event.preventDefault(); event.stopPropagation();
  const thumb = obBarEl.firstChild.getBoundingClientRect(), track = obBarEl.getBoundingClientRect(), most = Math.max(0, L.height - (L.bottom - L.top));
  const grip = event.clientY >= thumb.top && event.clientY <= thumb.bottom ? event.clientY - thumb.top : thumb.height / 2;
  const to = (y) => { ORB.syTo = Math.max(0, Math.min(most, ((y - track.top - grip) / Math.max(1, track.height - thumb.height)) * most)); if (ORB.calm) obStep(16, 0); };
  ORB.bar = { to };
  obBarEl.classList.add('held');
  try { obBarEl.setPointerCapture(event.pointerId); } catch (e) { /* a pointer that is already gone */ }
  to(event.clientY);
});
obBarEl.addEventListener('pointermove', (event) => { if (ORB.bar) ORB.bar.to(event.clientY); });
const obBarDrop = () => { if (!ORB.bar) return; ORB.bar = null; obBarEl.classList.remove('held'); ORB.swallow = performance.now(); };
obBarEl.addEventListener('pointerup', obBarDrop);
obBarEl.addEventListener('pointercancel', obBarDrop);
obRoot.addEventListener('pointerup', obDrop);
obRoot.addEventListener('pointercancel', obDrop);
obRoot.addEventListener('pointerleave', () => { ORB.block = true; if (ORB.calm) obStep(16); });
/* At home a press on a project's circle opens it. A press on its name, or on anything else of its, chooses before it
   opens: it brings the project into focus, and the next one opens what it lands on. */
/* A press goes to the mark nearest the pointer, as pointing does, even where another mark's element lies under
   it: a small dot beside a larger action, or a dot's name lying over that action. */
function obNearest(event, node) {
  const r = obRoot.getBoundingClientRect();
  Object.assign(ORB, { px: event.clientX - r.left, py: event.clientY - r.top, kbMode: false, block: false });
  obStep(0);
  const best = ORB.cur && ORB.nodes.get(ORB.cur), own = node && ORB.nodes.get(node.dataset.id);
  return best && best.act && best.d < 1.2 * ORB.U && (!own || best.d < own.d - 0.01) ? ORB.cur : null;
}
function obPressOn(id) {
  const e = ORB.nodes.get(id), own = obOwner(id);
  if (ORB.level === 'home' && own && ORB.lanes.has(own) && own !== ORB.hot && !id.startsWith('k:')) { Object.assign(ORB, { hot: own, kb: /^(i|td):/.test(id) ? id : null, kbMode: false }); orbRender(); return; }
  if (!obChoose(id) && e && e.act) obRun(e.act);
}
obRoot.addEventListener('click', (event) => {
  if (performance.now() - ORB.swallow < 400) { ORB.swallow = 0; event.stopPropagation(); event.preventDefault(); return; }
  if (event.target.closest('.ob-n') && !event.target.closest('button, a, input')) {
    const near = obNearest(event, event.target.closest('.ob-n'));
    if (near && near !== event.target.closest('.ob-n').dataset.id) { event.stopPropagation(); event.preventDefault(); obPressOn(near); return; }
  }
  const node = event.target.closest('.ob-n');
  if (node && !event.target.closest('button, a, input') && obChoose(node.dataset.id)) { event.stopPropagation(); event.preventDefault(); return; }
  if (ORB.level !== 'home') return;
  const own = node ? obOwner(node.dataset.id) : null;
  if (node && node.dataset.id.startsWith('p:') && event.target.closest('.ob-b')) return;
  if (!own || !ORB.lanes.has(own) || own === ORB.hot || node.dataset.id.startsWith('k:')) return;
  event.stopPropagation(); event.preventDefault();
  Object.assign(ORB, { hot: own, kb: /^(i|td):/.test(node.dataset.id) ? node.dataset.id : null, kbMode: false });
  orbRender();
}, true);
/* A press on the empty page: just beside a mark, within `OB_BESIDE` units, it is a press on it; anywhere else it
   lets go of the project in focus. */
const OB_BESIDE = 4;
obRoot.addEventListener('click', (event) => {
  const gap = event.target.matches('.ob-st, .ob-st-r');
  if (!gap && event.target.closest('[data-a], input, textarea, #obStage, #obVoice, #obTop, #obHead > *, .ob-n:not([data-a]) .ob-l')) return;
  const r = obRoot.getBoundingClientRect();
  Object.assign(ORB, { px: event.clientX - r.left, py: event.clientY - r.top, kbMode: false, block: false });
  obStep(0);
  const u = ORB.U;
  if (ORB.level !== 'home') {
    const e = ORB.nodes.get(ORB.cur);
    if (e && e.act && e.d < 5 * u) { if (!obChoose(ORB.cur)) obRun(e.act); return; }
    if (!(ORB.body && Math.hypot(ORB.px - ORB.body[0], ORB.py - ORB.body[1]) < ORB.body[2])) obUp();
    return;
  }
  /* The mark nearest the press. */
  let cur = null, e = null;
  ORB.nodes.forEach((n, id) => { if (n.near && !n.gone && n.d < (e ? e.d : Infinity)) { e = n; cur = id; } });
  const own = obOwner(cur), on = !!e && !!e.act && e.d < 1.2 * u, lane = !!own && ORB.lanes.has(own);
  /* Between a project's rings is its circle still: a press there opens it, unless it lands on a thread's dot. */
  if (!(on && /^(i|td|k):/.test(cur))) {
    for (const [id, disc] of ORB.discs) { const mark = ORB.nodes.get(`p:${id}`); if (mark && mark.act && Math.hypot(ORB.px - disc.x, ORB.py - disc.y) <= disc.outer + 0.5 * u) { obRun(mark.act); return; } }
  }
  /* On a mark that is of no project, or of the one in focus: what the mark does. */
  if (on && (!lane || own === ORB.hot || cur.startsWith('k:'))) { if (!obChoose(cur)) obRun(e.act); return; }
  /* On something of a project, or just beside it or its circle: that project comes into focus, or stays so. */
  let who = null, least = OB_BESIDE * u;
  ORB.nodes.forEach((n, id) => { const o = n.near && !n.gone && n.d < least ? obOwner(id) : null; if (o && ORB.lanes.has(o)) { least = n.d; who = [o, id]; } });
  ORB.discs.forEach((disc, id) => { const d = Math.hypot(ORB.px - disc.x, ORB.py - disc.y) - disc.outer; if (d < least && ORB.lanes.has(id)) { least = d; who = [id, null]; } });
  if (who) { if (who[0] !== ORB.hot) { Object.assign(ORB, { hot: who[0], kb: who[1] && /^(i|td):/.test(who[1]) ? who[1] : null }); orbRender(); } return; }
  /* Anywhere else: nothing is in focus. */
  if (ORB.hot) { Object.assign(ORB, { hot: null, kb: null }); orbRender(); }
});
document.addEventListener('submit', (event) => {
  const form = event.target.closest('[data-form=orbStep], [data-form=orbName]');
  if (!form) return;
  event.preventDefault(); event.stopPropagation();
  if (form.dataset.form === 'orbName') { obNamed2(form); return; }
  const input = $('input', form), text = input.value.trim();
  if (form.dataset.form === 'orbStep') { const i = itemOf(form.dataset.item); if (text || wzOf(i).vals[stepNow(i).id] !== undefined) stepSubmit(i, text); }
}, true);
addEventListener('keydown', (event) => {
  const key = event.key, low = key.toLowerCase(), typing = event.target.closest && event.target.closest('input,textarea,[contenteditable]');
  if (event.altKey && !event.ctrlKey && !event.metaKey && !typing && (key === 'ArrowLeft' || key === 'ArrowRight') && !$('#overlays').children.length && S.device !== 'phone') { event.preventDefault(); event.stopPropagation(); A[key === 'ArrowLeft' ? 'histBack' : 'histForward'](); return; }
  if (event.ctrlKey || event.metaKey || event.altKey || $('#overlays').children.length || S.device === 'phone') return;
  if (typing) { if (S.view === 'orbit' && key === 'Escape') { event.stopPropagation(); typing.blur(); } return; }
  if (low === 'v') { event.preventDefault(); event.stopPropagation(); A.orbToggle(); return; }
  if (S.view !== 'orbit' || key === '?') return;
  /* On a board, the orbit view keeps the keys of its bar and its composer; every other key is the board's own. */
  if (document.documentElement.dataset.face === 'board' && ((event.target.closest && event.target.closest('#main')) || !(['w', 'c', 'f', ' ', '/'].includes(low) || key === 'Escape' || key === 'Backspace'))) return;
  event.stopPropagation();
  const level = obLevel(), i = level === 'action' ? obItem() : null, n = Number.parseInt(key, 10);
  if (low === 'f') { A.orbFull(); return; }
  if (key === 'Escape' && S.sheet) { event.preventDefault(); A.orbSheet(); return; }
  if (low === 'c' && obCanTalk(level, i)) { A.orbSheet(); return; }
  if (low === 'w' && obCanBoard(level)) { A.orbFace(null, obBoards(level) ? 'orbit' : 'board'); return; }
  if (key === ' ') { event.preventDefault(); if (!event.repeat) obListen(true); return; }
  if (key === '/' || low === 'r') { event.preventDefault(); if (i && low === 'r') { (S.dcMode || (S.dcMode = {}))[i.id] = 'answer'; render(); } const input = obField(); if (input) input.focus(); return; }
  if (obBoards(level)) { if (key === 'Escape' || key === 'Backspace') { event.preventDefault(); if (S.edit) A.toggleEdit(); else A.orbFace(null, 'orbit'); } return; }
  if (key === 'Escape' || key === 'Backspace') { event.preventDefault(); obUp(); return; }
  if (low === 'h') { A.orbGo(null, 'home'); return; }
  if (low === 'j' || low === 'k') { ORB.via = level; moveSelection(low === 'j' ? 1 : -1); return; }
  if (i) {
    if (low === 'a') { A.orbAsk(null, i.id); return; }
    if (low === 'x') { A.orbExplain(null, i.id); return; }
    if (low === 's' || low === 'e') { const b = $('#obStage .snz-btn'); if (b) snoozeMenu(b, i.id); return; }
    if (i.steps) {
      const s = stepNow(i);
      if (!Number.isNaN(n) && s.kind === 'choice' && s.opts[n - 1]) A.wzPick(null, i.id, n - 1);
      else if (key === 'Enter') { event.preventDefault(); if (s.kind === 'text') stepSubmit(i, ''); else if (s.kind === 'choice') A.wzPick(null, i.id, Math.max(0, s.opts.findIndex((o) => o.rec))); else { const f = $('#obStepInput'); if (f) f.focus(); } }
      return;
    }
    if (!Number.isNaN(n) && i.opts[n - 1]) { A.orbPick(null, i.id, n - 1); return; }
    if (key === 'ArrowDown' || key === 'ArrowUp') { event.preventDefault(); const at = ORB.pick[i.id] ?? recOf(i); ORB.pick[i.id] = (at + (key === 'ArrowDown' ? 1 : i.opts.length - 1)) % i.opts.length; render(); return; }
    if (key === 'Enter') { event.preventDefault(); A.orbPick(null, i.id, ORB.pick[i.id] ?? recOf(i)); return; }
    if (key === 'ArrowLeft') { event.preventDefault(); obUp(); }
    return;
  }
  const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key];
  if (dir) { event.preventDefault(); obMove(dir[0], dir[1]); if (ORB.calm) obStep(16, 0); return; }
  if (key === 'Enter') { event.preventDefault(); if (ORB.calm) obStep(16, 0); const k = ORB.kbMode && ORB.kb && !/^(i|ar|th|td):/.test(ORB.kb) ? ORB.cur : obFocus() || ORB.cur, e = ORB.nodes.get(k), lead = !e && level === 'home' && !ORB.hot ? (obGroupNow() ? obItemsOf(obGroupNow()) : openItems('home'))[0] : null; if (e && e.act) obRun(e.act); else if (lead) A.orbHot(null, lead.id); }
}, true);
addEventListener('keyup', (event) => { if (S.view === 'orbit' && event.key === ' ' && S.talk === 'listening' && !(event.target.closest && event.target.closest('input,textarea'))) { event.stopPropagation(); obListen(false); } }, true);
requestAnimationFrame(obFrame);

/* ── The whole of a cluster, or of what is idle, as a list. It is the dashboard's own project picker, opened beside
      the mark that counts what the page does not show: a field to find a project by name, then every project, what
      waits on the person first. A press on a row opens that project. ── */
const obListOf = (id) => { if (id === 'g-idle') return { name: 'Idle', all: obIdle() }; if (id === 'g-lost') return { name: '', all: ORB.lost || [] }; const g = obGroups().find((x) => x.id === id); return g ? { name: g.name || 'New cluster', all: g.group } : null; };
function obListHTML(id, q) {
  const set = obListOf(id), low = q.trim().toLowerCase();
  if (!set) return '';
  const end = (p) => (asksOf(p) ? needBadge(asksOf(p)) : obWorkOf(p).length ? `<span class="c-st t-sky">${ic('loader', 'spin')}</span>` : `<small>${esc(p.ago || '')}</small>`);
  const row = (p) => `<button class="pk-row" data-a="pick:orbGo:project:${p.id}">${mono(p)}<span class="trunc">${esc(p.name)}</span>${end(p)}</button>`;
  if (low) {
    const found = set.all.filter((p) => p.name.toLowerCase().includes(low));
    return found.length ? `<h6>${word(found.length, 'project')}</h6>${found.map(row).join('')}` : `<p class="pk-none">No project${set.name ? ` of ${esc(set.name)}` : ''} is called “${esc(q.trim())}”.</p>`;
  }
  const waiting = set.all.filter((p) => asksOf(p) > 0), busy = set.all.filter((p) => !waiting.includes(p) && obWorkOf(p).length), rest = set.all.filter((p) => !waiting.includes(p) && !busy.includes(p));
  return `${waiting.length ? `<h6>Actions</h6>${waiting.map(row).join('')}` : ''}${busy.length ? `<h6>Working</h6>${busy.map(row).join('')}` : ''}${rest.length ? `<h6>${waiting.length || busy.length ? `Others · ${rest.length}` : word(rest.length, 'project')}</h6>${rest.map(row).join('')}` : ''}`;
}
/* The list opens beside the mark, on the side that has room, and never leaves the window. */
A.orbList = (el, id) => {
  const set = obListOf(id), mark = ORB.nodes.get(`k:${id}`), from = mark ? mark.el.querySelector('.ob-b') : el;
  closeOverlays();
  if (!set || !from) return;
  const r = from.getBoundingClientRect(), wide = Math.min(300, innerWidth - 16), tall = Math.min(440, innerHeight - 16), left = r.right + 14 + wide <= innerWidth - 8 ? r.right + 14 : Math.max(8, r.left - 14 - wide), top = Math.max(8, Math.min(r.top - 46, innerHeight - tall - 8));
  $('#overlays').innerHTML = `<div class="scrim clear" data-a="closeOverlays"></div><div class="menu picker ob-pick" role="dialog" aria-label="Projects of ${esc(set.name)}" style="left:${left.toFixed(0)}px;top:${top.toFixed(0)}px;width:${wide}px;max-height:${tall}px">
    <label class="pk-search">${ic('search')}<input id="obPick" data-set="${id}" placeholder="Find a project${set.name ? ` in ${esc(set.name)}` : ''}" autocomplete="off" spellcheck="false" aria-label="Find a project"><small>${set.all.length}</small></label>
    <i class="pk-sep"></i><div class="pk-list" id="obPickList">${obListHTML(id, '')}</div>
    ${set.name ? `<i class="pk-sep"></i>${pickRow('arrowRight', `Open ${set.name}`, `orbGroup:${id}`)}` : ''}</div>`;
  fadeEdges($('#obPickList'));
  $('#obPick').focus();
};
document.addEventListener('input', (event) => { if (event.target.id !== 'obPick') return; const list = $('#obPickList'); list.innerHTML = obListHTML(event.target.dataset.set, event.target.value); list.scrollTop = 0; fadeEdges(list); });
/* In the field, the arrows go down and up the rows, and Enter opens the one they chose, or the first. */
document.addEventListener('keydown', (event) => {
  if (event.target.id !== 'obPick' || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
  event.preventDefault(); event.stopPropagation();
  const rows = [...document.querySelectorAll('#obPickList .pk-row')], at = rows.findIndex((b) => b.classList.contains('on'));
  if (!rows.length) return;
  if (event.key === 'Enter') { rows[Math.max(0, at)].click(); return; }
  const next = at < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)));
  rows.forEach((b, n) => b.classList.toggle('on', n === next));
  rows[next].scrollIntoView({ block: 'nearest' });
}, true);

/* "Many projects" is also many actions in one project and many goals in another, to see how each holds. */
function obMuch() {
  const more = [['screens', 'Screenshots', 'Which screenshots go on the store page?', ['The five from the tour', 'Only the first three']], ['notes', 'Release notes', 'Are these release notes right for the first build?', ['Send them', 'Shorten them']],
    ['testers', 'Tester list', 'Who gets the first build?', ['The twelve on the list', 'Family only, first']], ['privacy', 'Privacy labels', 'Do these privacy labels match what the app collects?', ['Yes, file them', 'Recordings are missing']],
    ['rating', 'Age rating', 'Which age rating should Banter ask for?', ['4+', '12+']], ['storename', 'Store name', 'Keep “Banter” as the store name?', ['Keep it', 'Add a subtitle']], ['crash', 'Crash on launch', 'Merge the fix for the crash on launch?', ['Merge #31', 'Ask for changes']]];
  more.forEach(([id, name, ask, opts], n) => {
    ITEMS.push({ id, p: 'banter', g: 'testflight', t: null, kind: id === 'crash' ? 'review' : 'question', age: `${n + 1}h`, rank: 8 + n, ask, line: 'The store asks this before the first build can reach testers.', ev: [], opts: opts.map((label, k) => ({ label, hint: k ? 'The thread will ask again with what it finds.' : 'The thread goes on with it.', does: 'Answered', rec: k === 0, primary: k === 0 })) });
    OB_NAMES.builder[id] = [name, lowFirst(ask.replace(/\?$/, ''))];
  });
  const y = proj('loftline'), base = y && y.goals[0];
  if (base) ['Glass and mirrors', 'Furniture and culling', 'Night lighting', 'Room cap', 'Vendor pack', 'Harness and demo', 'Docs for the viewer'].forEach((name, n) => y.goals.push({ id: `more-${n}`, name, repo: base.repo, loop: { ...base.loop }, criteria: base.criteria.slice(0, 3 + (n % 3)).map((c, k) => ({ text: c.text, done: k < 1 + (n % 3) })) }));
}
/* And one cluster of ninety-six projects: a few at work, two that ask. */
function obCrowd() {
  const firms = ['Atlas', 'Birch', 'Cobalt', 'Dune', 'Ember', 'Fjord', 'Garnet', 'Harbor', 'Indigo', 'Juniper', 'Kestrel', 'Lumen', 'Marlow', 'Nimbus', 'Orchard', 'Pivot', 'Quarry', 'Rowan', 'Summit', 'Tandem', 'Umber', 'Vantage', 'Willow', 'Zephyr'], kinds = ['site', 'shop', 'app', 'docs'];
  const colours = ['#f472b6', '#60a5fa', '#34d399', '#fbbf24', '#a78bfa', '#fb7185', '#2dd4bf', '#38bdf8'];
  kinds.forEach((kind, k) => firms.forEach((firm, f) => {
    const n = k * firms.length + f, id = `client-${n}`, name = `${firm.toLowerCase()}-${kind}`, live = n % 11 === 5, ago = live ? `${(n % 7) + 2}m` : n % 3 ? `${(n % 20) + 2}h` : `${(n % 5) + 1}d`;
    CONVO[id] = [];
    P.push({ id, name, mono: firm.slice(0, 2).toUpperCase(), color: colours[n % colours.length], kind: 'code', ago, quiet: false, repos: [{ id: name, name }], machines: ['pc'], connections: ['github'], goals: [], threads: live ? [{ id: 'run', title: `Update ${name} for the new release`, st: 'working', elapsed: 3 + (n % 9), steps: ['Read the change log', 'Apply the update', 'Run the tests'], g: null, ago }] : [] });
  }));
  [['client-28', 'deploy-ember', 'Deploy window', 'Deploy ember-shop tonight or wait for Monday?', ['Tonight', 'Monday morning']], ['client-71', 'dns-zephyr', 'DNS change', 'Move zephyr-app to the new DNS provider?', ['Move it', 'Keep the old one']]].forEach(([p, id, name, ask, opts], n) => {
    ITEMS.push({ id, p, g: null, t: null, kind: 'question', age: `${n + 2}h`, rank: 30 + n, ask, line: 'The thread stopped here and waits for your call.', ev: [], opts: opts.map((label, k) => ({ label, hint: k ? 'The thread will leave it as it is.' : 'The thread goes on with it.', does: 'Answered', rec: k === 0, primary: k === 0 })) });
    OB_NAMES.builder[id] = [name, lowFirst(ask.replace(/\?$/, ''))];
  });
}
const addManyBeforeOrbit = addManyProjects;
addManyProjects = () => { addManyBeforeOrbit(); obMuch(); obCrowd(); };
const resetBeforeOrbit = A.resetAll;
A.resetAll = () => { [PLACES, ORDERS, SETS].forEach((kept) => Object.keys(kept).forEach((k) => delete kept[k])); placesSave(); setsSave(); resetBeforeOrbit(); };

/* The mock-up's own guide gains its first entry. */
TOUR.unshift(['Orbit', 'The view this mock-up opens on. Every project rides an orbit round an empty centre. Take a project by its circle and carry it anywhere: it goes from orbit to orbit of a fine grid and stays on the one you leave it on; only the orbits that something rides are drawn. Where two things would lie over each other, the one placed earlier steps aside. Leave a project on another and the two are a cluster: they ride one orbit, and the piece of it between them is drawn whole, under the cluster’s name. Press that name to go nearer, take it to carry the cluster. A cluster shows four places at most: when it holds more, the last is a mark that counts the rest (try Many projects); press it for the list of them all, with a field to find one by name. The button with three sliders, top right, chooses the layout: Free, Needs you first, or In order. Press a project’s name, or anything of it, or just beside it: it comes into focus: the whole picture goes toward it as one piece, it grows and names its actions, the others of its cluster keep their size and the rest step back and fade; press the empty page to let go. Press a project’s circle to open it: the picture grows past the page, and the project shows its goals and what it asks. Press a goal to see its checks, an action to answer it; Escape, or Echo at the top left, goes back; arriving at the orbits, nothing is in focus. On an action, 1, 2 or 3 answers. Hold Space to talk. V, or the cross at the top right, shows the same place in the dashboard, and F fills the screen.']);
