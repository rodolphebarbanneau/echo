/* ── Other demos. The same product with other work in it: a small company, a home, a musician. The
      builder's world stays the default. A demo replaces the world before the first drawing; the pages are the
      same ones. ── */
const WHO = { name: 'Alex', initial: 'A', login: 'alex', t3: true,
  accountLog: [['15:48', 'claude-two reached its session limit. One thread moved to claude-one; two helpers stopped.'], ['14:00', 'A new session started on claude-two and claude-one.'], ['09:12', 'Three fix threads started on claude-one.']] };
const DEMO_NAMES = [['builder', 'Builder'], ['studio', 'Small company'], ['home', 'Home and family'], ['music', 'Musician']];

/* What a demo's widgets are made of: the same lists, figures and charts as the builder's. */
const dWl = (rows) => `<ul class="wl">${rows.map(([title, sub, st, label, age]) => `<li><span class="wl-main"><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>${st ? stRow(st, label) : ''}${age ? `<em>${age}</em>` : ''}</li>`).join('')}</ul>`;
const dStat = (big, note, kv = [], after = '') => `<div class="stat"><b>${big}</b><span>${note}</span></div>${kv.length ? `<ul class="kv">${kv.map(([k, v]) => `<li><span>${k}</span><b>${v}</b></li>`).join('')}</ul>` : ''}${after}`;
const dCal = (rows) => `<ul class="cal">${rows.map(([time, what, sub, cls]) => (cls === 'now' ? `<li class="nowline"><time>${NOW.time}</time><span>Now</span></li>` : `<li class="${cls || ''}"><time>${time}</time><span>${esc(what)}</span>${sub ? `<small>${esc(sub)}</small>` : ''}</li>`)).join('')}</ul>`;
const dDates = (rows) => `<ul class="dates">${rows.map(([when, what, sub, soon]) => `<li><time class="${soon ? 'soon' : ''}">${when}</time><span><b>${esc(what)}</b><small>${esc(sub)}</small></span></li>`).join('')}</ul>`;
const DAYS30 = Array.from({ length: 30 }, (_, n) => `${n < 7 ? n + 25 : n - 6} ${n < 7 ? 'Oct' : 'Nov'}`);
const dChart = (big, note, values, unit) => `<div class="stat row"><b>${big}</b><span>${note}</span></div><div class="chart">${lineChart(values, { unit, labels: DAYS30 })}</div><div class="axis"><span>25 Oct</span><span>8 Nov</span><span>Today</span></div>`;
const dTh = (id, g, title, st, kindLabel, file, more = {}) => ({ id, g, title, st, kindLabel, file, model: 'Haiku 5.5', acct: 'agent', machine: 'pluto', ago: '1h', kids: [], ...more });
const dPr = (id, name, mono, color, folder, connections, goals, threads, more = {}) => ({ id, name, mono, color, kind: 'life', ago: '1h', folder, repos: [], machines: ['pluto'], connections, goals, threads, ...more });
const dSend = (n) => ({ label: `Send all ${COUNT[n].toLowerCase()}`, hint: 'Your answers go back to the thread together.', does: 'Sent', rec: true, primary: true, reply: true });
const dMachines = (laptop, always, where, via) => [
  { id: 'pc', name: laptop, os: 'macOS 15', icon: 'monitor', state: 'online', via: 'This computer', t3: '0.1.11', always: false, signed: { ai: true, agent: true, codex: false }, repos: [0, 0], free: '212 GB free of 494', secrets: [0, 0], note: 'Sleeps when the lid closes: long runs stop with it.' },
  { id: 'pluto', name: always, os: where, icon: 'server', state: 'online', via, t3: '0.1.10', always: true, update: '0.1.11', signed: { ai: true, agent: true, codex: false }, repos: [0, 0], free: '148 GB free of 240', secrets: [0, 0], note: 'Always on. Loops and long runs happen here.' }];
const dAccounts = (a, planA, usedA, b, planB, usedB) => [
  { id: 'ai', name: a, provider: 'claude', plan: planA, session: usedA, week: 37, resets: '19:00', weekResets: 'Thursday' },
  { id: 'agent', name: b, provider: 'claude', plan: planB, session: usedB, week: 12, resets: '21:30', weekResets: 'Monday' },
  { id: 'codex', name: 'Codex', provider: 'codex', plan: 'Not signed in', session: 0, week: 0, out: true }];
const dConn = (id, name, icon, account, read, write, more = {}) => ({ id, name, icon, by: 'Official', account, read, write, tools: 8, state: 'ok', ...more });
const D_MAIL = dConn('mail', 'Mail', 'mail', 'Your mailbox', 'Read and search mail', 'Draft, send, move, label', { tools: 14 });
const D_CAL = dConn('calendar', 'Calendar', 'calendar', 'Your calendars', 'Read events and free time', 'Create and change events', { tools: 9 });
const D_DRIVE = dConn('drive', 'Files', 'folder', 'Your cloud folder', 'Read and search files', 'Create and replace files', { tools: 11 });
const D_BANK = (account, more = {}) => dConn('bank', 'Bank', 'bank', account, 'Balances and lines', 'Prepare a transfer. Your bank confirms it with you.', { by: 'Open banking', tools: 6, ...more });

Object.assign(ICON_ART, {
  mud: '<rect width="100" height="100" rx="5" fill="#1b2430"/><rect y="58" width="100" height="42" fill="#232f3d"/><path d="M0 58h100" stroke="#3b4a5c" stroke-width="1"/><path d="M12 74c14-5 24 4 38 0s24-5 38 1" fill="none" stroke="#31404f" stroke-width="2"/><path d="M52 70l22-5 4 6-21 6Z" fill="#0f151c"/><path d="M63 67l3-17" stroke="#0f151c" stroke-width="2"/><circle cx="24" cy="50" r="3" fill="#fb923c"/><path d="M24 53v5" stroke="#fb923c" stroke-width="1.5"/>',
  light: '<rect width="100" height="100" rx="5" fill="#0b0b0c"/><path d="M22 34 100 8v42Z" fill="#facc15" opacity=".92"/><rect x="16" y="30" width="8" height="46" fill="#e7e5e4"/><rect x="13" y="26" width="14" height="6" fill="#facc15"/><path d="M0 76h100v24H0Z" fill="#151516"/>',
  table: '<rect width="100" height="100" rx="5" fill="#ece5d6"/><path d="M14 20h72M14 34h72M14 48h72M14 62h72M14 76h72" stroke="#1f2937" stroke-width="1"/><path d="M14 27h18M40 27h10M60 27h18M14 41h10M40 41h18M60 41h10M14 55h18M40 55h10M60 55h18M14 69h10M40 69h18M60 69h10" stroke="#1f2937" stroke-width="3"/><circle cx="80" cy="84" r="5" fill="#2563eb"/>',
});
function coverVisual(id, big = false) {
  return big ? `<div class="iv big">${iconSvg(id, 148)}<div class="iv-homes"><small>In a playlist</small>${homeRow(id, 56, 'dark')}<small>At the smallest size</small>${homeRow(id, 40, 'light')}</div></div>` : `<div class="iv">${iconSvg(id, 96)}<div class="iv-homes">${homeRow(id, 30, 'dark')}</div></div>`;
}

const DEMOS = {
  /* ── A small company: an architecture practice of four ── */
  studio: () => ({
    who: { name: 'Inès', initial: 'I', login: 'ines', t3: false, accountLog: [['14:00', 'A new session started on ines and atelier.'], ['09:12', 'Two threads started on atelier.']] },
    next: [['Tomorrow 07:30', 'Accounting loop'], ['Tomorrow', 'VAT return due'], ['Wed 25 Nov', 'Site meeting, Maison Lefèvre'], ['Fri 27 Nov', 'Insurance quotes end'], ['Mon 30 Nov', 'Payroll']],
    accounts: dAccounts('ines', 'Claude Max', 54, 'atelier', 'Claude Team', 31),
    machines: dMachines('MacBook Pro', 'Mac mini', 'macOS 15, at the office', 'Office network'),
    connections: [D_MAIL, D_CAL, D_DRIVE, D_BANK('Business account ···· 7306, read only', { state: 'error', note: 'Consent ended today' }), dConn('notices', 'Public tenders', 'globe', 'National notices feed', 'Notices and their documents', 'Nothing', { by: 'Community', tools: 4 })],
    projects: [
      dPr('books', 'Accounting', 'AC', '#fb923c', 'Atelier/Accounting', ['bank', 'mail', 'drive'], [
        { id: 'close', name: 'October closed: VAT filed, invoices out, late ones chased', due: 'Tue 24 Nov', loop: { on: true, every: 'every weekday at 07:30', next: 'tomorrow 07:30', last: '07:30' }, criteria: [
          { text: 'Every bank line of October matched to a document', done: true, t: 'match' }, { text: 'October VAT return prepared and re-added by a second agent', done: true, t: 'vat' }, { text: 'VAT return filed and paid', t: 'vat', state: 'you' },
          { text: 'November fee invoices sent', done: true, t: 'invoices' }, { text: 'Invoices more than 15 days late chased', t: 'chase', state: 'working' }] },
        { id: 'payroll', name: 'November payroll: four payslips and the transfers', due: 'Mon 30 Nov', loop: { on: true, every: 'every month on the 25th', next: 'Wed 25 Nov' }, waits: 'Starts on Wednesday', criteria: [{ text: 'Hours and leave read from the timesheets' }, { text: 'Payslips prepared by the payroll service' }, { text: 'Transfers approved' }] }], [
        dTh('vat', 'close', 'October VAT return', 'done', 'Document', 'VAT-2026-10.pdf', { model: 'Opus 5.5', ago: '9m', kids: [{ title: 'Second pass: every box re-added', st: 'done' }] }),
        dTh('chase', 'close', 'Chase invoices more than 15 days late', 'working', 'Mail', '1 reminder', { ago: '3m', elapsed: 3, steps: ['Read the bank lines since 1 November', 'Match payment received: invoice 2026-024', 'Draft the reminder for invoice 2026-027'] }),
        dTh('feed', 'close', 'Read the bank lines of the day', 'failed', 'Sheet', 'Bank feed', { ago: '2h 10m' }),
        dTh('match', 'close', 'Match the bank lines of October', 'done', 'Sheet', 'bank-2026-10.xlsx', { landed: '118 of 118', ago: '7h' }),
        dTh('invoices', 'close', 'November fee invoices', 'done', 'Document', '5 invoices', { landed: '5 sent', ago: '1h 20m' })], { ago: '9m' }),
      dPr('lefevre', 'Maison Lefèvre', 'ML', '#34d399', 'Atelier/Projects/Lefevre', ['drive', 'mail', 'calendar'], [
        { id: 'permit', name: 'Planning permission filed for Maison Lefèvre', due: 'Fri 4 Dec', loop: { on: true, every: 'when a thread ends', last: '17:08' }, criteria: [
          { text: 'Application form filled from the brief', done: true, t: 'form' }, { text: 'Eleven drawings and notices checked against the town’s list', done: true, t: 'pieces' }, { text: 'The neighbour agrees to the shared wall, in writing', by: 'you', proof: 'Their signed letter' }, { text: 'File sent to the town hall', t: 'pieces', state: 'you' }, { text: 'Receipt and case number filed', proof: 'The town hall’s receipt, by post' }] },
        { id: 'minutes', name: 'Site meetings: minutes sent within a day', standing: true, loop: { on: true, every: 'after each meeting', last: 'Thu 19 Nov' }, criteria: [{ text: 'Meeting of 18 November: minutes sent', done: true, t: 'minutes' }] }], [
        dTh('pieces', 'permit', 'Planning file for the town hall', 'done', 'Document', 'PC-Lefevre.pdf', { model: 'Opus 5.5', ago: '34m', kids: [{ title: 'Second check of the floor areas', st: 'done' }] }),
        dTh('quantities', null, 'Take quantities off the drawings', 'working', 'Sheet', 'quantities.xlsx', { ago: '41m', elapsed: 41, steps: ['Read drawing A-102, ground floor', 'Measure the external walls', 'Count the windows by type', 'Fill in the timber frame sheet'] }),
        dTh('form', 'permit', 'Application form from the brief', 'done', 'Document', 'Form.pdf', { landed: 'Done', ago: '6h' }),
        dTh('minutes', 'minutes', 'Minutes of the meeting of 18 November', 'done', 'Mail', 'Minutes', { landed: 'Sent', ago: '4d' })], { ago: '34m' }),
      dPr('company', 'Company', 'CO', '#a78bfa', 'Atelier/Company', ['drive', 'mail'], [
        { id: 'accounts', name: 'Annual accounts approved and filed', due: 'Thu 31 Dec', loop: { on: true, every: 'every Monday at 09:00', next: 'Mon 30 Nov', last: '09:00' }, criteria: [
          { text: 'Balance sheet received from the accountant', done: true, t: 'annual' }, { text: 'Every month of the year closed in Accounting', x: ['books.match', 'books.vat'], state: 'working' }, { text: 'Minutes of the general meeting drafted', t: 'annual', state: 'you' }, { text: 'Accounts signed by both partners', by: 'you', proof: 'The signed pages' }, { text: 'Accounts filed with the registry', proof: 'The registry’s receipt' }] }], [
        dTh('annual', 'accounts', 'General meeting and annual accounts', 'idle', 'Document', 'AG-2026.docx', { model: 'Opus 5.5', ago: '18m' })], { ago: '18m' }),
      dPr('team', 'Team and hiring', 'TH', '#60a5fa', 'Atelier/Team', ['mail', 'calendar', 'drive'], [
        { id: 'hire', name: 'A site manager hired for January', due: 'Fri 18 Dec', loop: { on: true, every: 'every weekday at 09:00', next: 'tomorrow 09:00', last: '09:00' }, criteria: [
          { text: 'Job advert published on three boards', done: true, t: 'advert' }, { text: '23 applications read and ranked', done: true, t: 'ranking' }, { text: 'Three people chosen for an interview', t: 'ranking', state: 'you' }, { text: 'Interviews booked in both partners’ calendars' }] }], [
        dTh('ranking', 'hire', 'Read and rank the applications', 'idle', 'Sheet', 'applications.xlsx', { model: 'Opus 5.5', ago: '1h 05m', kids: [{ title: 'Second read of the top eight', st: 'done' }] }),
        dTh('advert', 'hire', 'Publish the site manager advert', 'done', 'Document', 'Advert', { landed: 'Published', ago: '3h' })], { ago: '1h 05m' }),
      dPr('admin', 'Mail and admin', 'MA', '#38bdf8', 'Atelier/Admin', ['mail', 'calendar', 'drive'], [
        { id: 'replies', name: 'Every mail that needs me is answered the same day', standing: true, loop: { on: true, every: 'every weekday at 08:00', next: 'tomorrow 08:00', last: '08:00' }, criteria: [{ text: 'Today: 64 new mails read, 57 filed', done: true, t: 'morning' }, { text: 'Today: 7 replies drafted and sent', done: true, t: 'morning' }] },
        { id: 'insurance', name: 'Professional insurance renewed before 1 January', due: 'Fri 27 Nov', loop: { on: false }, criteria: [{ text: 'Three quotes asked for and received', done: true, t: 'insurance' }, { text: 'One chosen', t: 'insurance', state: 'you' }, { text: 'Contract signed and filed' }] }], [
        dTh('insurance', 'insurance', 'Three insurance quotes', 'idle', 'Document', '3 quotes', { ago: '2h' }),
        dTh('morning', 'replies', 'Replies of Monday 23 November', 'done', 'Mail', '7 replies', { landed: '7 sent', ago: '9h' })], { ago: '2h' }),
      dPr('tenders', 'Tenders watch', 'TW', '#2dd4bf', 'Atelier/Tenders', ['notices', 'drive'], [
        { id: 'watch', name: 'Every public tender that fits us reaches me the day it is published', standing: true, loop: { on: true, every: 'every day at 07:00', next: 'tomorrow 07:00', last: '07:00' }, criteria: [{ text: 'Today: 212 notices read, 2 kept', done: true, t: 'watch' }] }], [
        dTh('canteen', 'watch', 'School canteen, Saint-Nazaire', 'idle', 'Document', 'Tender notice', { ago: '3h' }),
        dTh('watch', 'watch', 'Tenders of Monday 23 November', 'done', 'Sheet', 'tenders.xlsx', { landed: '2 kept', ago: '10h' })], { ago: '3h' }),
      dPr('morel', 'Villa Morel', 'VM', '#9ca3af', 'Atelier/Projects/Morel', ['drive'], [], [dTh('snag', null, 'Snag list after the roof', 'done', 'Document', 'Snags.pdf', { landed: 'Done', ago: '3d' })], { quiet: true, ago: '3d' }),
      dPr('web', 'Website', 'WE', '#9ca3af', 'Atelier/Website', ['drive'], [], [], { quiet: true, ago: '2w' })],
    loose: [{ id: 'printer', title: 'Compare two large-format printers', st: 'done', model: 'Haiku 5.5', acct: 'agent', machine: 'pluto', ago: '3d' }],
    items: [
      { id: 'vat', p: 'books', g: 'close', t: 'vat', kind: 'approve', age: '9m', due: 'Due tomorrow', rank: 0, ask: 'File the October VAT return and pay €4,180.00?',
        line: 'Prepared from 118 matched bank lines and 9 invoices. A second agent re-added every box and found the same total.', asked: 'Standing goal: close each month by the 24th.',
        checks: [['ok', 'Bank lines', '118 of 118 matched to a document'], ['ok', 'Invoices', '9 of 9 linked to a payment or still open'], ['ok', 'Second pass', 'Every box re-added, same total'], ['warn', 'One guess', 'A €38.50 parking receipt was counted as site travel. It names no site.']],
        ev: [{ type: 'doc', title: 'VAT-2026-10.pdf', sub: 'Return for October 2026, as it will be filed', rows: [['Fees excluding VAT', '31,600.00'], ['VAT collected, 20%', '6,320.00'], ['VAT on purchases', '− 2,140.00'], ['VAT to pay', '4,180.00']] },
          { type: 'pay', from: 'Business account ···· 7306', to: 'Tax office', amount: '€4,180.00', ref: 'VAT-2026-10', when: 'On filing', after: 'Balance after: €52,964.10' }],
        note: 'Echo files the return on the tax site and prepares the payment. Your bank asks you to confirm it on your phone.',
        opts: [{ label: 'File and pay €4,180.00', hint: 'Files today, one day early.', does: 'Filed', primary: true }, { label: 'Fix the parking receipt first', hint: 'Opens the line so you can name the site or drop it.', reply: 'Leave the parking receipt out and prepare the return again.' }, { label: 'Tomorrow morning', hint: 'Comes back at 08:00, the day it is due.', later: true }] },
      { id: 'permit', p: 'lefevre', g: 'permit', t: 'pieces', kind: 'review', age: '34m', blocks: 'The town’s two-month review starts when it is received', rank: 1, ask: 'Send the planning file for Maison Lefèvre to the town hall?',
        line: 'All eleven pieces the town asks for are in the file. A second agent recomputed the floor areas and found the same totals.', asked: 'Put the planning application for the Lefèvre house together.',
        checks: [['ok', 'Pieces', '11 of 11 on the town’s list'], ['ok', 'Floor areas', '142.6 m² created, computed twice'], ['ok', 'Local plan', 'Height, setbacks and roof pitch within zone UB'], ['warn', 'Neighbour', 'The north wall is shared. Their written agreement is not in the file.']],
        ev: [{ type: 'doc', title: 'PC-Lefevre.pdf', sub: 'Planning application, 38 pages', rows: [['Plot', 'AB 214, 612 m²'], ['Floor area created', '142.6 m²'], ['Height at the ridge', '7.9 m, for 9 allowed'], ['Parking', '2 spaces, as required']] }],
        note: 'Echo sends it through the town’s online desk, with your professional account.',
        opts: [{ label: 'Send it today', hint: 'The receipt comes back within the hour.', does: 'Sent', primary: true }, { label: 'Ask the neighbour first', hint: 'Drafts the letter about the shared wall and holds the file.', reply: 'Draft the letter to the neighbour about the shared wall and hold the file.' }, { label: 'Later', hint: 'The file stays ready.', later: true }] },
      { id: 'agm', p: 'company', g: 'accounts', t: 'annual', kind: 'question', age: '18m', rank: 1.5, blocks: 'Holds the filing of the accounts', ask: 'Four things before the minutes of the general meeting',
        line: 'The accountant sent the balance sheet. The thread drafted the minutes, then listed four things only you can decide. I made them four steps; they go back to the thread together.', asked: 'Prepare the general meeting and the filing of the accounts.',
        checks: [['ok', 'Balance sheet', 'Received on 19 November, a profit of €38,420'], ['ok', 'Draft', 'Minutes drafted from last year’s, 3 pages'], ['warn', 'Not filed', 'Nothing has gone to the registry yet']], ev: [], opts: [dSend(4)],
        steps: [
          { id: 'date', kind: 'value', head: 'Date', q: 'The date of the general meeting', help: 'It must be held before 31 December. Both partners are free on 10 and 11 December.', hold: 'A date, as 10 December' },
          { id: 'profit', kind: 'choice', head: 'Profit', q: 'What happens to the €38,420 profit?', help: 'The accountant says both are possible this year.', opts: [{ label: 'Keep it in the company', hint: 'All of it goes to reserves.', rec: true }, { label: 'Pay out €15,000', hint: 'A dividend to the two partners; the rest goes to reserves.' }] },
          { id: 'report', kind: 'text', head: 'Report', q: 'The paragraph on the year, in your words', help: 'It opens the management report. The thread drafted it from the projects delivered.', draft: 'The practice delivered three houses and won the extension of the Jules Ferry school. Fees grew by 12%, and a site manager joins in January.' },
          { id: 'file', kind: 'choice', head: 'Filing', q: 'File with the registry once both partners have signed?', help: 'Filing costs €45.02 and is public.', opts: [{ label: 'File once it is signed', hint: 'The thread files and brings you the receipt.', rec: true }, { label: 'Bring it to me first', hint: 'You approve the filing yourself.' }] }] },
      { id: 'shortlist', p: 'team', g: 'hire', t: 'ranking', kind: 'question', age: '1h 05m', rank: 3, ask: 'Which three do you want to meet for the site manager job?',
        line: '23 applications came in. Eight match the advert; these are the top five, read twice against what you asked for.', asked: 'Read the applications for the site manager job and rank them.',
        ev: [{ type: 'compare', cols: ['', 'On site', 'Houses', 'Software', 'Free from', 'Asks for'], rows: [['Maëlle Garnier', '9 years', '14 built', 'Revit, MS Project', 'January', '€46k'], ['Karim Bensaïd', '6 years', '8 built', 'ArchiCAD', 'February', '€42k'], ['Solène Perrot', '12 years', 'Mostly offices', 'Revit', 'January', '€52k'], ['Yann Le Goff', '4 years', '5 built', 'ArchiCAD, Excel', 'Now', '€38k'], ['Hugo Martel', '7 years', 'Renovation only', 'AutoCAD', 'March', '€44k']], note: 'Your budget for the post is €40k to €48k.' }],
        opts: [{ label: 'Garnier, Bensaïd, Le Goff', hint: 'The three who have built houses and fit the budget.', does: 'Chosen', rec: true, primary: true }, { label: 'Garnier, Bensaïd, Perrot', hint: 'Adds the most senior, who asks for more than the budget.', does: 'Chosen' }, { label: 'Show me all eight', hint: 'Opens the ranking with the notes on each.', ask: true }] },
      { id: 'insurance', p: 'admin', g: 'insurance', t: 'insurance', kind: 'question', age: '2h', due: 'Quotes end Friday', rank: 4, ask: 'Which insurer for next year?',
        line: 'Three quotes for the ten-year liability cover, read line by line. They cover the same sites; they differ on the excess and on timber frames.', asked: 'Renew the professional insurance and see if we can pay less.',
        ev: [{ type: 'compare', cols: ['', 'A year', 'Excess', 'Timber frames', 'Per claim', 'Against today'], rows: [['Bâtisseurs Mutuelle, today’s', '€6,840', '€1,500', 'Covered', '€3 million', '+ €210'], ['Assurances Kerné', '€6,120', '€3,000', 'Covered', '€3 million', '− €510'], ['Solidaire Pro', '€5,790', '€3,000', 'Not above one storey', '€2 million', '− €840']], note: 'The Lefèvre house has a timber frame on two storeys.' }],
        opts: [{ label: 'Stay with today’s insurer', hint: '€6,840. The lowest excess, and nothing to change.', does: 'Chosen' }, { label: 'Move to Kerné', hint: '€6,120. The same cover, with a higher excess.', does: 'Chosen', rec: true, primary: true }, { label: 'Move to Solidaire Pro', hint: '€5,790, but the Lefèvre house would not be covered.', does: 'Chosen' }] },
      { id: 'tender', p: 'tenders', g: 'watch', t: 'canteen', kind: 'question', age: '3h', due: 'Bids close 14 Dec', rank: 5, ask: 'Bid for the school canteen in Saint-Nazaire?',
        line: 'Published this morning. It fits what you asked to see: a public building under €2 million, within an hour of the office.', asked: 'Standing goal: every public tender that fits us reaches me the day it is published.', ev: [],
        found: { title: 'What the thread read in the notice', rows: [['ok', 'Budget', '€1.4 million of works, fees at 9.5%', 'Notice, §4'], ['ok', 'Distance', '48 minutes from the office', 'Route'], ['ok', 'References', 'Two school projects asked for; you have three', 'Notice, §7'], ['warn', 'Calendar', 'Studies from February, when Lefèvre goes on site', 'Your planning']] },
        opts: [{ label: 'Yes, prepare the bid', hint: 'Starts a thread for the file: references, team, fee proposal.', does: 'Thread started', rec: true, primary: true }, { label: 'No, pass', hint: 'Filed with your reason, so the watch learns from it.', does: 'Passed' }, { label: 'Not sure yet', hint: 'Comes back on Thursday, with the documents read.', later: true }] },
      { id: 'bank', p: 'books', g: 'close', t: 'feed', kind: 'stopped', age: '2h 10m', rank: 6, ask: 'The bank feed stopped: its consent ran out. Renew it?',
        line: 'Banks ask for a new consent every 90 days. Until then no new line is read, and the chase of late invoices cannot see who paid.',
        ev: [{ type: 'stopped', error: 'Consent expired on 23 November at 15:32. The bank refused the request.', rows: [['Read the bank lines of the day', 'Last read today at 15:30'], ['Chase invoices more than 15 days late', 'Carries on with what was read']] }],
        opts: [{ label: 'Renew it now', hint: 'Your bank’s page opens; you confirm on your phone.', does: 'Opened', rec: true, primary: true }, { label: 'Tomorrow morning', hint: 'It asks again at 08:00.', later: true }] }],
    landed: [
      { id: 'l1', p: 'books', t: 'invoices', verb: 'Sent', what: '5 invoices', title: 'November fee invoices', at: '16:20', by: 'you', note: 'You approved all five at 16:20. They left from your mailbox with the PDF attached.', fresh: true },
      { id: 'l2', p: 'team', t: 'advert', verb: 'Published', title: 'Site manager advert on three boards', at: '14:40', by: 'you', note: 'You read the advert at 14:35. It is on the three job boards you named.', fresh: true },
      { id: 'l3', p: 'lefevre', t: 'form', verb: 'Done', title: 'Application form from the brief', at: '11:05', by: 'echo', note: 'Every box is filled from the brief and the survey. Nothing has been sent.' },
      { id: 'l4', p: 'books', t: 'match', verb: 'Done', what: '118 of 118', title: 'Match the bank lines of October', at: '10:15', by: 'echo', note: 'Every line of October has a document. One parking receipt names no site.' },
      { id: 'l5', p: 'admin', t: 'morning', verb: 'Sent', what: '7 replies', title: 'Replies of Monday 23 November', at: '08:20', by: 'you', note: '57 mails filed without an answer, 7 answered after you read the drafts.' },
      { id: 'l6', p: 'tenders', t: 'watch', verb: 'Done', what: '2 kept', title: 'Tenders of Monday 23 November', at: '07:12', by: 'echo', note: '212 notices read. Two fit: a school canteen and a fire station.' }],
    decided: [
      { id: 'd1', p: 'lefevre', at: '11:02', text: 'Used the 2024 survey for the plot’s levels.', why: 'It is the latest one in the project folder.', undo: 'Ask the surveyor' },
      { id: 'd2', p: 'admin', at: '08:02', text: 'Filed 57 mails that needed no answer.', why: 'Newsletters, supplier adverts and notifications.', undo: 'Show them' },
      { id: 'd3', p: 'books', at: '07:41', text: 'Counted a €38.50 parking receipt as site travel.', why: 'The same car park as four earlier site visits.', undo: 'Leave it out' },
      { id: 'd4', p: 'tenders', at: '07:10', text: 'Left out 210 tenders that did not fit.', why: 'Too far, too large, or not buildings.', undo: 'Show them' }],
    convo: {
      home: [{ r: 'echo', at: '13:10', brief: 'Midday', key: 'b1', text: 'Two threads are going, and nothing was blocked for more than a few minutes. Two things wait on you; one has a date.' },
        { r: 'user', at: '17:10', text: 'did the lefevre file go to the town hall?' }, { r: 'echo', at: '17:10', to: 'lefevre', text: 'Not yet. Every piece is in and checked twice. It waits for your yes, and there is one thing to know about the north wall.', item: 'permit' },
        { r: 'user', at: '17:31', text: 'ok. anything urgent?' }, { r: 'echo', at: '17:31', text: 'One thing has a date: the VAT return is due tomorrow and is ready to file. The rest can wait for you.', item: 'vat' },
        { r: 'echo', at: '17:42', brief: 'Coming back', key: 'b2', text: '' }],
      books: [{ r: 'echo', at: '07:41', text: 'All 118 bank lines of October now have a document. One parking receipt names no site; I counted it as site travel, like the four before it.', decided: 'd3' },
        { r: 'echo', at: '15:32', text: 'The bank stopped answering: its 90-day consent ran out. Renewing it is yours.', item: 'bank' }, { r: 'echo', at: '17:33', text: 'The October return is prepared and checked twice. It is due tomorrow.', item: 'vat' }],
      lefevre: [{ r: 'user', at: 'Fri', text: 'put the planning application together for lefevre' }, { r: 'echo', at: '11:02', text: 'The newest survey in the folder is from 2024. I used it for the levels.', decided: 'd1' },
        { r: 'echo', at: '17:08', text: 'The file is complete: eleven pieces, floor areas computed twice.', item: 'permit' }],
      company: [{ r: 'echo', at: '17:24', text: 'The accountant sent the balance sheet. The minutes are drafted, and four decisions are yours.', item: 'agm' }],
      team: [{ r: 'echo', at: '14:40', text: 'The advert is on three boards.', chips: [['send', 'Published after your approval · Site manager', '14:40']] }, { r: 'echo', at: '16:37', text: '23 applications so far. Five stand out.', item: 'shortlist' }],
      admin: [{ r: 'echo', at: '08:02', text: '64 new mails. 57 are filed. Seven needed your voice.', decided: 'd2' }, { r: 'echo', at: '15:40', text: 'All three insurers answered. Their quotes end on Friday.', item: 'insurance' }],
      tenders: [{ r: 'echo', at: '07:10', text: '212 notices this morning. Two fit.', decided: 'd4' }, { r: 'echo', at: '14:42', text: 'One of the two is close to the office and in your range.', item: 'tender' }] },
    widgets: {
      cash: { title: 'Business account', icon: 'bank', src: 'Bank, read only', size: 'l', say: 'The business account holds €57,144 today, and €52,964 once the VAT is paid.', body: () => dChart('€57,144.10', 'today · €52,964.10 after the VAT payment', [48.2, 48.2, 47.6, 47.6, 53.1, 53.1, 52.4, 51.9, 51.9, 50.8, 50.8, 58.3, 58.3, 57.6, 56.9, 56.9, 56.1, 56.1, 55.4, 54.8, 54.8, 61.2, 61.2, 60.4, 59.6, 58.9, 58.1, 57.6, 57.1, 57.1].map((v) => v * 1000), '€') },
      invoices: { title: 'Fee invoices', icon: 'file', src: 'Atelier/Accounting', size: 'm', say: 'One fee invoice is late: the town of Pornic’s €3,200, by 19 days. Two are not due yet, and Jouan paid on 20 November.', body: () => dWl([['€3,200', '2026-027 · Ville de Pornic', 'bad', '19 days late'], ['€6,400', '2026-031 · Lefèvre', 'wait', 'Sent today'], ['€9,800', '2026-030 · Morel', 'wait', 'Due in 12 days'], ['€4,150', '2026-024 · Jouan', 'ok', 'Paid on 20 Nov']]) },
      vat: { title: 'VAT', icon: 'card', src: 'From the October return', size: 's', say: '€4,180 of VAT is due tomorrow. The return is ready to file.', body: () => dStat('€4,180', 'due tomorrow, Tue 24 Nov', [], '<button class="btn sm" data-a="openItem:vat">Open the action</button>') },
      payroll: { title: 'Payroll', icon: 'wallet', src: 'Payroll service', size: 's', say: 'Four payslips are prepared on Wednesday and paid on Monday the 30th.', body: () => dStat('4 payslips', 'prepared on Wed 25, paid on Mon 30', [['Gross last month', '€14,860'], ['Leave taken in November', '3 days']]) },
      sites: { title: 'Sites', icon: 'home', src: 'From your projects', size: 'm', say: 'Maison Lefèvre waits on you for its planning file. Villa Morel has its roof on, and the school studies are under way.', body: () => dWl([['Maison Lefèvre', 'Planning file ready', 'wait', 'Waits on you'], ['Villa Morel', 'Roof on, windows next week', 'ok', 'On time'], ['École Jules Ferry', 'Studies, phase 2', 'run', 'Under way']]) },
      calendar: { title: 'Calendar', icon: 'calendar', src: 'Your calendars', size: 'm', say: 'Nothing else today. On Wednesday at ten, the site meeting at Maison Lefèvre.', body: () => dCal([['09:00', 'Team meeting', '', 'past'], ['11:00', 'Call with the structural engineer', 'Maison Lefèvre', 'past'], [0, 0, 0, 'now'], ['18:30', 'Collect the model from the printer'], ['Wed', 'Site meeting, Maison Lefèvre', '10:00, on site', 'tomorrow']]) },
      dates: { title: 'Dates', icon: 'flag', src: 'From your goals', size: 'm', say: 'The VAT return is due tomorrow. The insurance quotes end on Friday, and the planning file is due on 4 December.', body: () => dDates([['Tue 24', 'VAT return due', 'Accounting · ready to file', true], ['Fri 27', 'Insurance quotes end', 'Mail and admin · waits on you'], ['Fri 4 Dec', 'Planning file for Lefèvre', 'Maison Lefèvre · ready to send'], ['Fri 18 Dec', 'Site manager hired', 'Team and hiring · 23 applications']]) },
      tenders: { title: 'New tenders', icon: 'globe', src: 'Public notices', size: 'm', say: 'Two tenders fit today: a school canteen in Saint-Nazaire, which waits on you, and a fire station in Pontchâteau.', body: () => dWl([['School canteen, Saint-Nazaire', '€1.4 M · bids close 14 Dec', 'wait', 'Waits on you'], ['Fire station, Pontchâteau', '€1.9 M · bids close 8 Jan', 'ok', 'Kept'], ['210 others', 'Too far, too large or not buildings', '', '']]) },
      mail: { title: 'Mail', icon: 'mail', src: 'Your mailbox', size: 's', say: 'No mail needs your answer. Seven were answered today, 57 were filed, and nine wait on others.', body: () => dStat('0', 'need your answer', [['Answered today', '7'], ['Filed without an answer', '57'], ['Waiting on others', '9']]) } },
    board: ['brief', 'byproject', 'landed', 'running', 'decided', 'next', 'sites', 'calendar', 'invoices', 'dates', 'tenders', 'mail'],
    boards: [['money', 'Money', ['cash', 'invoices', 'vat', 'payroll']]],
    projectWidgets: { books: ['cash', 'invoices', 'vat', 'payroll'], lefevre: ['sites', 'calendar', 'dates'], company: ['dates'], team: ['calendar', 'mail'], admin: ['calendar', 'mail', 'dates'], tenders: ['tenders'] },
    lexicon: { books: ['vat', 'invoice', 'accounting', 'bank', 'tax', 'payroll'], lefevre: ['lefevre', 'lefèvre', 'planning', 'permit', 'town hall', 'site'], company: ['accounts', 'meeting', 'minutes', 'registry'], team: ['hire', 'hiring', 'candidate', 'interview', 'manager'], admin: ['mail', 'reply', 'insurance', 'contract'], tenders: ['tender', 'bid', 'canteen', 'school'] },
    heard: ['did the Lefèvre file go out?', 'what do we owe in VAT this month?', 'chase the Pornic invoice again on Friday'],
    standup: 'lefevre',
  }),

  /* ── A home: a family of four ── */
  home: () => ({
    who: { name: 'Camille', initial: 'C', login: 'camille', t3: false, accountLog: [['14:00', 'A new session started on camille.'], ['07:00', 'The news digest ran on hugo.']] },
    next: [['Tomorrow 07:00', 'News digest'], ['Wed 25 Nov', 'The chalet stops being held'], ['Thu 26 Nov', 'Water bill due'], ['Fri 27 Nov', 'School forms due'], ['Wed 2 Dec', 'Dentist, Léo']],
    accounts: dAccounts('camille', 'Claude Pro', 48, 'hugo', 'Claude Pro', 12),
    machines: dMachines('MacBook Air', 'Mac mini', 'macOS 15, in the study', 'Home network'),
    connections: [D_MAIL, D_CAL, D_DRIVE, D_BANK('Joint account ···· 2290, read only'), dConn('energy', 'Energy supplier', 'zap', 'Contract 88 214', 'Meter readings and bills', 'Nothing', { by: 'Community', tools: 3, state: 'error', note: 'Sign-in refused today' })],
    projects: [
      dPr('papers', 'Papers and taxes', 'PA', '#a78bfa', 'Home/Papers', ['bank', 'mail', 'drive', 'energy'], [
        { id: 'credit', name: 'Childcare tax credit claimed for 2026', due: 'Tue 15 Dec', loop: { on: true, every: 'every Monday at 08:00', next: 'Mon 30 Nov', last: '08:00' }, criteria: [
          { text: 'Twelve childminder payslips found', done: true, t: 'credit' }, { text: 'Amounts added up and checked against the bank', done: true, t: 'credit' }, { text: 'Claim filled in', t: 'credit', state: 'you' }, { text: 'Claim sent and receipt filed' }] },
        { id: 'bills', name: 'Every bill paid before its date, none paid twice', standing: true, loop: { on: true, every: 'every day at 07:30', next: 'tomorrow 07:30', last: '07:30' }, criteria: [{ text: 'This week: 3 bills read, 2 already paid by direct debit', done: true, t: 'bills' }, { text: 'Water bill paid', t: 'water', state: 'you', proof: 'The line on the bank statement' }] }], [
        dTh('credit', 'credit', 'Childcare credit for 2026', 'idle', 'Document', 'Childcare-2026.pdf', { model: 'Opus 5.5', ago: '22m' }),
        dTh('water', 'bills', 'Water bill, June to November', 'idle', 'Document', 'Water-2026-11.pdf', { ago: '3h' }),
        dTh('energy', 'bills', 'Read the electricity meter and bills', 'failed', 'Sheet', 'Energy readings', { ago: '1h 30m' }),
        dTh('bills', 'bills', 'Bills of this week', 'done', 'Sheet', 'bills-2026.xlsx', { landed: '3 read', ago: '10h' })], { ago: '22m' }),
      dPr('kitchen', 'Kitchen', 'KI', '#fb923c', 'Home/Kitchen', ['mail', 'drive', 'calendar'], [
        { id: 'kitchen', name: 'Kitchen redone before Christmas', due: 'Fri 18 Dec', close: 'you', loop: { on: true, every: 'every day at 18:00', next: 'today 18:00', last: 'yesterday 18:00' }, criteria: [
          { text: 'Three builders asked for a quote', done: true, t: 'quotes' }, { text: 'Quotes read line by line', done: true, t: 'quotes' }, { text: 'One builder chosen', t: 'quotes', state: 'you' }, { text: 'Oak worktop ordered', t: 'worktop', state: 'waiting' }, { text: 'Dates fixed with the plumber', by: 'you', proof: 'A call or a message from the plumber' }, { text: 'The kitchen is finished, and you are happy with it', by: 'you' }] }], [
        dTh('quotes', 'kitchen', 'Three quotes for the kitchen', 'idle', 'Document', '3 quotes', { model: 'Opus 5.5', ago: '40m', kids: [{ title: 'Second read of what each quote leaves out', st: 'done' }] }),
        dTh('worktop', 'kitchen', 'Order the oak worktop', 'waiting', 'Order', 'Worktop, 3.2 m', { ago: '40m', waits: 'Starts when a builder is chosen' })], { ago: '40m' }),
      dPr('school', 'School and kids', 'SC', '#60a5fa', 'Home/School', ['mail', 'calendar', 'drive'], [
        { id: 'forms', name: 'Every school form answered before its date', standing: true, loop: { on: true, every: 'every weekday at 17:00', next: 'tomorrow 17:00', last: '17:00' }, criteria: [{ text: 'This week: 4 messages from the school read', done: true, t: 'forms' }, { text: 'This week: 2 answers sent', t: 'forms', state: 'you' }] }], [
        dTh('forms', 'forms', 'Messages from the school, this week', 'idle', 'Mail', '2 replies', { ago: '35m' })], { ago: '35m' }),
      dPr('trip', 'Holidays', 'HO', '#2dd4bf', 'Home/Holidays', ['calendar', 'mail'], [
        { id: 'alps', name: 'A week in the Alps, 13 to 20 February: everything booked', due: 'Wed 25 Nov', loop: { on: true, every: 'every day at 16:00', next: 'tomorrow 16:00', last: '16:20' }, criteria: [
          { text: 'Dates checked against the school and both calendars', done: true, t: 'chalet', ev: { icon: 'calendar', text: 'The school calendar and both of yours', at: 'Sun' } }, { text: 'Chalet chosen and booked', t: 'chalet', state: 'you' }, { text: 'Train tickets booked', t: 'trains', state: 'working' }, { text: 'Ski lessons booked for Léo and Jeanne' }] }], [
        dTh('trains', 'alps', 'Trains to Albertville and back', 'working', 'Booking', 'Train times', { ago: '9m', elapsed: 9, steps: ['Read the Saturday timetable', 'Compare the direct train with one change', 'Price four seats with the family card'] }),
        dTh('chalet', 'alps', 'A chalet in Les Saisies', 'idle', 'Booking', '3 options', { ago: '1h 20m' })], { ago: '1h 20m' }),
      dPr('health', 'Health', 'HE', '#f472b6', 'Home/Health', ['calendar', 'mail'], [
        { id: 'checkups', name: 'Everyone’s check-ups booked for the year', loop: { on: true, every: 'every Monday at 09:00', next: 'Mon 30 Nov', last: '09:00' }, criteria: [
          { text: 'Eye test, Camille', done: true, by: 'you', ev: { icon: 'user', text: 'You said so', at: '12 Nov' } }, { text: 'Dentist, Jeanne', done: true, t: 'checkups' }, { text: 'Dentist, Léo', t: 'checkups', state: 'you' }, { text: 'Vaccine booster, Hugo', t: 'vaccine', state: 'working' }] }], [
        dTh('vaccine', 'checkups', 'A vaccine slot for Hugo', 'working', 'Booking', 'Pharmacies nearby', { ago: '5m', elapsed: 5, steps: ['Read the slots of three pharmacies', 'Check Hugo’s calendar for next week'] }),
        dTh('checkups', 'checkups', 'Book the family’s check-ups', 'idle', 'Booking', '1 slot held', { ago: '2h' })], { ago: '2h' }),
      dPr('news', 'News digest', 'NE', '#fbbf24', 'Home/News', ['mail'], [
        { id: 'digest', name: 'Ten minutes of news each morning: the town, climate, football', standing: true, loop: { on: true, every: 'every day at 07:00', next: 'tomorrow 07:00', last: '07:00' }, criteria: [{ text: 'Today: 96 articles read, 9 kept', done: true, t: 'digest' }] }], [
        dTh('digest', 'digest', 'News of Monday 23 November', 'done', 'Document', 'Digest-23-Nov', { landed: '9 kept', ago: '10h' })], { ago: '10h' }),
      dPr('car', 'Car', 'CA', '#9ca3af', 'Home/Car', ['mail'], [], [dTh('mot', null, 'Book the roadworthiness test', 'done', 'Booking', 'Test, 12 Nov', { landed: 'Done', ago: '2w' })], { quiet: true, ago: '2w' }),
      dPr('garden', 'Garden', 'GA', '#9ca3af', 'Home/Garden', ['drive'], [], [], { quiet: true, ago: '5w' })],
    loose: [{ id: 'heatpump', title: 'Compare two heat pump quotes', st: 'done', model: 'Haiku 5.5', acct: 'agent', machine: 'pluto', ago: '4d' }, { id: 'dinners', title: 'A week of dinners without the oven', st: 'done', model: 'Haiku 5.5', acct: 'agent', machine: 'pluto', ago: '1d' }],
    items: [
      { id: 'water', p: 'papers', g: 'bills', t: 'water', kind: 'approve', age: '3h', due: 'Due Thursday', rank: 0, ask: 'Pay the €186.40 water bill?',
        line: 'It is €52 more than the same bill last year. The meter reading matches the photo you took in October, so the bill is right.', asked: 'Standing goal: every bill paid before its date, none paid twice.',
        checks: [['ok', 'Reading', '1,284 m³ on the bill and on your photo'], ['ok', 'Not paid yet', 'No payment to the water company since May'], ['warn', 'Higher', '€52 more than a year ago: 14 m³ more water used']],
        ev: [{ type: 'doc', title: 'Water-2026-11.pdf', sub: 'Bill for June to November 2026', rows: [['Water used', '68 m³'], ['Water and treatment', '151.20'], ['Subscription', '35.20'], ['To pay', '186.40']] },
          { type: 'pay', from: 'Joint account ···· 2290', to: 'Eaux de l’Ouest', amount: '€186.40', ref: 'Bill 4471-882', when: 'Today', after: 'Balance after: €2,316.75' }],
        note: 'Echo prepares the transfer. Your bank asks you to confirm it on your phone.',
        opts: [{ label: 'Pay €186.40', hint: 'Today, three days early.', does: 'Paid', primary: true }, { label: 'Set up a direct debit', hint: 'This bill and the next ones are taken on their date.', does: 'Set up' }, { label: 'On Thursday', hint: 'Comes back on the day it is due.', later: true }] },
      { id: 'forms', p: 'school', g: 'forms', t: 'forms', kind: 'approve', age: '35m', due: 'Due Friday', rank: 1, ask: 'Send the 2 answers to the school?',
        line: 'Four messages from the school this week. Two need nothing from you; two ask for an answer by Friday.', asked: 'Standing goal: every school form answered before its date.',
        ev: [{ type: 'mails', mails: [
          { to: 'Mme Laurent', org: 'Léo’s class', subject: 'Re: Trip to the tide mill, 4 December', body: 'Dear Mme Laurent,\n\nLéo will come on the trip to the tide mill on 4 December. I have paid the €6 on the school’s page.\n\nHugo can come along as a helper if you still need one.\n\nKind regards,\nCamille Roussel' },
          { to: 'School office', org: 'École des Tilleuls', subject: 'Re: Canteen, January to March', body: 'Hello,\n\nPlease keep Léo and Jeanne at the canteen on Mondays, Tuesdays and Thursdays from January to March, as this term.\n\nThank you,\nCamille Roussel' }] }],
        opts: [{ label: 'Send both', hint: 'From your own mailbox, as written.', does: 'Sent', primary: true }, { label: 'Go through them', hint: 'One by one, with Send, Edit and Skip.', ask: true }, { label: 'Later', hint: 'The drafts stay in your Drafts folder.', later: true }] },
      { id: 'credit', p: 'papers', g: 'credit', t: 'credit', kind: 'question', age: '22m', rank: 1.5, blocks: 'Holds the claim', ask: 'Four things before the childcare credit claim',
        line: 'The thread found all twelve payslips and added them up. Four answers are missing that only you have; I made them four steps.', asked: 'Claim the childcare tax credit for this year.',
        checks: [['ok', 'Payslips', '12 of 12, January to December'], ['ok', 'Total', '€7,460 paid, the same in the bank lines'], ['warn', 'Not sent', 'Nothing has gone to the tax office yet']], ev: [], opts: [dSend(4)],
        steps: [
          { id: 'number', kind: 'value', head: 'Employer number', q: 'Your employer number with the childcare service', help: 'On any payslip, at the top right: seven digits and a letter.', hold: 'As 4471203K', link: 'Open the childcare service' },
          { id: 'aid', kind: 'value', head: 'Aid received', q: 'How much aid did the family allowance pay you this year?', help: 'It is taken off the amount claimed. Your yearly statement has the total.', hold: 'An amount, as €1,840' },
          { id: 'who', kind: 'choice', head: 'Who claims', q: 'On whose name?', help: 'You file together, so either works. It only changes where the letters go.', opts: [{ label: 'Camille', hint: 'As last year.', rec: true }, { label: 'Hugo', hint: 'The letters then go to his account.' }] },
          { id: 'send', kind: 'choice', head: 'Sending', q: 'Send it as soon as it is filled in?', help: 'The tax office answers within three weeks.', opts: [{ label: 'Send it', hint: 'The receipt is filed in Papers.', rec: true }, { label: 'Show it to me first', hint: 'You approve the claim yourself.' }] }] },
      { id: 'builder', p: 'kitchen', g: 'kitchen', t: 'quotes', kind: 'question', age: '40m', rank: 2, blocks: 'The worktop order waits for it', ask: 'Which builder for the kitchen?',
        line: 'Three quotes for the same plan. They look close, but they do not include the same things: I lined them up.', asked: 'Get three quotes for the kitchen and tell me which one to take.',
        ev: [{ type: 'compare', cols: ['', 'Price', 'Starts', 'Lasts', 'Electrics', 'Old kitchen removed'], rows: [['Atelier Brun', '€10,900', '30 Nov', '12 days', 'Included', 'Included'], ['Rénov’Ouest', '€9,850', '7 Dec', '10 days', 'Not included', '€450 more'], ['M. Kervella', '€11,200', '30 Nov', '15 days', 'Included', 'Included']], note: 'An electrician for the two new sockets costs about €600.' }],
        opts: [{ label: 'Atelier Brun', hint: '€10,900, all in. Done by 12 December.', does: 'Chosen', rec: true, primary: true }, { label: 'Rénov’Ouest', hint: '€10,900 once electrics and removal are added. Done by 17 December.', does: 'Chosen' }, { label: 'M. Kervella', hint: '€11,200, all in. Done by 15 December.', does: 'Chosen' }] },
      { id: 'chalet', p: 'trip', g: 'alps', t: 'chalet', kind: 'question', age: '1h 20m', due: 'Held until Wed', rank: 3, ask: 'Which chalet in Les Saisies?',
        line: 'Three places free for the week of 13 February, for four. Prices read on the owners’ sites at 16:20 today.', asked: 'Book a week of skiing in February, close to the lifts.',
        ev: [{ type: 'compare', cols: ['', 'A week', 'To the lifts', 'Bedrooms', 'Free to cancel until', 'Ski school'], rows: [['Chalet des Lanches', '€1,480', '4 min on foot', '3', '13 January', 'Meets at the door'], ['Le Grand Mont, flat', '€1,120', '9 min on foot', '2', 'No refund', '10 min on foot'], ['La Forêt, half a chalet', '€1,650', 'On the piste', '3', '30 January', '5 min on skis']], note: 'The first one is held for you until Wednesday evening.' }],
        note: 'Echo opens the booking with the four of you filled in. Paying stays with you.',
        opts: [{ label: 'Chalet des Lanches', hint: '€1,480. A room each for the children, free to cancel until January.', does: 'Chosen', rec: true, primary: true }, { label: 'Le Grand Mont', hint: '€1,120. The children share a room; no refund.', does: 'Chosen' }, { label: 'La Forêt', hint: '€1,650. Skis on at the door.', does: 'Chosen' }] },
      { id: 'dentist', p: 'health', g: 'checkups', t: 'checkups', kind: 'approve', age: '2h', rank: 4, ask: 'Book the dentist for Léo on Wednesday 2 December at 17:15?',
        line: 'The first slot after school that fits both calendars. The practice holds it until tomorrow noon.', asked: 'Book everyone’s check-ups for the year.',
        checks: [['ok', 'Calendars', 'Free for Léo and for you; Hugo has Jeanne'], ['ok', 'Same dentist', 'Dr Morvan, as last year']], ev: [],
        opts: [{ label: 'Book it', hint: 'Added to both calendars, with a reminder the day before.', does: 'Booked', primary: true }, { label: 'Another time', hint: 'Shows the next three slots.', ask: true }, { label: 'Later', hint: 'The slot is held until tomorrow noon.', later: true }] },
      { id: 'energy', p: 'papers', g: 'bills', t: 'energy', kind: 'stopped', age: '1h 30m', rank: 5, ask: 'The energy supplier’s site refused the sign-in. Sign in again?',
        line: 'The site asks for a code sent to your phone about once a month. Until then the meter is not read.',
        ev: [{ type: 'stopped', error: 'Sign-in refused at 16:12: a code was sent to the phone ending in 46.', rows: [['Read the electricity meter and bills', 'Last read on Sunday'], ['Bills of this week', '3 of 3 read before it stopped']] }],
        opts: [{ label: 'Sign in now', hint: 'The site opens; type the code from your phone.', does: 'Opened', rec: true, primary: true }, { label: 'Tonight', hint: 'It asks again at 20:00.', later: true }] }],
    landed: [
      { id: 'l1', p: 'kitchen', t: 'quotes', verb: 'Done', what: '3 of 3', title: 'The third quote came in, from M. Kervella', at: '16:58', by: 'echo', note: 'All three builders answered. Each quote was read twice and lined up item by item.', fresh: true },
      { id: 'l2', p: 'school', t: 'forms', verb: 'Paid', what: '€6', title: 'Trip to the tide mill paid', at: '16:40', by: 'you', note: 'You approved the €6 at 16:40, on the school’s page.', fresh: true },
      { id: 'l3', p: 'health', t: 'checkups', verb: 'Booked', title: 'Dentist for Jeanne, 9 December', at: '15:20', by: 'you', note: 'You said yes at 15:20. It is in both calendars, with a reminder the day before.' },
      { id: 'l4', p: 'papers', t: 'bills', verb: 'Done', what: '3 read', title: 'Bills of this week', at: '07:35', by: 'echo', note: 'Internet and electricity are paid by direct debit. The water bill waits on you.' },
      { id: 'l5', p: 'news', t: 'digest', verb: 'Done', what: '9 kept', title: 'News of Monday 23 November', at: '07:10', by: 'echo', note: 'Nine articles, ten minutes to read: the quay cycle lane, tonight’s council vote, two on climate, five on football.' }],
    decided: [
      { id: 'd1', p: 'school', at: '17:05', text: 'Put the school trip of 4 December in both calendars.', why: 'The date is in Mme Laurent’s message.', undo: 'Remove it' },
      { id: 'd2', p: 'kitchen', at: '16:55', text: 'Counted the electrics as included in M. Kervella’s quote.', why: 'It lists “two sockets, wired” under carpentry.', undo: 'Count them apart' },
      { id: 'd3', p: 'papers', at: '07:32', text: 'Filed the internet bill as paid.', why: 'The direct debit of €39.99 left the account on the 20th.', undo: 'Check it again' },
      { id: 'd4', p: 'news', at: '07:05', text: 'Left out 87 articles.', why: 'Not about the town, climate or football, or behind a paywall.', undo: 'Show them' }],
    convo: {
      home: [{ r: 'echo', at: '13:10', brief: 'Midday', key: 'b1', text: 'Two threads are going, and nothing was blocked. One thing waits on you: the water bill, due on Thursday.' },
        { r: 'user', at: '17:02', text: 'did the kitchen guys all answer?' }, { r: 'echo', at: '17:02', to: 'kitchen', text: 'Yes, all three. I lined the quotes up: they do not include the same things.', item: 'builder' },
        { r: 'user', at: '17:31', text: 'ok. anything urgent?' }, { r: 'echo', at: '17:31', text: 'Three things have a date this week: the chalet is held until Wednesday, the water bill is due on Thursday and the school wants its answers by Friday.', item: 'water' },
        { r: 'echo', at: '17:42', brief: 'Coming back', key: 'b2', text: '' }],
      papers: [{ r: 'echo', at: '07:32', text: 'Three bills came in this week. Two are already paid by direct debit.', decided: 'd3' }, { r: 'echo', at: '14:40', text: 'The water bill is right, and higher than last year.', item: 'water' },
        { r: 'echo', at: '16:12', text: 'The energy site wants a code from your phone.', item: 'energy' }, { r: 'echo', at: '17:20', text: 'All twelve payslips are found and added up. Four answers are missing.', item: 'credit' }],
      kitchen: [{ r: 'user', at: 'Sat', text: 'get three quotes for the kitchen, same plan as the drawing' }, { r: 'echo', at: 'Sat', text: 'Three builders nearby do this kind of work. The request is drafted for each.', chips: [['send', 'Sent after your approval · 3 requests', 'Sat']] },
        { r: 'echo', at: '16:55', text: 'M. Kervella’s quote lists the sockets under carpentry. I counted the electrics as included.', decided: 'd2' }, { r: 'echo', at: '17:02', text: 'All three are in.', item: 'builder' }],
      school: [{ r: 'echo', at: '17:05', text: 'Four messages from the school this week. I put the trip in both calendars.', decided: 'd1' }, { r: 'echo', at: '17:07', text: 'Two of them ask for an answer by Friday.', item: 'forms' }],
      trip: [{ r: 'user', at: 'Sun', text: 'a week skiing in february, near the lifts, easy for the kids' }, { r: 'echo', at: 'Sun', text: 'The school holidays run from 13 to 27 February. Both calendars are free the first week.', chips: [['calendar', 'Checked · the school and both calendars', '']] },
        { r: 'echo', at: '16:20', text: 'Three places are worth choosing from. The best one is held until Wednesday.', item: 'chalet' }],
      health: [{ r: 'echo', at: '15:20', text: 'Jeanne’s dentist is booked for 9 December.', chips: [['calendar', 'Booked after your approval · Dentist, Jeanne', '15:20']] }, { r: 'echo', at: '15:42', text: 'Léo’s can be the week before.', item: 'dentist' }],
      news: [{ r: 'echo', at: '07:10', text: '96 articles this morning. Nine are worth your ten minutes.', decided: 'd4', chips: [['file', 'Digest · Monday 23 November', '']] }] },
    widgets: {
      account: { title: 'Joint account', icon: 'bank', src: 'Bank, read only', size: 'l', say: 'The joint account holds €2,503 today, and €2,317 once the water bill is paid.', body: () => dChart('€2,503.15', 'today · €2,316.75 after the water bill', [3.9, 3.9, 3.7, 3.4, 3.4, 3.1, 3.1, 2.9, 2.6, 2.6, 2.4, 2.4, 2.1, 2.1, 1.9, 1.9, 1.7, 1.7, 1.6, 1.6, 1.4, 1.4, 1.3, 1.3, 1.2, 1.2, 2.7, 2.6, 2.5, 2.5].map((v) => v * 1000), '€') },
      bills: { title: 'Bills', icon: 'card', src: 'Home/Papers', size: 'm', say: 'One bill waits on you: €186.40 of water, due on Thursday. Internet and electricity are paid, and the canteen is not due yet.', body: () => dWl([['€186.40', 'Water · due Thu 26 Nov', 'wait', 'Waits on you'], ['€39.99', 'Internet · 20 Nov', 'ok', 'Paid'], ['€124.00', 'Electricity · 15 Nov', 'ok', 'Paid'], ['€61.50', 'Canteen · due 5 Dec', 'wait', 'Not due yet']]) },
      calendar: { title: 'Calendar', icon: 'calendar', src: 'Family calendar', size: 'm', say: 'Judo for Léo at six, then the parents’ evening at half past seven. Tomorrow, the bins go out.', body: () => dCal([['08:30', 'School run', '', 'past'], ['12:30', 'Lunch with Maud', '', 'past'], [0, 0, 0, 'now'], ['18:00', 'Judo, Léo'], ['19:30', 'Parents’ evening', 'École des Tilleuls'], ['Tue', 'Bins out', '', 'tomorrow']]) },
      news: { title: 'This morning', icon: 'globe', src: 'From your digest', size: 'l', say: 'Nine articles this morning. The quay cycle lane opens on 1 December, and the council votes on the pool roof tonight.', body: () => dWl([['The quay cycle lane opens on 1 December', 'The town · 2 min'], ['The council votes on the pool roof tonight', 'The town · 1 min'], ['A warm November: 2.1 °C above the average', 'Climate · 3 min'], ['A 1–1 draw away, and third in the table', 'Football · 2 min']]) },
      dates: { title: 'Dates', icon: 'flag', src: 'From your goals', size: 'm', say: 'The chalet is held until Wednesday. The water bill is due on Thursday, and the school forms on Friday.', body: () => dDates([['Wed 25', 'The chalet stops being held', 'Holidays · waits on you', true], ['Thu 26', 'Water bill due', 'Papers and taxes · ready to pay'], ['Fri 27', 'School forms due', 'School and kids · ready to send'], ['Fri 18 Dec', 'Kitchen done', 'Kitchen · 2 of 6']]) },
      countdown: { title: 'Les Saisies', icon: 'mountain', src: 'From the goal', size: 's', say: '82 days until the Alps. Nothing is booked yet; the chalet waits on you.', body: () => dStat('82 days', 'until Saturday 13 February', [['Booked', '0 of 3']]) } },
    board: ['brief', 'byproject', 'landed', 'running', 'decided', 'next', 'calendar', 'bills', 'news', 'dates', 'countdown', 'radio'],
    boards: [['money', 'Money', ['account', 'bills']]],
    projectWidgets: { papers: ['account', 'bills'], kitchen: ['dates', 'calendar'], school: ['calendar', 'dates'], trip: ['countdown', 'calendar'], health: ['calendar'], news: ['news'] },
    lexicon: { papers: ['bill', 'tax', 'water', 'credit', 'childcare', 'bank', 'energy'], kitchen: ['kitchen', 'builder', 'quote', 'worktop', 'plumber'], school: ['school', 'form', 'canteen', 'teacher'], trip: ['ski', 'chalet', 'holiday', 'alps', 'train'], health: ['dentist', 'doctor', 'vaccine'], news: ['news', 'digest', 'article'] },
    heard: ['did the builders answer?', 'what is left to pay this month?', 'find a slot for Léo at the dentist'],
    standup: 'kitchen',
  }),

  /* ── A musician with a record to release ── */
  music: () => ({
    who: { name: 'Noa', initial: 'N', login: 'noa', t3: false, accountLog: [['16:02', 'The stems render stopped on the Studio Mac: its sessions disk is full.'], ['14:00', 'A new session started on noa.'], ['Sun 23:00', 'The sound library ran on studio.']] },
    next: [['Tonight 23:00', 'Sound library: naming and backup'], ['Thu 26 Nov', 'Mastering session, 14:00'], ['Fri 27 Nov', 'Lyon asks for an answer'], ['Fri 4 Dec', 'December newsletter'], ['Fri 11 Dec', 'Last day to upload for 15 January']],
    accounts: dAccounts('noa', 'Claude Max', 66, 'studio', 'Claude Pro', 21),
    machines: dMachines('MacBook Pro', 'Studio Mac', 'macOS 15, in the studio', 'Home network'),
    connections: [D_MAIL, D_CAL, D_DRIVE, D_BANK('Account ···· 5518, read only'), dConn('distributor', 'Distributor', 'send', 'Artist account, 2 releases', 'Releases and their state', 'Create and change a release', { by: 'Community', tools: 7 }), dConn('letter', 'Newsletter service', 'letter', '2,340 subscribers', 'Lists and results', 'Draft and schedule a letter', { tools: 6 }), dConn('plays', 'Streaming figures', 'activity', 'Artist pages on two services', 'Plays and listeners', 'Nothing', { by: 'Community', tools: 4 })],
    projects: [
      dPr('ep', 'Low Tide', 'LT', '#60a5fa', 'Music/Low Tide', ['drive', 'mail', 'distributor'], [
        { id: 'release', name: 'Low Tide out on 15 January', due: 'Fri 11 Dec', loop: { on: true, every: 'when a thread ends', last: '17:34' }, criteria: [
          { text: 'Five tracks mixed', done: true, t: 'mixes' }, { text: 'Masters of “Salt” and “Harbour Lights” approved', t: 'master', state: 'you', by: 'you' }, { text: 'Cover chosen', t: 'cover', state: 'you' },
          { text: 'Stems and instrumentals rendered', t: 'stems', state: 'stopped' }, { text: 'Uploaded to the distributor', t: 'upload', state: 'you' }, { text: 'Press kit sent to 40 blogs and radios', t: 'press', state: 'working' }] }], [
        dTh('press', 'release', 'Write the press kit', 'working', 'Document', 'Press kit', { model: 'Opus 5.5', ago: '26m', elapsed: 26, steps: ['Read your three interviews of 2025', 'Draft the one-paragraph story', 'Pick four photos from the studio', 'List 40 blogs and radios that played you'] }),
        dTh('upload', 'release', 'Release sheet for the distributor', 'idle', 'Document', 'Release sheet', { ago: '8m' }),
        dTh('master', 'release', 'Check the masters for streaming', 'idle', 'Audio', 'Harbour Lights, master 2', { model: 'Opus 5.5', ago: '14m', kids: [{ title: 'Compared with three reference tracks', st: 'done' }] }),
        dTh('cover', 'release', 'Three cover ideas for Low Tide', 'idle', 'Image', '3 covers', { model: 'Opus 5.5', ago: '50m' }),
        dTh('stems', 'release', 'Render stems and instrumentals', 'failed', 'Audio', '11 of 28 stems', { ago: '1h 40m' }),
        dTh('mixes', 'release', 'Bounce the five final mixes', 'done', 'Audio', '5 mixes', { landed: '5 mixed', ago: '1d' })], { ago: '8m' }),
      dPr('live', 'Gigs', 'GI', '#f472b6', 'Music/Live', ['mail', 'calendar'], [
        { id: 'tour', name: 'Spring tour: eight dates booked', due: 'Sun 31 Jan', loop: { on: true, every: 'every weekday at 10:00', next: 'tomorrow 10:00', last: '10:00' }, criteria: [
          { text: 'Twenty venues listed, with who books them', done: true, t: 'venues' }, { text: 'Booking mails sent', done: true, t: 'venues' }, { text: 'Eight dates confirmed: one so far', t: 'lyon', state: 'you', proof: 'Each venue’s yes, in writing' }, { text: 'Trains and beds booked' }] }], [
        dTh('lyon', 'tour', 'Offer from Le Hublot, Lyon', 'idle', 'Mail', '1 offer', { ago: '1h' }),
        dTh('chase', 'tour', 'Read the venues’ answers', 'working', 'Mail', '20 venues', { ago: '12m', elapsed: 12, steps: ['Read the answer from Nantes', 'Check 20 March against your calendar', 'Look up the room’s size and fee'] }),
        dTh('venues', 'tour', 'Twenty venues for the spring', 'done', 'Sheet', 'venues.xlsx', { landed: '20 listed', ago: '7h' })], { ago: '1h' }),
      dPr('money', 'Royalties and money', 'RM', '#fb923c', 'Music/Money', ['bank', 'mail', 'drive'], [
        { id: 'works', name: 'Every new song registered before it is released', due: 'Fri 11 Dec', loop: { on: true, every: 'when a thread ends', last: '15:42' }, criteria: [{ text: '“Harbour Lights” registered', done: true, t: 'works', ev: { icon: 'mail', text: 'The rights society’s confirmation', at: '12 Oct' } }, { text: 'Four more songs declared', t: 'works', state: 'you' }] },
        { id: 'q3', name: 'Third-quarter royalties checked against the statements', loop: { on: false }, criteria: [{ text: 'Statements from two services read', done: true, t: 'q3' }, { text: 'Missing plays reported', done: true, t: 'q3' }] }], [
        dTh('works', 'works', 'Declare the songs of Low Tide', 'idle', 'Document', '4 declarations', { ago: '2h' }),
        dTh('q3', 'q3', 'Third-quarter royalties', 'done', 'Sheet', 'royalties-2026-Q3.xlsx', { landed: '€412.60', ago: '6h' })], { ago: '2h' }),
      dPr('fans', 'Newsletter and fans', 'NF', '#a78bfa', 'Music/Fans', ['letter', 'mail', 'plays'], [
        { id: 'monthly', name: 'A newsletter on the first Friday of each month', standing: true, loop: { on: true, every: 'every month, a week before', next: 'Fri 25 Dec', last: '14:42' }, criteria: [{ text: 'December: drafted from your voice notes and photos', done: true, t: 'december' }, { text: 'December: read and scheduled', t: 'december', state: 'you' }] }], [
        dTh('december', 'monthly', 'December newsletter', 'idle', 'Mail', 'Newsletter draft', { model: 'Opus 5.5', ago: '3h' })], { ago: '3h' }),
      dPr('library', 'Sound library', 'SL', '#2dd4bf', 'Music/Library', ['drive'], [
        { id: 'tidy', name: 'New recordings named, tagged and backed up each night', standing: true, loop: { on: true, every: 'every night at 23:00', next: 'tonight 23:00', last: 'yesterday 23:00' }, criteria: [{ text: 'Last night: 48 takes named and tagged', done: true, t: 'night' }, { text: 'Last night: backup checked', done: true, t: 'night' }] }], [
        dTh('night', 'tidy', 'Takes of Sunday 22 November', 'done', 'Audio', '48 takes', { landed: '48 tagged', ago: '18h' })], { ago: '18h' }),
      dPr('lessons', 'Lessons', 'LE', '#9ca3af', 'Music/Lessons', ['calendar'], [], [dTh('plan', null, 'Ten piano lessons for a beginner', 'done', 'Document', 'Lessons.pdf', { landed: 'Done', ago: '1w' })], { quiet: true, ago: '1w' }),
      dPr('score', 'Film score: Les Marais', 'FS', '#9ca3af', 'Music/Les Marais', ['drive'], [], [], { quiet: true, ago: '3w' })],
    loose: [{ id: 'synth', title: 'Compare two second-hand synths', st: 'done', model: 'Haiku 5.5', acct: 'agent', machine: 'pluto', ago: '2d' }],
    items: [
      { id: 'master', p: 'ep', g: 'release', t: 'master', kind: 'review', age: '14m', blocks: 'The upload needs both masters', rank: 1, ask: 'Approve the second master of “Harbour Lights”?',
        line: 'The mastering engineer sent a second pass after your note on the low end. I measured it against the first one and against your three reference tracks.', asked: 'Tell me if the masters are ready for streaming.',
        changed: ['The sub bass is **2 dB lower** below 50 Hz, as you asked.', 'The chorus no longer clips: the true peak stays under −1 dB.', 'The fade-out is one bar longer.'],
        measure: { label: 'Loudness, whole track', from: '−9.2 LUFS', to: '−13.6 LUFS', note: 'Streaming services play at about −14 LUFS' },
        checks: [['ok', 'True peak', '−1.1 dBTP, nothing clips'], ['ok', 'Mono', 'Kick and bass hold when summed to mono'], ['ok', 'References', 'Within 1 dB of your three reference tracks, band by band'], ['warn', 'Not heard', 'Measured only. Nobody has listened on small speakers yet.']], ev: [],
        opts: [{ label: 'Approve it', hint: 'Marks the track ready to upload and tells the engineer.', does: 'Approved', primary: true }, { label: 'Ask for another pass', hint: 'Your note goes to the engineer, drafted for you to read.', ask: true }, { label: 'After I listen', hint: 'Comes back tonight at 21:00.', later: true }] },
      { id: 'upload', p: 'ep', g: 'release', t: 'upload', kind: 'question', age: '8m', rank: 1.5, blocks: 'Holds the upload to the distributor', ask: 'Five things before the upload to the distributor',
        line: 'The release sheet is filled in from the session files. Five answers are missing that only you have; I made them five steps.', asked: 'Get Low Tide ready for the distributor.',
        checks: [['ok', 'Tracks', '5 titles, lengths and order read from the mixes'], ['ok', 'Credits', 'Writers and players read from the session notes'], ['warn', 'Not uploaded', 'Nothing has reached the distributor yet']], ev: [], opts: [dSend(5)],
        steps: [
          { id: 'date', kind: 'choice', head: 'Release date', q: 'Which release date?', help: 'The distributor asks for five weeks before the date.', opts: [{ label: 'Friday 15 January', hint: 'Upload by 11 December.', rec: true }, { label: 'Friday 29 January', hint: 'Two more weeks for the press.' }] },
          { id: 'isrc', kind: 'value', head: 'ISRC', q: 'Your ISRC prefix', help: 'Five characters from your rights society, as on your last release.', hold: 'As FR-9W1', link: 'Open the rights society' },
          { id: 'split', kind: 'choice', head: 'Shares', q: 'Who wrote “Salt”?', help: 'Your session notes say “Malo wrote the chorus”.', opts: [{ label: 'Noa 50%, Malo 50%', hint: 'As on “Harbour Lights”.', rec: true }, { label: 'Noa 70%, Malo 30%', hint: 'The chorus only.' }] },
          { id: 'blurb', kind: 'text', head: 'Description', q: 'The few lines shops and playlists show', help: 'The thread drafted it from your notes.', draft: 'Five songs written in a harbour town in winter. Slow drums, a piano slightly out of tune, and the sea when it is not there.' },
          { id: 'presave', kind: 'choice', head: 'Pre-save', q: 'Open the pre-save link once the upload is accepted?', help: 'It goes to the 2,340 people on your newsletter.', opts: [{ label: 'Yes, with the December newsletter', hint: 'On Friday 4 December.', rec: true }, { label: 'Not yet', hint: 'You open it yourself.' }] }] },
      { id: 'cover', p: 'ep', g: 'release', t: 'cover', kind: 'question', age: '50m', rank: 2, layout: 'focus', undoable: true, ask: 'Which cover for Low Tide?',
        line: 'Three directions from your brief, “the harbour at night, when the water is gone”. Each one is exported at 3000 px and checked at the size of a phone’s playlist.', asked: 'Make three cover ideas for the record.',
        checks: [['ok', 'Sizes', '3000 px square for each, down to 64 px'], ['ok', 'Smallest size', 'Mudflat and Lighthouse still read at 64 px; Tide table blurs'], ['warn', 'Seen by', 'Nobody outside this thread has seen them yet']], ev: [],
        opts: [
          { label: 'Mudflat', hint: 'The empty harbour, a boat on its side, one orange light.', does: 'Chosen', rec: true, primary: true, visual: 'cover:mud',
            long: ['The harbour seen at low tide: a boat lying on the mud and one orange lamp on the quay. It is the picture the songs keep coming back to.', 'It keeps its shape at 64 px because it is three flat planes and one point of colour.'],
            facts: [['At 64 px', 'Reads'], ['Colours', 'Slate, and one orange light'], ['Like other covers', 'Nothing close found']] },
          { label: 'Lighthouse', hint: 'A yellow beam across a black page.', does: 'Chosen', visual: 'cover:light',
            long: ['A lighthouse and its beam, black and yellow. It is the strongest of the three in a playlist: the eye goes to it first.', 'It is also an image many records by the sea already use.'],
            facts: [['At 64 px', 'Reads'], ['Colours', 'Black and yellow'], ['Like other covers', 'A common idea']] },
          { label: 'Tide table', hint: 'A week of tide times, set like a printed table.', does: 'Chosen', visual: 'cover:table',
            long: ['The tide times of the week the record was written, set as a printed table on cream paper, with one blue dot for the lowest tide.', 'On a shelf of vinyl it is the most its own. At 64 px the lines of figures merge into grey bands.'],
            facts: [['At 64 px', 'Blurs'], ['Colours', 'Ink on cream, one blue dot'], ['Like other covers', 'Nothing close found']] }] },
      { id: 'lyon', p: 'live', g: 'tour', t: 'lyon', kind: 'question', age: '1h', due: 'They ask by Friday', rank: 3, ask: 'Take the 14 March date in Lyon?',
        line: 'Le Hublot offers a Saturday. It comes two days after Grenoble, with the 13th free in between.', asked: 'Book eight dates for the spring.',
        ev: [{ type: 'compare', cols: ['', 'Fee', 'Room', 'Travel and bed', 'Left for you'], rows: [['Le Hublot, Lyon · Sat 14 March', '€600', '180 standing', '€140', '€460'], ['Grenoble, confirmed · Thu 12 March', '€450', '120 seated', '€95', '€355'], ['Your 2025 dates, on average', '€380', '—', '€110', '€270']], note: 'The 13th is free: a day off, or a house show on the way.' }],
        opts: [{ label: 'Yes, take it', hint: 'Answers today and puts it in your calendar.', does: 'Confirmed', rec: true, primary: true }, { label: 'Yes, and ask for a bed', hint: 'Asks them to put you up; saves about €70.', does: 'Sent' }, { label: 'No', hint: 'Declines politely and keeps the contact.', does: 'Declined' }] },
      { id: 'works', p: 'money', g: 'works', t: 'works', kind: 'approve', age: '2h', rank: 4, ask: 'Declare four songs to the rights society?',
        line: 'The four songs of Low Tide not yet registered, with writers and shares from your session notes. Once declared, a share only changes if both writers sign.', asked: 'Standing goal: every new song registered before it is released.',
        checks: [['ok', 'Titles and lengths', 'Read from the final mixes'], ['ok', 'Writers', 'As in the session notes'], ['warn', 'One share', '“Salt” is set at 50/50; your notes say “Malo wrote the chorus”.']],
        ev: [{ type: 'doc', title: 'Declarations-Low-Tide.pdf', sub: 'Four works, as they will be declared', rows: [['Salt', 'Noa 50% · Malo 50%'], ['Slack Water', 'Noa 100%'], ['The Long Quay', 'Noa 100%'], ['Neap', 'Noa 100%']] }],
        opts: [{ label: 'Declare all four', hint: 'Sent today; the society answers within a week.', does: 'Declared', primary: true }, { label: 'Hold “Salt”', hint: 'Declares the other three and waits for the shares.', does: 'Declared 3', rec: true }, { label: 'Later', hint: 'Nothing is sent.', later: true }] },
      { id: 'render', p: 'ep', g: 'release', t: 'stems', kind: 'stopped', age: '1h 40m', rank: 5, ask: 'The stems render stopped: the sessions disk is full. Move the 2024 takes and resume?',
        line: 'Rendering 28 stems needs 61 GB, and 9 GB are left. 140 GB of takes from 2024 are already in the nightly backup.',
        ev: [{ type: 'stopped', error: 'No space left on “Sessions” at 16:02, during stem 12 of 28.', rows: [['Render stems and instrumentals', '11 of 28 rendered, all kept'], ['Sessions disk', '9 GB free of 2 TB']] }],
        opts: [{ label: 'Move the 2024 takes and resume', hint: 'They go to the archive disk; nothing is deleted. The render starts again at stem 12.', does: 'Resumed', rec: true, primary: true }, { label: 'Render to the laptop', hint: 'Slower: about three hours.', does: 'Resumed' }, { label: 'Later', hint: 'The eleven stems done are kept.', later: true }],
        rule: 'Move takes older than a year to the archive when the disk passes 90%' },
      { id: 'newsletter', p: 'fans', g: 'monthly', t: 'december', kind: 'review', age: '3h', due: 'Goes out Fri 4 Dec', rank: 6, ask: 'Schedule the December newsletter for 2,340 people?',
        line: 'Drafted from your voice notes of last week and four photos from the studio. It announces the date and the pre-save.', asked: 'Standing goal: a newsletter on the first Friday of each month.',
        checks: [['ok', 'Links', 'All five links open'], ['ok', 'Length', 'About two minutes to read'], ['warn', 'Date', 'It says 15 January. The release date is not confirmed yet.']],
        ev: [{ type: 'mails', mails: [{ to: '2,340 subscribers', org: 'Newsletter', subject: 'Low Tide, 15 January', body: 'Hello,\n\nThe record is finished. Five songs, written last winter in a town where the sea leaves twice a day.\n\nIt is called Low Tide and it comes out on 15 January. You can save it now, so it is there that morning.\n\nI will play it whole in March: Grenoble on the 12th, and more dates soon.\n\nThank you for waiting,\nNoa' }] }],
        opts: [{ label: 'Schedule it for Friday 4 December', hint: 'At 09:00, from your newsletter account.', does: 'Scheduled', primary: true }, { label: 'Edit it', hint: 'Opens the draft.', ask: true }, { label: 'Later', hint: 'It stays a draft.', later: true }] }],
    landed: [
      { id: 'l1', p: 'ep', t: 'cover', verb: 'Done', what: '3 covers', title: 'Three cover ideas, exported at every size', at: '16:52', by: 'echo', note: 'Three directions from your brief, each at 3000 px and checked at 64 px.', fresh: true },
      { id: 'l2', p: 'money', t: 'q3', verb: 'Done', what: '€412.60', title: 'Third-quarter royalties', at: '11:45', by: 'you', note: 'Both statements match your plays within 1%. You approved the report of 212 plays missing from a radio.' },
      { id: 'l3', p: 'live', t: 'venues', verb: 'Sent', what: '20 mails', title: 'Booking mails to twenty venues', at: '10:20', by: 'you', note: 'You read them at 10:15. They left from your mailbox.' },
      { id: 'l4', p: 'ep', t: 'mixes', verb: 'Done', what: '5 mixed', title: 'Bounce the five final mixes', at: 'Sun 19:30', by: 'echo', note: 'Five mixes at 24 bit, 48 kHz, named and in the release folder.' },
      { id: 'l5', p: 'library', t: 'night', verb: 'Done', what: '48 tagged', title: 'Takes of Sunday 22 November', at: 'Sun 23:40', by: 'echo', note: '48 takes named by song, tagged by tempo and key, and in the backup.' }],
    decided: [
      { id: 'd1', p: 'ep', at: '16:02', text: 'Kept the eleven stems already rendered.', why: 'They are complete; only the twelfth was cut.', undo: 'Render all 28 again' },
      { id: 'd2', p: 'money', at: '11:40', text: 'Counted plays shorter than 30 seconds as not paid.', why: 'It is the rule of both services.', undo: 'Count them' },
      { id: 'd3', p: 'live', at: '10:40', text: 'Put Grenoble, 12 March, in your calendar.', why: 'The venue confirmed in writing.', undo: 'Remove it' },
      { id: 'd4', p: 'library', at: 'Sun 23:12', text: 'Tagged 48 new takes by tempo and key.', why: 'Read from the audio, by your naming rule.', undo: 'Remove the tags' }],
    convo: {
      home: [{ r: 'echo', at: '13:10', brief: 'Midday', key: 'b1', text: 'Two threads are going, and nothing waits on you. Grenoble confirmed for 12 March.' },
        { r: 'user', at: '17:27', text: 'did the second master come in?' }, { r: 'echo', at: '17:28', to: 'ep', text: 'It just did. The low end is 2 dB lower, as you asked, and nothing clips.', item: 'master' },
        { r: 'user', at: '17:31', text: 'ok. anything urgent?' }, { r: 'echo', at: '17:31', text: 'Nothing has a date before Friday, when Lyon wants an answer. The stems render is stopped until you say where to make room.', item: 'render' },
        { r: 'echo', at: '17:42', brief: 'Coming back', key: 'b2', text: '' }],
      ep: [{ r: 'echo', at: '16:02', text: 'The stems render stopped at 12 of 28: the sessions disk is full. I kept the eleven that are done.', decided: 'd1' }, { r: 'echo', at: '16:03', text: 'Making room means moving your files, so that one is yours.', item: 'render' },
        { r: 'echo', at: '16:52', text: 'Three covers are ready.', item: 'cover' }, { r: 'echo', at: '17:28', text: 'The second master of “Harbour Lights” is in and measured.', item: 'master' }, { r: 'echo', at: '17:34', text: 'The release sheet is filled in. Five answers are missing.', item: 'upload' }],
      live: [{ r: 'echo', at: '10:40', text: 'Grenoble confirmed for 12 March.', decided: 'd3' }, { r: 'echo', at: '16:42', text: 'Lyon answered with an offer for the 14th.', item: 'lyon' }],
      money: [{ r: 'echo', at: '11:40', text: 'Both statements are read. Plays under 30 seconds are not paid by either service, so I left them out.', decided: 'd2' }, { r: 'echo', at: '15:42', text: 'Four songs of the record are not registered yet.', item: 'works' }],
      fans: [{ r: 'echo', at: '14:42', text: 'The December letter is drafted from your voice notes.', item: 'newsletter' }],
      library: [{ r: 'echo', at: 'Sun 23:12', text: '48 takes from Sunday are named, tagged and in the backup.', decided: 'd4' }] },
    widgets: {
      tracks: { title: 'Low Tide', icon: 'headphones', src: 'From the goal', size: 'l', say: 'One master is approved and one waits on you. The three other songs are mastered on Thursday.', body: () => dWl([['Harbour Lights', '3:48 · master 2', 'wait', 'Waits on you'], ['Salt', '4:12 · master 1', 'ok', 'Approved'], ['Slack Water', '2:57 · mixed', 'wait', 'Mastering on Thu'], ['The Long Quay', '5:03 · mixed', 'wait', 'Mastering on Thu'], ['Neap', '3:31 · mixed', 'wait', 'Mastering on Thu']]) },
      streams: { title: 'Plays', icon: 'activity', src: 'Streaming figures', size: 'l', say: '18,420 plays in the last thirty days, from 2,116 listeners. The best day was 14 November.', body: () => dChart('18,420', 'plays in 30 days · 2,116 listeners', [520, 540, 498, 610, 655, 590, 572, 560, 601, 640, 688, 702, 660, 640, 615, 598, 630, 671, 705, 690, 884, 760, 702, 668, 641, 622, 610, 596, 588, 604], '') },
      countdown: { title: 'Release day', icon: 'flag', src: 'From the goal', size: 's', say: '53 days until Low Tide is out. One of six checks is met, and the upload is due by 11 December.', body: () => dStat('53 days', 'until Friday 15 January', [['Ready', '1 of 6'], ['Upload by', 'Fri 11 Dec']]) },
      calendar: { title: 'Calendar', icon: 'calendar', src: 'Your calendar', size: 'm', say: 'The open mic at Le Phare is at half past eight. On Thursday at two, the mastering session.', body: () => dCal([['10:00', 'Piano lesson, Tom', '', 'past'], ['14:00', 'Rehearsal with Malo', '', 'past'], [0, 0, 0, 'now'], ['20:30', 'Open mic, Le Phare'], ['Thu', 'Mastering session', '14:00, three songs', 'tomorrow']]) },
      gigs: { title: 'Spring dates', icon: 'mic', src: 'From the goal', size: 'm', say: 'Grenoble is confirmed for 12 March. Lyon waits on you, and eighteen venues have not answered yet.', body: () => dWl([['Grenoble · Thu 12 March', '120 seated · €450', 'ok', 'Confirmed'], ['Lyon · Sat 14 March', '180 standing · €600', 'wait', 'Waits on you'], ['18 other venues', 'Asked this morning', 'run', 'No answer yet']]) },
      royalties: { title: 'Royalties', icon: 'wallet', src: 'Statements, read only', size: 's', say: '€412.60 for the third quarter, paid on 15 December. Most of it comes from streaming.', body: () => dStat('€412.60', 'third quarter · paid on 15 December', [['Streaming', '€268.10'], ['Radio', '€96.50'], ['Live', '€48.00']]) },
      fans: { title: 'Newsletter', icon: 'letter', src: 'Newsletter service', size: 's', say: '2,340 people get your newsletter, 38 more than a month ago. The next one goes out on 4 December.', body: () => dStat('2,340', 'subscribers · 38 new this month', [['Opened in November', '61%'], ['Next letter', 'Fri 4 Dec']]) } },
    board: ['brief', 'byproject', 'landed', 'running', 'decided', 'next', 'tracks', 'calendar', 'streams', 'gigs', 'countdown', 'royalties', 'fans', 'radio'],
    boards: [['release', 'Release', ['tracks', 'countdown', 'streams', 'fans']]],
    projectWidgets: { ep: ['tracks', 'countdown', 'streams'], live: ['gigs', 'calendar'], money: ['royalties'], fans: ['fans', 'streams'], library: [] },
    lexicon: { ep: ['master', 'cover', 'stems', 'mix', 'release', 'record', 'distributor', 'low tide'], live: ['gig', 'tour', 'venue', 'lyon', 'grenoble', 'date'], money: ['royalties', 'declare', 'rights', 'invoice', 'bank'], fans: ['newsletter', 'fans', 'subscribers'], library: ['takes', 'library', 'backup', 'samples'] },
    heard: ['did the second master come in?', 'how many plays this week?', 'answer Lyon on Thursday if I have not'],
    standup: 'ep',
  }),
};

function applyDemo(id) {
  const d = DEMOS[id]();
  const refill = (list, next) => list.splice(0, list.length, ...next);
  const reset = (object, next = {}) => { Object.keys(object).forEach((k) => delete object[k]); Object.assign(object, next); };
  Object.assign(WHO, d.who);
  NOW.next = d.next;
  refill(ACCOUNTS, d.accounts); refill(MACHINES, d.machines); refill(CONNECTIONS, d.connections);
  refill(P, d.projects); refill(LOOSE, d.loose); refill(ITEMS, d.items); refill(LANDED, d.landed); refill(DECIDED, d.decided);
  reset(CONVO, d.convo);
  P.forEach((p) => { if (!CONVO[p.id]) CONVO[p.id] = []; });
  CONVO.home.filter((m) => m.key === 'b2').forEach((m) => { let text = ''; Object.defineProperty(m, 'text', { enumerable: true, configurable: true, get: () => text || (text = briefingText(brById('back'))), set: (value) => { text = value; } }); });
  refill(REPLIES, ['Noted. I split that into one thread and will bring you only what is yours to decide.', `On it. It runs on the ${machine('pluto').name}, so it keeps going when your laptop is shut.`, 'Done. I added it to the goal as a check, so the loop looks at it each run.']);
  /* The board: the widgets built into Echo stay; the others are this demo's. */
  Object.keys(WIDGETS).forEach((k) => { if (!WIDGETS[k].builtin && k !== 'radio') { delete WIDGETS[k]; delete SPOKEN[k]; } });
  Object.entries(d.widgets).forEach(([k, w]) => { WIDGETS[k] = w; SPOKEN[k] = () => w.say; });
  SPOKEN.next = () => `Next: ${NOW.next[0][1]}, ${NOW.next[0][0].charAt(0).toLowerCase()}${NOW.next[0][0].slice(1)}.`;
  reset(BOARD, { 'home:today': d.board });
  BOARDS.home = [['today', 'Board'], ...d.boards.map(([key, name]) => [key, name])];
  d.boards.forEach(([key, , list]) => { BOARD[`home:${key}`] = list; });
  reset(PROJECT_WIDGETS, d.projectWidgets); reset(HIDDEN); reset(SIZES); reset(RUNS); reset(SUGGESTED); reset(WVERSIONS);
  reset(LEXICON, d.lexicon); refill(HEARD, d.heard);
  const standup = BRIEFINGS.find((b) => b.id === 'standup');
  if (standup) Object.assign(standup, { name: `${proj(d.standup).name} check-in`, scope: d.standup });
  INSTALL[0] = `Connecting to ${WHO.login}@mini over SSH`; INSTALL[4] = `Pairing it with your hub on the ${machine('pluto').name}`;
  const steps = ITEMS.find((i) => i.steps);
  TOUR[2][1] = `Open “${steps.ask}”. A thread answered with a to-do list; the orchestrator made it ${COUNT[steps.steps.length].toLowerCase()} steps, each with the input it needs.`;
  TOUR[4][1] = TOUR[4][1].replace('Loftline', P[0].name);
  TOUR[8] = ['Proof that fits the work', 'Documents, mails, payments, comparisons and pictures are shown with each action, as a diff is for code.'];
  TOUR[10][1] = 'In the bar at the top: all clear, every account at its limit, and a first run. Phone shows the same list away from the desk. ? lists every key.';
}

/* A demo's situations: the ones that need no story of their own. */
function applyDemoScenario() {
  if (!['clear', 'limit', 'first'].includes(S.scenario)) S.scenario = 'day';
  if (S.scenario === 'clear') {
    ITEMS.forEach((i) => { i.hidden = true; });
    P.forEach((p) => p.goals.forEach((g) => g.criteria.forEach((c) => { if (c.state === 'you') c.state = 'working'; })));
    CONVO.home = [{ r: 'echo', at: NOW.time, text: `Nothing is waiting on you. ${firstCap(word(working().length, 'thread'))} ${working().length === 1 ? 'is' : 'are'} working, and I will bring you the first one that needs a call.` }];
  }
  if (S.scenario === 'limit') {
    ACCOUNTS.forEach((a) => { if (!a.out) { a.session = 100; a.resets = '19:00'; } });
    const n = working().length;
    ITEMS.push({ id: 'alllimit', p: 'system', g: null, t: null, kind: 'stopped', age: '6m', rank: -1, ask: 'Every account is at its limit. Wait until 19:00?', line: `${firstCap(word(n, 'thread'))} ${n === 1 ? 'is' : 'are'} paused. Nothing is lost: each one resumes from its last step.`, ev: [{ type: 'accounts' }],
      opts: [{ label: 'Wait until 19:00', hint: 'They resume by themselves.', rec: true, does: 'Waiting' }, { label: 'Sign in another account', hint: 'Paused threads move to it at once.', does: 'Opened' }, { label: 'Later', hint: 'Same as waiting, and this stays in your list.', later: true }] });
    CONVO.home.push({ r: 'echo', at: '17:36', text: `${ACCOUNTS[0].name} and ${ACCOUNTS[1].name} reached their limits within a minute of each other. I paused everything rather than drop a step.`, item: 'alllimit' });
  }
  if (S.scenario === 'first') {
    P.length = 0; LOOSE.length = 0; LANDED.length = 0; DECIDED.length = 0; MACHINES.length = 1; CONNECTIONS.length = 0;
    ITEMS.forEach((i) => { i.hidden = true; }); Object.keys(CONVO).forEach((k) => { CONVO[k] = []; });
    ACCOUNTS.forEach((a) => { if (a.id !== 'ai') { a.out = true; a.plan = 'Not signed in'; MACHINES[0].signed[a.id] = false; } });
    MACHINES[0].note = 'The only machine so far. Add one that stays on for long runs.';
  }
}

S.demo = DEMOS[LAUNCH.get('demo')] ? LAUNCH.get('demo') : 'builder';
if (S.demo !== 'builder') applyDemo(S.demo);
TOUR.push(['Other demos', 'In the bar at the top, Demo shows the same product with other work in it: a builder, a small company, a home and a musician.']);
{
  const bar = document.getElementById('mockbar');
  bar.dataset.demo = S.demo;
  bar.querySelector('.mname').insertAdjacentHTML('afterend', `<div class="mgrp"><span>Demo</span><div class="mseg" data-opt="demo">${DEMO_NAMES.map(([k, label]) => `<button data-v="${k}">${label}</button>`).join('')}</div></div>`);
}
