/* Every scene of the orbit view in the world of the address, one after the other: scenes.page.js opens each
   project, goal and action, answers every action, and says where a name lies over another or leaves the page.
   It can take minutes, so it is started and its result is asked for every second. */
import { readFileSync } from 'node:fs';
export default async (page) => {
  await page.still();
  const script = readFileSync(new URL('./scenes.page.js', import.meta.url), 'utf8');
  await page.eval(`(window.__out = undefined, (async () => { ${script} })().then((v) => { window.__out = { v }; }, (e) => { window.__out = { v: 'THROWN ' + e.message + ' ' + (e.stack || '') }; }), 1)`);
  for (let n = 0; n < 1500; n += 1) {
    await page.sleep(1000);
    const got = await page.eval('window.__out ? JSON.stringify(window.__out.v) : null');
    if (got) { const out = JSON.parse(got); return typeof out === 'string' ? out : { checks: out.scenes, bad: out.bad }; }
  }
  return 'no result in 25 minutes';
};
