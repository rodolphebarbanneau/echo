/* The scripted checks: scripted.page.js runs inside the page, where a script can read every size and call every
   action. Address: demo=home&v=home&still=1. */
import { readFileSync } from 'node:fs';
export default async (page) => {
  await page.still();
  const script = readFileSync(new URL('./scripted.page.js', import.meta.url), 'utf8');
  const lines = (await page.eval(`(async () => { ${script} })()`)).filter((line) => !line.startsWith('NOTE'));
  return { checks: lines.length, bad: lines.filter((line) => !line.startsWith('PASS')) };
};
