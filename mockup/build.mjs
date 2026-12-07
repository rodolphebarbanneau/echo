/* Writes the mock-up as one page that needs no other file, to send or to open anywhere: dist/echo-mockup.html.
   index.html names every style sheet and script in order; each is put in the page in its place, the font and the
   tab's icon with them.

     node build.mjs */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const file = (path) => new URL(path, import.meta.url);
const text = (path) => readFileSync(file(path), 'utf8').trim();
const names = (tags, attribute) => [...tags.matchAll(new RegExp(`${attribute}="([^"]+)"`, 'g'))].map(([, path]) => path);
const font = (all, path) => `url(data:font/woff2;base64,${readFileSync(file(path)).toString('base64')})`;

const page = text('index.html')
  .replace(/(<link rel="icon"[^>]* href=")([^"]+)(">)/, (all, before, path, after) => `${before}data:image/svg+xml,${encodeURIComponent(text(path))}${after}`)
  .replace(/(?:<link rel="stylesheet" href="[^"]+">\n)+/, (tags) => `<style>\n${names(tags, 'href').map((path) => text(path).replace(/url\(\.\.\/(fonts\/[^)]+)\)/g, font)).join('\n\n')}\n</style>\n`)
  .replace(/(?:<script src="[^"]+"><\/script>\n)+/, (tags) => `<script>\n${names(tags, 'src').map(text).join('\n\n')}\n</script>\n`);
if (/<link rel="stylesheet"|<script src=|url\(\.\.\//.test(page)) throw new Error('something of index.html was not put in the page');

mkdirSync(file('dist/'), { recursive: true });
writeFileSync(file('dist/echo-mockup.html'), `${page}\n`);
console.log(`dist/echo-mockup.html, ${Math.round(page.length / 1024)} KB`);
