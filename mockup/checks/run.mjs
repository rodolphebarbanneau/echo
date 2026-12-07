/* Runs the checks of the mock-up, three browsers at a time, and says what failed.

     node checks/run.mjs            every check
     node checks/run.mjs carry      the named ones: scripted, carry, clusters, sizes, scenes, survey, opens */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from './browser.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ORBIT = 'demo=builder&v=home&embed=1', DASHBOARD = 'demo=builder&view=detail&v=home&embed=1';
const WORLDS = ['demo=builder', 'demo=studio', 'demo=home', 'demo=music', 'scenario=many', 'scenario=night', 'scenario=limit', 'scenario=clear', 'scenario=first'];
const WIDE = [1680, 1000], TABLET = [768, 1024], PHONE = [390, 844];
/* Each run: the check's file, the address, the size. */
const CHECKS = {
  scripted: [['scripted', 'demo=home&v=home&still=1', WIDE]],
  carry: [['carry', ORBIT, WIDE]],
  clusters: [['clusters', ORBIT, WIDE], ['clusters', `${ORBIT}&scenario=many`, WIDE]],
  sizes: [['sizes', ORBIT, WIDE], ['sizes', ORBIT, PHONE]],
  scenes: [WIDE, TABLET, PHONE].flatMap((size) => WORLDS.map((world) => ['scenes', `still=1&v=home&${world}`, size])),
  survey: [['survey', DASHBOARD, PHONE], ['survey', DASHBOARD, TABLET]],
  opens: ['v=item&p=books&key=i:vat', 'view=detail&v=item&p=banter&key=i:tf', 'v=project&p=loftline', 'v=goal&p=loftline&g=viewer', 'view=detail&v=thread&p=loftline&t=fix-rest', 'view=detail&v=goal&p=banter&g=testflight',
    'view=detail&v=fleet', 'view=brand', 'device=phone&v=home'].map((at) => ['opens', `demo=builder&embed=1&${at}`, WIDE]),
};

/* A check returns its lines, each starting with "ok" when it passed, or how many it made and those that failed. */
function tally({ out, errors }) {
  const lines = typeof out === 'string' ? [out] : Array.isArray(out) ? out : null;
  const made = lines ? lines.length : out.checks, bad = lines ? lines.filter((line) => !line.startsWith('ok')) : out.bad;
  return { made, bad: [...bad, ...errors.map((error) => `the page threw: ${error}`)] };
}

const asked = process.argv.slice(2), unknown = asked.filter((name) => !CHECKS[name]);
if (unknown.length) { console.error(`no check is called ${unknown.join(', ')}: there are ${Object.keys(CHECKS).join(', ')}`); process.exit(2); }
let failed = 0;
/* A browser that stops answering was starved by the others: its run is made once more. */
async function once(check, address, width, height, again = true) {
  const result = await run(join(HERE, `${check}.mjs`), address, width, height);
  return again && typeof result.out === 'string' && result.out.includes('no answer in') ? once(check, address, width, height, false) : result;
}
/* One check after the other, so that those made with a real hand never share the machine with the long sweeps. */
for (const name of asked.length ? asked : Object.keys(CHECKS)) {
  const runs = [...CHECKS[name]];
  const worker = async () => {
    while (runs.length) {
      const [check, address, [width, height]] = runs.shift();
      const { made, bad } = tally(await once(check, address, width, height));
      failed += bad.length;
      console.log(`${bad.length ? 'FAIL' : 'ok  '} ${check} ${width}x${height} ${address}: ${made} checks${bad.length ? `, ${bad.length} failed` : ''}`);
      bad.forEach((line) => console.log(`       ${line}`));
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
