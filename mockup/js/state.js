/* Echo mock-up: state and the small helpers every page shares. */
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const rich = (text) => esc(text).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`(.+?)`/g, '<code>$1</code>');
const word = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const NUMBERS = ['Nothing', 'One thing', 'Two things', 'Three things', 'Four things', 'Five things', 'Six things', 'Seven things', 'Eight things', 'Nine things', 'Ten things'];
const COUNT = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const countWord = (n, one, many = `${one}s`) => `${COUNT[n] || n} ${n === 1 ? one : many}`;
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
let uid = 100;

/* Writing the same markup again would restart its animations and lose what is typed in it. */
const shown = new WeakMap();
function setHTML(node, html) {
  if (!node || shown.get(node) === html) return false;
  node.innerHTML = html;
  shown.set(node, html);
  return true;
}

/* What is on screen. `v` is the page; `p` is the project whose list the sidebar shows (none at Home);
   `key` names the entry open in the stage: i:<item>, l:<landed>, d:<decided>. */
const S = {
  v: 'home', p: null, t: null, g: null, key: null, tab: 'today', board: 'day', sub: 'machines',
  device: 'desktop', theme: 'dark', scenario: 'day',
  open: { quiet: false }, sideOpen: true, sideTab: null, drawer: false, edit: false, wizard: null, connect: null,
  talk: 'idle',
};
