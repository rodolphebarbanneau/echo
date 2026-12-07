/* The page as it opens at the address: it is on the page the address asks for, that page is drawn, and nothing was
   thrown while the files loaded (the runner counts what the page throws). */
export default async (page) => {
  await page.sleep(1200);
  const seen = JSON.parse(await page.eval(`(() => {
    const node = document.querySelector(S.device === 'phone' ? '#phone iframe' : S.view === 'brand' ? '#brand' : S.view === 'orbit' ? '#orbit' : '#main');
    return JSON.stringify({ asked: LAUNCH.get('v'), v: S.v, drawn: !!node && node.getClientRects().length > 0 && (node.tagName === 'IFRAME' || node.childElementCount > 0) });
  })()`));
  return [
    `${!seen.asked || seen.asked === seen.v ? 'ok' : 'NO'} the page opens on what the address asks: ${seen.asked || 'nothing asked'}, and it is on ${seen.v}`,
    `${seen.drawn ? 'ok' : 'NO'} the page is drawn`,
  ];
};
