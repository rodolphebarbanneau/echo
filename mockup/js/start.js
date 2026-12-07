/* ── Start, once every part is loaded. With no page in the address, open as the app would: on the first thing that
      waits, or on Today after a night away, when there is more to catch up on than to answer. ── */
const asked = readHash();
applyScenario();
if (innerWidth < 1240) S.sideOpen = false;
if (!asked) Object.assign(S, { v: 'home', tab: 'board', board: 'today' });
checkRoute();
render();

/* The mock-up's guide opens by itself on the first visit, when no page was asked for. */
(() => {
  let seen = true;
  try { seen = localStorage.getItem('echo-mockup-guide') === '1'; localStorage.setItem('echo-mockup-guide', '1'); } catch { seen = false; }
  if (!asked && !seen) setTimeout(tourDialog, 300);
})();
