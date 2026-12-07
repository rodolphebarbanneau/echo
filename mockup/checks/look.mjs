/* One picture of the page as it opens at the address, in shots/, to look at it. RUN, when given, is an expression
   run in the page first.

     node checks/browser.mjs checks/look.mjs "demo=music&v=home&embed=1" 390 844 */
export default async (page) => {
  await page.sleep(1200);
  if (process.env.RUN) { await page.eval(`(async () => { ${process.env.RUN} })()`); await page.sleep(900); }
  return page.shot('page');
};
