/* Every composer takes files, as T3 Code's does: from its Attach button, dropped on it, or pasted into it. They
   wait over the text as chips, an image with its picture, and leave with the message. One list for each composer,
   by the name of its field. */
const ATT = { prompt: [], tprompt: [] }, ATT_MOST = 8;
const attSize = (n) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} kB`);
function attAdd(id, files) {
  const list = ATT[id] || (ATT[id] = []);
  [...files].slice(0, ATT_MOST - list.length).forEach((f) => {
    const image = /^image\//.test(f.type || '');
    list.push({ name: f.name || 'Pasted image', kind: image ? 'image' : 'file', size: f.size || 0, url: f.url || (image && f instanceof Blob ? URL.createObjectURL(f) : '') });
  });
  attSync();
}
const attChip = (a, n, id) => `<span class="att-chip ${a.kind}">${a.kind === 'image' && a.url ? `<img src="${a.url}" alt="">` : ic('file')}<span><b class="trunc">${esc(a.name)}</b>${a.size ? `<small>${attSize(a.size)}</small>` : ''}</span>${id ? `<button type="button" data-a="detach:${id}:${n}" aria-label="Remove ${esc(a.name)}">${ic('x')}</button>` : ''}</span>`;
const attShown = (files) => `<div class="cv-files">${files.map((a) => attChip(a, 0, '')).join('')}</div>`;
/* The chips are written into the composer as it stands, so what is being typed there is never drawn again. */
function attSync() {
  $$('.comp-att').forEach((strip) => {
    const list = ATT[strip.dataset.for] || [], html = list.map((a, n) => attChip(a, n, strip.dataset.for)).join('');
    if (strip.innerHTML !== html) strip.innerHTML = html;
    const comp = strip.closest('.comp'), send = comp && $('.send', comp), field = comp && $('textarea', comp);
    if (send && !send.classList.contains('stop')) send.classList.toggle('ready', !!(field && field.value.trim()));
  });
}
Object.assign(A, {
  attach: (el) => {
    const field = $('textarea', el.closest('.comp')), pick = document.createElement('input');
    pick.type = 'file'; pick.multiple = true;
    pick.addEventListener('change', () => { attAdd(field.id, pick.files); field.focus(); });
    pick.click();
  },
  detach: (el, id, n) => { (ATT[id] || []).splice(+n, 1); attSync(); },
});
const attOver = (event) => { const comp = event.target.closest && event.target.closest('.comp'); return comp && event.dataTransfer && [...event.dataTransfer.types].includes('Files') ? comp : null; };
document.addEventListener('dragover', (event) => {
  const comp = attOver(event);
  $$('.comp.drop').forEach((c) => { if (c !== comp) c.classList.remove('drop'); });
  if (comp) { event.preventDefault(); comp.classList.add('drop'); }
});
document.addEventListener('dragleave', (event) => { const comp = event.target.closest && event.target.closest('.comp'); if (comp && !comp.contains(event.relatedTarget)) comp.classList.remove('drop'); });
document.addEventListener('drop', (event) => {
  const comp = attOver(event);
  $$('.comp.drop').forEach((c) => c.classList.remove('drop'));
  if (!comp) return;
  event.preventDefault();
  const field = $('textarea', comp);
  attAdd(field.id, event.dataTransfer.files);
  field.focus();
});
document.addEventListener('paste', (event) => {
  const field = event.target.matches && event.target.matches('textarea.prompt') ? event.target : null, files = field && event.clipboardData ? [...event.clipboardData.files] : [];
  if (files.length) { event.preventDefault(); attAdd(field.id, files); }
});
/* Files leave with the words they came with, and show over them in the conversation. */
const sendBeforeFiles = sendMessage;
sendMessage = (input) => {
  const list = input ? ATT[input.id] || [] : [];
  if (!list.length || !input.value.trim()) { sendBeforeFiles(input); return; }
  const files = list.splice(0), log = input.id === 'prompt' ? convoOf(scopeNow()) : null, at = log ? log.length : 0;
  sendBeforeFiles(input);
  if (log && log[at] && log[at].r === 'user') log[at].files = files;
  render();
};
const renderBeforeFiles = render;
render = () => { renderBeforeFiles(); attSync(); };
