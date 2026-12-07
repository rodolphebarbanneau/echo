/* ── The words for what waits, and the cases the pages need to show ── */

/* "Input" rather than T3 Code's "Question". A plan is reviewed before its work starts (T3 Code's "Plan Ready"),
   so it joins Review. "Failed" is T3 Code's word for a run that stopped. */
KIND.question.label = 'Input';
KIND.approve.label = 'Approval';
KIND.stopped.label = 'Failed';
Object.assign(KIND.plan, { label: 'Review', tone: 'emerald' });

/* More icons. */
Object.assign(ICONS, {
  eyeOff: '<path d="M10.7 5.1A10.7 10.7 0 0 1 12 5c7 0 10 7 10 7a13.2 13.2 0 0 1-1.7 2.7"/><path d="M6.6 6.6A13.5 13.5 0 0 0 2 12s3 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="m2 2 20 20"/>',
  resize: '<path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/>',
  split: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18M15 3v18"/>',
  rows: '<rect width="18" height="7" x="3" y="3" rx="1.5"/><rect width="18" height="7" x="3" y="14" rx="1.5"/>',
  tiles: '<rect width="7" height="9" x="3" y="12" rx="1.5"/><rect width="7" height="9" x="14" y="12" rx="1.5"/><path d="M3 5h18M3 8h11"/>',
  focus: '<rect width="18" height="13" x="3" y="3" rx="2"/><path d="M8 21h8M12 16v5"/>',
});

/* A thread that drew three app icons for Banter: the case for options that are pictures. */
proj('banter').threads.splice(2, 0, { id: 'icon', g: 'testflight', title: 'App icon for the first build', st: 'idle', model: 'Opus 5.5', acct: 'ai', machine: 'pc', ago: '25m', branch: 'design/app-icon' });

ITEMS.push(
  {
    id: 'icon', p: 'banter', g: 'testflight', t: 'icon', kind: 'question', age: '25m', rank: 2.5, layout: 'focus', undoable: true,
    ask: 'Which icon for the first TestFlight build?',
    line: 'Three directions from your brief, “a room to talk in”. Each one is exported at every size the App Store asks for and checked on a light and a dark home screen.',
    asked: 'Make an app icon for Banter before the first build.',
    checks: [['ok', 'Sizes', 'All 9 sizes exported for each, from 1024 down to 40 px'], ['ok', 'Smallest size', 'Room and Letter still read at 40 px; Waves blurs below 60 px'], ['warn', 'Seen by', 'Nobody outside this thread has seen them yet']],
    ev: [],
    opts: [
      { label: 'Room', hint: 'A doorway with a sound inside it. The most its own of the three.', does: 'Chosen', rec: true, primary: true, visual: 'icon:room',
        long: ['A doorway seen from outside, with one sound wave leaving it. It reads as “a place where people talk” before it reads as “audio”, which is what the brief asked for.', 'It keeps its shape at 40 px, on both home screens, because it is two flat shapes and no line thinner than 6 px at full size.'],
        facts: [['At 40 px', 'Reads'], ['Colours', 'Pink on ink, as the app'], ['Like other apps', 'Nothing close found in the store']] },
      { label: 'Waves', hint: 'Three sound waves in a speech bubble. Says what the app does at a glance.', does: 'Chosen', visual: 'icon:waves',
        long: ['A speech bubble holding three sound waves. Anyone sees “voice” at once, which helps testers find it on a full phone.', 'It is also what many recording and voice apps already use, and the three thin waves merge into one shape below 60 px on the light home screen.'],
        facts: [['At 40 px', 'Blurs on light'], ['Colours', 'White on pink'], ['Like other apps', '14 similar icons in the store']] },
      { label: 'Letter', hint: 'A bold lower-case b, cut by a sound wave. Plain, and easy to grow into a logo.', does: 'Chosen', visual: 'icon:letter',
        long: ['The first letter in a heavy weight, with a wave cut through its bowl. It is the simplest to turn into a logo for the site and the store page later.', 'On its own it says little about what the app does, so its name has to do that work until people know it.'],
        facts: [['At 40 px', 'Reads'], ['Colours', 'Ink on pink'], ['Like other apps', 'A few single-letter icons, none with a wave']] },
    ],
    side: [['Which one reads best at 40 px?', 'Room and Letter. Both keep their shape on a light and a dark home screen. Waves turns into one pink blot below 60 px on the light one.'], ['Can I see them on my own phone first?', 'Yes. The thread can upload one build with all three as alternate icons, visible to your phone only. Uploading needs your approval, so it would come back here as an Approval.']],
  },
  {
    id: 'domain', p: 'portfolio', g: null, t: 'site', kind: 'approve', age: '2h', rank: 8, snoozed: 'Tomorrow 09:00',
    ask: 'Renew alexmartin.example for three years, €38.97?',
    line: 'It expires on 4 December. The registrar charges the card it already has on file.',
    ev: [{ type: 'pay', from: 'Card ···· 4821', to: 'Your registrar', amount: '€38.97', ref: 'alexmartin.example, 3 years', when: 'On renewal', after: 'Renewed until 4 December 2029.' }],
    opts: [{ label: 'Renew for three years', hint: '€38.97, until December 2029.', does: 'Renewed', primary: true }, { label: 'Renew for one year', hint: '€14.99, until December 2027.', does: 'Renewed' }, { label: 'Let it expire', hint: 'The site goes offline on 4 December.', does: 'Let go' }],
  },
);

/* The flight, when each option has to show its day. */
Object.assign(itemOf('flight'), { layout: 'columns' });
const FLIGHT_DAYS = [
  { day: 'Sat 13 Feb', legs: [[8.25, 11.08, 'fly']], land: 11.08, label: 'Lands 11:05' },
  { day: 'Sat 13 Feb', legs: [[14.67, 17, 'fly'], [17, 17.92, 'stop'], [17.92, 19.92, 'fly']], land: 19.92, label: 'Lands 19:55', stop: 'Lisbon, 55 min' },
  { day: 'Fri 12 Feb', legs: [[19.33, 22.17, 'fly']], land: 22.17, label: 'Lands 22:10' },
];
itemOf('flight').opts.forEach((o, n) => Object.assign(o, [
  { visual: 'day:0', long: ['You leave Orly at 08:15 and land at 11:05, with the afternoon in Funchal. The car desk is open until 20:00, so nothing depends on the flight being on time.', 'Two cabin bags are included. A hold bag is €35 each way.'], facts: [['For two', '€412'], ['In the air', '2 h 50, direct'], ['Changes', '€60 a person, until the day before']] },
  { visual: 'day:1', long: ['€74 less, with a stop of 55 minutes in Lisbon. You land at 19:55, five minutes before the car desk closes.', 'If the Lisbon leg is late, the car waits until the next morning and you take a taxi to the hotel, €35.'], facts: [['For two', '€338'], ['In the air', '4 h 20, one stop'], ['Changes', 'None. Refund of the taxes only']] },
  { visual: 'day:2', long: ['You leave on Friday after work and land at 22:10. The car desk is closed by then, so you take a taxi and collect the car on Saturday.', 'It adds a night at the hotel, €96, booked by the same thread if you choose it.'], facts: [['For two', '€476, plus €96 for the night'], ['In the air', '2 h 50, direct'], ['Changes', '€60 a person, until the day before']] },
][n]));
itemOf('flight').side = [['Can I change the date later on the direct one?', 'Yes, for €60 a person until the day before you fly. The Lisbon fare cannot be changed; cancelling it only refunds the taxes, €41 for two.'], ['Which one would you take?', 'Saturday 08:15. The €74 saved on the Lisbon flight is about what a late landing costs you in a taxi and a lost evening, and it cannot be changed.']];
itemOf('flight').seed = [0];

/* The export question, when each answer needs its consequences spelled out. */
Object.assign(itemOf('export'), { layout: 'list', undoable: true });
itemOf('export').opts.forEach((o, n) => Object.assign(o, [
  { long: ['Banter talks to its server over HTTPS through iOS’s own networking, and ships no encryption library of its own. Apple counts that as exempt.', 'The thread sets `ITSAppUsesNonExemptEncryption` to NO in the app’s settings. App Store Connect then stops asking at every build. Nothing is filed with Apple or anyone else.'], facts: [['To file', 'Nothing'], ['Each build', 'No more questions'], ['Changes', 'One line in app.json']] },
  { long: ['Choose this only if Banter ships its own cipher or a library that brings one. The code shows neither today.', 'You would send a yearly self-classification report to the US Bureau of Industry and Security, by 1 February, and answer the export questions for every build.'], facts: [['To file', 'A report every year'], ['Each build', 'Questions to answer'], ['Changes', 'None to the code']] },
  { long: ['The recordings are plain files in the app’s folder today. iOS Data Protection can lock them while the phone is locked, and it is the phone’s own encryption, so the answer above stays No.', 'A thread does it first, then sets the same declaration. It delays the first build by the time that thread takes and its review.'], facts: [['To file', 'Nothing'], ['Each build', 'No more questions'], ['Changes', 'app/store/recordings.ts, then app.json']] },
][n]));
itemOf('export').side = [['What does Apple do with this answer?', 'It reads one key from the app’s settings. With No, App Store Connect stops asking at each build. Apple can ask for proof later; the thread’s findings stay attached to this answer.'], ['Does encrypting the recordings change the answer?', 'No. Data Protection is the phone’s own encryption, so the answer stays No, and the recordings stop being readable from a backup of the phone.']];

itemOf('vat').side = [['What if I leave the train ticket out?', 'The VAT you get back on purchases drops by €10.80, so you pay €3,250.80. Nothing else changes, and the thread prepares that version if you choose option 2.'], ['Why file a day early?', 'If the tax site rejects anything, you still have a day to fix it. The money leaves on the day you file, so filing early costs you one day of €3,240.00 in the account.']];
itemOf('perf').side = [['Was it measured on pluto as well?', 'Not yet. 21.4 to 12.8 ms is from This PC. The bake on pluto starts after the merge, and its frame times are added to the goal.'], ['What if the bake shows a slowdown?', 'Reverting #147 is a single commit, and the thread that wrote it is still open with its notes.']];
itemOf('push').side = [['What could break if I push now?', 'CI would run on macOS and Linux for the first time with these commits. No real sync has run against a copy yet, which is what option 1 tries.']];
itemOf('limit').side = [['Will they redo the steps they already did?', 'No. Each one resumes from its last finished step, with its copy of the repository as it was.']];

/* What each decision keeps while it is open: its chat, where it is read, and where its list is. */
Object.assign(S, { chats: {}, focusAt: {}, listAt: {} });

/* Setting something aside is Snooze, beside the answers, so no answer is "later". */
ITEMS.forEach((i) => { i.opts = i.opts.filter((o) => !o.later); });
Object.assign(itemOf('perf'), { undoable: true });

/* ── What the list needs to show every group — a thread with no project at work, projects set aside, and a
      situation with many projects ── */
Object.assign(ICONS, {
  alarm: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2"/><path d="M5 3 2 6"/><path d="m22 6-3-3"/><path d="M6.38 18.7 4 21"/><path d="M17.64 18.67 20 21"/>',
  chart: '<path d="M18 20V10"/><path d="M12 20V4"/><path d="M6 20v-6"/>',
});
Object.assign(LOOSE.find((t) => t.id === 'heatpump'), { st: 'working', elapsed: 7, steps: ['Read both quotes side by side', 'Look up the COP figures of both models', 'Work out ten years of running costs'] });
Object.assign(LOOSE.find((t) => t.id === 'licenses'), { landed: 'Settled 2d' });
Object.assign(proj('meridian'), { settled: '4w' });
Object.assign(proj('letterhead'), { settled: '5w' });
Object.assign(proj('quill'), { snoozed: 'Monday 09:00' });

/* "Many projects": forty more, most of them quiet, a few at work, so the list and the menu show how they scale. */
const MANY = ['atelier-nord', 'billing-service', 'blog', 'brand-refresh', 'car-lease', 'client-portal', 'conference-talk', 'data-export', 'design-system', 'dotfiles', 'expense-reports',
  'family-photos', 'garden', 'grant-application', 'home-network', 'house-move', 'infra-terraform', 'interview-loop', 'invoice-parser', 'kitchen-renovation', 'landing-page', 'mobile-api',
  'newsletter', 'onboarding-docs', 'payroll', 'pension', 'podcast', 'recipes', 'research-notes', 'school-forms', 'search-index', 'security-audit', 'side-project', 'status-page',
  'support-bot', 'tax-2025', 'team-offsite', 'thesis-review', 'translations', 'wedding'];
function addManyProjects() {
  const colours = ['#f472b6', '#60a5fa', '#34d399', '#fbbf24', '#a78bfa', '#fb7185', '#2dd4bf', '#9ca3af'];
  MANY.forEach((name, n) => {
    const live = n % 9 === 2;
    const ago = live ? `${n + 3}m` : n % 4 === 0 ? `${(n % 6) + 1}d` : `${(n % 5) + 1}w`;
    const threads = live ? [{ id: 'run', title: `Tidy ${name} before the next review`, st: 'working', elapsed: 4 + n, steps: ['Read the open issues', 'Run the tests', 'Write the summary'], g: null, ago }] : [];
    CONVO[`many-${n}`] = [];
    P.push({ id: `many-${n}`, name, mono: name.slice(0, 2).toUpperCase(), color: colours[n % colours.length], kind: 'code', ago, quiet: !live, repos: [{ id: name, name }], machines: ['pc'], connections: ['github'], goals: [], threads });
  });
}
