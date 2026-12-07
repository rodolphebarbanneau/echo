/* ── What the address asks for, read before the first drawing rewrites it. `embed` leaves the mock-up's own bar
      out, as the phone's frame and the checks want; `do` names a preset to run once the page is drawn. ── */
const LAUNCH = new URLSearchParams(location.hash.slice(1));
if (LAUNCH.get('embed')) document.documentElement.classList.add('embed');
