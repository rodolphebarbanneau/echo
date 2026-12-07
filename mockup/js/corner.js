/* ── Your mark lies at the window's top-right corner, outside the pages, so it stays put whether the
      conversation is open or not. ── */
const renderBeforeCorner = render;
render = () => {
  renderBeforeCorner();
  let node = $('#corner');
  if (!node) { node = document.createElement('div'); node.id = 'corner'; $('#stage').append(node); }
  setHTML(node, avatar('corner'));
};
