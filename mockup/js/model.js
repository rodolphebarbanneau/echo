/* Readings of the world that several pages share. */
const SYSTEM = { id: 'system', name: 'Accounts', mono: 'AC', color: '#f59e0b', kind: 'system', goals: [], threads: [], repos: [], machines: ['pc'], connections: [] };
const proj = (id) => (id === 'system' ? SYSTEM : id === 'loose' ? NO_PROJECT : P.find((p) => p.id === id));
const threadOf = (p, id) => (p ? p.threads.find((t) => t.id === id) : LOOSE.find((t) => t.id === id));
const goalOf = (p, id) => (p ? p.goals.find((g) => g.id === id) : null);
const itemOf = (id) => ITEMS.find((i) => i.id === id);
const mono = (p, cls = '') => `<span class="mono pmk ${cls}" style="--c:${typeof obColor === 'function' ? obColor(p) : p.color}">${typeof pmSign === 'function' ? pmSign(p) : p.mono}</span>`;
const scopeNow = () => (S.v === 'fleet' || S.p === 'loose' ? 'home' : S.p || 'home');
const isRoot = () => S.v === 'home' || S.v === 'project';
const inScope = (scope) => (x) => scope === 'home' || x.p === scope;

/* What a person is asked to do, in one word, with its colour and icon. */
const KIND = {
  review: { label: 'Review', tone: 'emerald', icon: 'circleCheck' },
  question: { label: 'Question', tone: 'indigo', icon: 'question' },
  approve: { label: 'Approve', tone: 'amber', icon: 'shield' },
  stopped: { label: 'Stopped', tone: 'red', icon: 'alert' },
  plan: { label: 'Plan', tone: 'violet', icon: 'listChecks' },
};
const kindTag = (kind, text) => { const k = KIND[kind]; return `<span class="kind t-${k.tone}">${ic(k.icon)}${text || k.label}</span>`; };

const openItems = (scope = 'home') => ITEMS.filter((i) => !i.done && !i.hidden && !i.snoozed).filter(inScope(scope)).sort((a, b) => a.rank - b.rank);
const snoozedItems = (scope = 'home') => ITEMS.filter((i) => !i.done && !i.hidden && i.snoozed).filter(inScope(scope));
const itemFor = (p, t) => ITEMS.find((i) => !i.done && !i.hidden && !i.snoozed && i.p === p.id && i.t === t.id);
const paused = () => S.scenario === 'limit';
const working = (scope = 'home') => P.filter((p) => scope === 'home' || p.id === scope).flatMap((p) => p.threads.filter((t) => t.st === 'working').map((t) => ({ p, t })));
const waiting = (scope = 'home') => P.filter((p) => scope === 'home' || p.id === scope).flatMap((p) => p.threads.filter((t) => t.st === 'waiting').map((t) => ({ p, t })));
const landed = (scope = 'home') => LANDED.filter(inScope(scope));
const decided = (scope = 'home') => DECIDED.filter(inScope(scope));
const doneOf = (g) => g.criteria.filter((c) => c.done).length;
const leadGoal = (p) => p.goals.find((g) => !g.standing && doneOf(g) < g.criteria.length && !g.waits) || p.goals[0] || null;
const modelMark = (t) => (t.model === 'Codex' ? codexMark : claudeMark);

/* The state of a thread, as one icon and one word. What T3 Code reports, read once for every place that shows it. */
function threadState(t) {
  if (t.st === 'working') return paused() ? { key: 'paused', tone: 't-amber', icon: ic('pause'), label: 'Paused' } : { key: 'working', tone: 't-sky', icon: ic('loader', 'spin'), label: 'Working' };
  if (t.st === 'waiting') return { key: 'waiting', tone: 't-muted', icon: ic('clock'), label: 'Waits' };
  if (t.st === 'failed') return { key: 'failed', tone: 't-red', icon: ic('alert'), label: 'Stopped' };
  if (t.landed || t.st === 'done') return { key: 'done', tone: 't-muted', icon: ic('check'), label: t.landed || 'Done' };
  return { key: 'idle', tone: 't-muted', icon: ic('circle'), label: 'Idle' };
}

/* The step a working thread is on. It moves on a clock so the page is alive without any reload. */
let tick = 0;
const stepOf = (t) => (t.steps ? t.steps[(tick + t.title.length) % t.steps.length] : 'Working');
const elapsedOf = (t) => { const m = (t.elapsed || 1) + Math.floor(tick / 6); return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`; };

/* The sentence at the top of Today, said from what is really there. */
function briefLine(scope) {
  const n = openItems(scope).length;
  const l = landed(scope).length;
  const w = working(scope).length;
  const first = n ? `${NUMBERS[n] || `${n} things`} ${n === 1 ? 'waits' : 'wait'} on you.` : 'Nothing waits on you.';
  const second = paused() ? 'Every thread is paused until 19:00.' : (l ? `${l} landed since ${NOW.since}.` : (w ? `${word(w, 'thread')} still working.` : 'Nothing is running.'));
  return [first, second];
}
