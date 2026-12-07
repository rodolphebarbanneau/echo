/* Each demo has threads with no project that are at work or waiting, beside those already done. */
{
  const at = { model: 'Haiku 5.5', acct: 'agent', machine: 'pluto' };
  const more = {
    builder: [{ id: 'domain', title: 'Find who owns the short domain for Lantern', st: 'waiting', waits: 'Waits for the registrar to answer', ago: '1h' }],
    studio: [{ id: 'venue', title: 'Three venues for the January offsite', st: 'working', elapsed: 4, ago: 'now', steps: ['List venues within an hour of the office', 'Check which are free in January', 'Compare the day rates'] }, { id: 'lease', title: 'Read the new office lease', st: 'waiting', waits: 'Waits for the landlord’s annex', ago: '2h' }],
    home: [{ id: 'plumber', title: 'Find a plumber for the upstairs leak', st: 'working', elapsed: 6, ago: 'now', steps: ['List plumbers within ten kilometres', 'Read what their customers say', 'Ask three for a quote'] }, { id: 'gift', title: 'Ideas for a tenth birthday', st: 'waiting', waits: 'Waits for the shop to confirm stock', ago: '3h' }],
    music: [{ id: 'strings', title: 'Compare three sets of strings', st: 'working', elapsed: 3, ago: 'now', steps: ['Read the makers’ sheets', 'Find what players say after a month', 'Work out the cost per set'] }],
  };
  if ((LAUNCH.get('scenario') || 'day') !== 'first') LOOSE.unshift(...(more[S.demo] || []).map((t) => ({ ...at, ...t })));
}

/* As in T3 Code, a thread started with no project belongs to a project of its own, shown as "No project". It has no
   folder, no goal, no board and no orchestrator of its own: Echo answers for it. It is at work while one of its
   threads works, waits or failed, idle while it only keeps threads that are over, and gone when it keeps none. */
const NO_PROJECT = {
  id: 'loose', name: 'No project', mono: '–', color: '#9aa0a6', kind: 'scratch', goals: [], repos: [], machines: ['pc'], connections: [],
  get threads() { return LOOSE; },
  get open() { return LOOSE.filter((t) => !t.landed && !t.snoozed); },
  get quiet() { return !this.open.some((t) => ['working', 'waiting', 'failed'].includes(t.st)); },
  get settled() { return !this.open.length; },
  get ago() { return (this.open[0] || {}).ago || ''; },
};
