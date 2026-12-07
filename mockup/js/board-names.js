/* A board's name where the boards are named, in both views. While its board is edited, it is a field: what is
   written there is the board's name once the field is left, or on Enter. */
function boardNameHTML(scope, id, name, on, act) {
  if (on && S.edit) return `<form class="bname" data-form="boardName" data-v="${esc(name)}"><input value="${esc(name)}" data-scope="${scope}" data-board="${id}" size="1" maxlength="32" autocomplete="off" spellcheck="false" aria-label="Name of the board" data-tip="Rename the board"></form>`;
  return `<button class="${on ? 'on' : ''}" data-a="${act}" data-n="${esc(name)}"><span>${esc(name)}</span></button>`;
}
/* Making a board asks for its name first. */
Object.assign(A, {
  newBoard: () => {
    const scope = scopeNow();
    closeOverlays();
    dialog(`<h2>New board</h2><p>A page of widgets for ${scope === 'home' ? 'home' : esc(proj(scope).name)}. You add its widgets once it is made.</p><form data-form="board"><div class="d-input">${ic('grid')}<input id="boardName" placeholder="Its name, such as Releases" maxlength="32" autocomplete="off" aria-label="Name of the board"></div><div class="wiz-foot"><button type="button" class="btn ghost" data-a="closeOverlays">Cancel</button><span class="grow"></span><button class="btn primary" disabled>Create</button></div></form>`);
  },
});
document.addEventListener('submit', (event) => {
  const form = event.target, kind = form.dataset ? form.dataset.form : '';
  if (kind !== 'board' && kind !== 'boardName') return;
  event.preventDefault();
  if (kind === 'boardName') { $('input', form).blur(); return; }
  const name = $('#boardName').value.trim(), scope = scopeNow();
  if (!name) return;
  const id = `b${uid += 1}`;
  boardsOf(scope).push([id, name]);
  closeOverlays();
  if (S.view === 'orbit') Object.assign(S, { face: 'board', edit: false });
  A.board(null, id);
}, true);
document.addEventListener('input', (event) => {
  const field = event.target;
  if (field.id === 'boardName') $('button.primary', field.closest('form')).disabled = !field.value.trim();
  /* The field is as wide as what is written in it: its form keeps a copy to measure. */
  if (field.matches && field.matches('.bname input')) field.closest('form').dataset.v = field.value;
});
document.addEventListener('change', (event) => {
  const field = event.target;
  if (!(field.matches && field.matches('.bname input'))) return;
  const board = boardsOf(field.dataset.scope).find(([id]) => id === field.dataset.board), name = field.value.trim();
  if (board && name) board[1] = name;
  render();
});
