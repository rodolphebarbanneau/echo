/* The world the mock-up shows: a builder's projects, the threads at work in them and what waits on the person.
   Every name in it is invented. */
const NOW = { day: 'Monday 23 November', short: 'Mon 23 Nov', time: '17:42', since: '13:10', away: '4 h 32 min',
  next: [['19:00', 'claude-two and claude-one start a new session'], ['Tomorrow 07:30', 'Accounting loop'], ['Tomorrow 08:00', 'Mail loop: replies drafted'], ['Tomorrow', 'VAT return due'], ['Wed 25 Nov', 'The 08:15 fare to Funchal stops being held']] };

const ACCOUNTS = [
  { id: 'ai', name: 'claude-one', provider: 'claude', plan: 'Claude Max', session: 62, week: 41, resets: '19:00', weekResets: 'Thursday' },
  { id: 'io', name: 'claude-two', provider: 'claude', plan: 'Claude Max', session: 100, week: 58, resets: '19:00', weekResets: 'Saturday', full: true },
  { id: 'agent', name: 'claude-team', provider: 'claude', plan: 'Claude Team', session: 23, week: 12, resets: '21:30', weekResets: 'Monday' },
  { id: 'codex', name: 'Codex', provider: 'codex', plan: 'Not signed in', session: 0, week: 0, out: true },
];
const account = (id) => ACCOUNTS.find((a) => a.id === id);

const MACHINES = [
  { id: 'pc', name: 'This PC', os: 'Windows 11 Pro', icon: 'monitor', state: 'online', via: 'This computer', t3: '0.1.11', always: false,
    signed: { ai: true, io: true, agent: true, codex: false }, repos: [14, 14], free: '186 GB free of 512', secrets: [4, 4], note: 'Sleeps when the lid closes: long runs stop with it.' },
  { id: 'pluto', name: 'pluto', os: 'Ubuntu 24.04 server', icon: 'server', state: 'online', via: 'Tailscale', t3: '0.1.10', always: true, update: '0.1.11',
    signed: { ai: true, io: false, agent: true, codex: false }, repos: [6, 14], free: '148 GB free of 240', secrets: [3, 4], note: 'Always on. Good for loops and long runs.' },
];
const machine = (id) => MACHINES.find((m) => m.id === id) || MACHINES[0];

/* A thread's `st` is what T3 Code reports; what waits on the person is carried by ITEMS, which point back at it. */
const P = [
  {
    id: 'loftline', name: 'Loftline', mono: 'LO', color: '#34d399', kind: 'code', ago: '2m',
    repos: [{ id: 'app', name: 'loftline/loftline' }, { id: 'infra', name: 'loftline/infra' }, { id: 'console', name: 'loftline/console' }, { id: 'website', name: 'loftline/website' }, { id: 'viewer', name: 'loftline/viewer' }],
    machines: ['pc', 'pluto'], connections: ['github', 'bitwarden', 'sentry'],
    goals: [
      { id: 'viewer', name: 'Viewer review: every finding fixed', repo: 'viewer', loop: { on: true, every: 'when a thread ends', last: '17:30' },
        criteria: [
          { text: 'Review viewer core, lights, floors, walls, glass, furniture', done: true, t: 'rev-core' },
          { text: 'Review viewer rooms, stairs, assembly, export, vendor', done: true, t: 'rev-elements' },
          { text: 'Review the embed module, packer, demo, harness', done: true, t: 'rev-site' },
          { text: 'Fix resources and lifecycle', done: true, t: 'fix-life' },
          { text: 'Fix per-frame performance', t: 'fix-perf', state: 'you' },
          { text: 'Fix leftovers, docs, mirrors, room cap', t: 'fix-rest', state: 'working' },
          { text: 'Bake the ATRIUM sample with the fixes and compare frame times', t: 'bake', state: 'waiting' },
          { text: 'ADR review signed off', t: 'adr' },
        ] },
      { id: 'rehearsal', name: 'A rehearsal release passes on staging (#482)', repo: 'infra', loop: { on: true, every: 'every 2 h', next: '18:00', last: '16:00' },
        criteria: [
          { text: 'Staging hosts reinstalled after #641', done: true, t: 'hosts' },
          { text: 'Back-office staging checked after #633', done: true, t: 'hq' },
          { text: 'Deploy token rotated', done: true, t: 'token' },
          { text: 'CI runner build-2 back online', t: 'ci2', state: 'you' },
          { text: 'A full rehearsal release passes', t: 'release', state: 'waiting' },
        ] },
      { id: 'resize', name: 'Move production to larger instances (#517)', repo: 'infra', loop: { on: true, every: 'every day at 09:00', next: 'tomorrow 09:00', last: '09:00' }, waits: 'Waits for the quota',
        criteria: [
          { text: 'Quota for 8 more large instances granted', t: 'quota', state: 'waiting' },
          { text: 'Production resized with no downtime', t: 'quota' },
        ] },
    ],
    threads: [
      { id: 'fix-perf', g: 'viewer', title: 'Viewer fixes: per-frame performance', st: 'done', repo: 'viewer', branch: 'fix/viewer-per-frame', diff: [318, 142], model: 'Opus 5.5', acct: 'ai', machine: 'pc', ago: '12m', pr: 147,
        kids: [{ title: 'Review round 1: 3 findings', st: 'done' }, { title: 'Review round 2: no findings', st: 'done' }] },
      { id: 'fix-rest', g: 'viewer', title: 'Viewer fixes: leftovers, docs, mirrors, room cap', st: 'working', repo: 'viewer', branch: 'fix/viewer-leftovers', diff: [147, 63], model: 'Opus 5.5', acct: 'ai', machine: 'pc', ago: '23m', elapsed: 23,
        steps: ['Edit src/viewer/mirrors/reflect.ts', 'Run pnpm test viewer/mirrors', 'Read docs/adr/0007-room-cap.md', 'Edit src/viewer/rooms/cap.ts', 'Run pnpm typecheck'], kids: [] },
      { id: 'bake', g: 'viewer', title: 'Bake the ATRIUM sample with the fix in the debug folder', st: 'waiting', repo: 'viewer', branch: 'main', model: 'Haiku 5.5', acct: 'agent', machine: 'pluto', ago: '12m', waits: 'Starts when #147 is merged', kids: [] },
      { id: 'adr', g: 'viewer', title: 'ADR review (local/adr-review)', st: 'idle', repo: 'viewer', branch: 'local/adr-review', diff: [86, 12], model: 'Opus 5.5', acct: 'ai', machine: 'pc', ago: '3h', kids: [] },
      { id: 'fix-life', g: 'viewer', title: 'Viewer fixes: resources and lifecycle', st: 'done', landed: 'Merged #144', repo: 'viewer', branch: 'fix/viewer-lifecycle', diff: [264, 198], model: 'Opus 5.5', acct: 'ai', machine: 'pc', ago: '3h', pr: 144, kids: [] },
      { id: 'rev-core', g: 'viewer', title: 'Review viewer core, lights, floors, walls, glass, furniture', st: 'done', landed: '6 findings', repo: 'viewer', branch: 'main', model: 'Opus 5.5', acct: 'agent', machine: 'pluto', ago: '1d', kids: [] },
      { id: 'rev-elements', g: 'viewer', title: 'Review viewer rooms, stairs, assembly, export, vendor', st: 'done', landed: '5 findings', repo: 'viewer', branch: 'main', model: 'Opus 5.5', acct: 'agent', machine: 'pluto', ago: '1d', kids: [] },
      { id: 'rev-site', g: 'viewer', title: 'Review the embed module, packer, demo, harness', st: 'done', landed: '3 findings', repo: 'viewer', branch: 'main', model: 'Opus 5.5', acct: 'agent', machine: 'pluto', ago: '1d', kids: [] },
      { id: 'ci2', g: 'rehearsal', title: 'CI runner build-2 offline', st: 'done', repo: 'infra', branch: 'main', model: 'Opus 5.5', acct: 'agent', machine: 'pluto', ago: '50m', kids: [] },
      { id: 'release', g: 'rehearsal', title: 'Loftline #482: a rehearsal release on staging', st: 'waiting', repo: 'infra', branch: 'release/rehearsal', model: 'Opus 5.5', acct: 'agent', machine: 'pluto', ago: '50m', waits: 'Queued behind build-2', kids: [] },
      { id: 'hosts', g: 'rehearsal', title: 'Reinstall the staging hosts after #641', st: 'done', landed: 'Done', repo: 'infra', branch: 'main', model: 'Opus 5.5', acct: 'agent', machine: 'pluto', ago: '7h', kids: [] },
      { id: 'hq', g: 'rehearsal', title: 'Check the back-office staging after #633', st: 'done', landed: 'Done', repo: 'infra', branch: 'main', model: 'Haiku 5.5', acct: 'agent', machine: 'pluto', ago: '1d', kids: [] },
      { id: 'token', g: 'rehearsal', title: 'Rotate the deploy token', st: 'done', landed: 'Done', repo: 'infra', branch: 'main', model: 'Opus 5.5', acct: 'agent', machine: 'pluto', ago: '6h', kids: [] },
      { id: 'quota', g: 'resize', title: 'Loftline #517: move production to larger instances once the quota allows', st: 'waiting', repo: 'infra', branch: 'main', model: 'Haiku 5.5', acct: 'agent', machine: 'pluto', ago: '8h', waits: 'Checks the quota every morning', kids: [] },
      { id: 'logo', g: null, title: 'Draw Three Wordmark Directions', st: 'done', landed: 'Done', repo: 'website', branch: 'explore/lettering', diff: [41, 3], model: 'Opus 5.5', acct: 'ai', machine: 'pc', ago: '2d', kids: [] },
      { id: 'catalogue', g: null, title: 'Align the Showroom and Catalogue Models', st: 'done', landed: 'Done', repo: 'app', branch: 'main', model: 'Opus 5.5', acct: 'ai', machine: 'pc', ago: '3d', kids: [] },
    ],
  },
  {
    id: 'lantern', name: 'Lantern', mono: 'LA', color: '#60a5fa', kind: 'code', ago: '1m',
    repos: [{ id: 'lantern', name: 'lantern-notes/lantern' }], machines: ['pc'], connections: ['github'],
    goals: [
      { id: 'engine', name: 'Lantern on the new sync engine: screens agreed', repo: 'lantern', loop: { on: false },
        criteria: [
          { text: "Map Lantern's needs to the sync engine's API", done: true, t: 'map-api' },
          { text: "Describe the sync engine's conflict screens", done: true, t: 'ui-layout' },
          { text: 'First mock-ups, from real notebooks and answers', done: true, t: 'mockup' },
          { text: 'The owner picks the three open layouts', done: true, t: 'mockup' },
          { text: 'A complete mock-up of every choice', t: 'mockup', state: 'working' },
        ] },
      { id: 'undo', name: '#84 Undo a sync', repo: 'lantern', loop: { on: false }, waits: 'Not started',
        criteria: [
          { text: 'A snapshot before every sync, in the notebook’s own folder' },
          { text: 'Undoing restores the notes and their order' },
          { text: 'In a shared notebook, the person’s own changes only' },
          { text: 'Snapshots go when their notebook is deleted' },
          { text: 'The manual says what it does and its limits' },
        ] },
    ],
    threads: [
      { id: 'mockup', g: 'engine', title: 'Mock-ups of the sync screens', st: 'working', repo: 'lantern', branch: 'main', model: 'Fable 5.2', acct: 'io', machine: 'pc', ago: '1m', elapsed: 96,
        steps: ['Capture the notebook list in Edge', 'Read design/screens/conflict.html', 'Edit design/screens/conflict.css', 'Run the click-through', 'Capture the conflict screen in Edge'], kids: [] },
      { id: 'copies', g: null, title: '#83 A local copy of every notebook', st: 'done', repo: 'lantern', branch: 'main', diff: [1204, 186], model: 'Opus 5.5', acct: 'ai', machine: 'pc', ago: '1d', kids: [{ title: 'Summarise how the engine stores copies', st: 'done' }, { title: 'Map Lantern code for local copies', st: 'done' }] },
      { id: 'map-api', g: 'engine', title: "Map Lantern's needs to the sync engine's API", st: 'done', landed: 'Done', repo: 'lantern', branch: 'main', model: 'Opus 5.5', acct: 'agent', machine: 'pc', ago: '1d', kids: [] },
      { id: 'ui-layout', g: 'engine', title: "Describe the sync engine's conflict screens", st: 'done', landed: 'Done', repo: 'lantern', branch: 'main', model: 'Opus 5.5', acct: 'agent', machine: 'pc', ago: '1d', kids: [] },
      { id: 'audit', g: null, title: 'Audit the settings for dead options', st: 'done', landed: 'Done', repo: 'lantern', branch: 'main', model: 'Opus 5.5', acct: 'agent', machine: 'pc', ago: '2d', kids: [] },
      { id: 'signing', g: null, title: 'Notarisation prep (#61)', st: 'done', landed: 'Done', repo: 'lantern', branch: 'main', diff: [58, 4], model: 'Opus 5.5', acct: 'agent', machine: 'pc', ago: '3d', kids: [] },
    ],
  },
  {
    id: 'banter', name: 'Banter', mono: 'BA', color: '#f472b6', kind: 'code', ago: '4m',
    repos: [{ id: 'banter', name: 'amartin-labs/banter' }], machines: ['pc'], connections: ['github'],
    goals: [
      { id: 'testflight', name: 'A first build in testers’ hands', repo: 'banter', loop: { on: true, every: 'when a thread ends', last: '16:10' },
        criteria: [
          { text: 'The practice app builds and runs', t: 'native', state: 'working' },
          { text: 'Dark theme designed', done: true, t: 'theme' },
          { text: "Apple's enrolment steps listed", done: true, t: 'enroll' },
          { text: 'Export compliance answered', t: 'export', state: 'you' },
          { text: 'Share and invite pages', t: 'share', state: 'stopped' },
          { text: 'CI and the contributor guide', t: 'cidocs', state: 'stopped' },
        ] },
    ],
    threads: [
      { id: 'native', g: 'testflight', title: 'Build the Native Speaking Practice App', st: 'working', repo: 'banter', branch: 'main', diff: [2841, 377], model: 'Fable 5.2', acct: 'ai', machine: 'pc', ago: '4m', elapsed: 72, pinned: true,
        steps: ['Run the unit tests, 318 of 318', 'Edit app/practice/timeline.tsx', 'Read app/store/sessions.ts', 'Run the build for Android'],
        kids: [{ title: 'banter: share and invite pages', st: 'failed' }, { title: 'banter: CI and the contributor guide', st: 'failed' }, { title: 'banter: daily phrase picked on the phone', st: 'done' }] },
      { id: 'export', g: 'testflight', title: "List What Apple Asks About Encryption", st: 'idle', repo: 'banter', branch: 'main', model: 'Haiku 5.5', acct: 'agent', machine: 'pc', ago: '40m', kids: [] },
      { id: 'share', g: 'testflight', title: 'banter: share and invite pages', st: 'failed', repo: 'banter', branch: 'feat/share-pages', diff: [412, 37], model: 'Fable 5.2', acct: 'io', machine: 'pc', ago: '1h 54m', kids: [] },
      { id: 'cidocs', g: 'testflight', title: 'banter: CI and the contributor guide', st: 'failed', repo: 'banter', branch: 'chore/ci-docs', diff: [188, 9], model: 'Fable 5.2', acct: 'io', machine: 'pc', ago: '1h 54m', kids: [] },
      { id: 'enroll', g: 'testflight', title: "List the Steps to Enrol with Apple", st: 'done', landed: 'Done', repo: 'banter', branch: 'main', model: 'Haiku 5.5', acct: 'agent', machine: 'pc', ago: '5h', kids: [] },
      { id: 'theme', g: 'testflight', title: "Design Banter's Dark Theme", st: 'done', landed: 'Done', repo: 'banter', branch: 'feat/dark-theme', diff: [356, 48], model: 'Opus 5.5', acct: 'ai', machine: 'pc', ago: '2d', kids: [] },
    ],
  },
  {
    id: 'books', name: 'Accounting', mono: 'AC', color: '#fb923c', kind: 'life', ago: '9m', folder: 'OneDrive/Work/Accounting',
    repos: [], machines: ['pluto'], connections: ['bank', 'm365', 'drive'],
    goals: [
      { id: 'close', name: 'October closed: VAT filed, invoices out, late ones chased', due: 'Tue 24 Nov', loop: { on: true, every: 'every weekday at 07:30', next: 'tomorrow 07:30', last: '07:30' },
        criteria: [
          { text: 'Every bank line of October matched to a document', done: true, t: 'match' },
          { text: 'October VAT return prepared and re-added by a second agent', done: true, t: 'vat' },
          { text: 'VAT return filed and paid', t: 'vat', state: 'you' },
          { text: 'November invoices sent', done: true, t: 'invoices' },
          { text: 'Invoices more than 15 days late chased', t: 'chase', state: 'working' },
        ] },
    ],
    threads: [
      { id: 'vat', g: 'close', title: 'October VAT return', st: 'done', kindLabel: 'Document', file: 'VAT-2026-10.pdf', model: 'Opus 5.5', acct: 'agent', machine: 'pluto', ago: '9m', kids: [{ title: 'Second pass: every box re-added', st: 'done' }] },
      { id: 'chase', g: 'close', title: 'Chase invoices more than 15 days late', st: 'working', kindLabel: 'Mail', file: '2 reminders', model: 'Haiku 5.5', acct: 'agent', machine: 'pluto', ago: '3m', elapsed: 3,
        steps: ['Read the bank lines since 1 November', 'Match payment received: invoice 2026-022', 'Draft the reminder for invoice 2026-024'], kids: [] },
      { id: 'match', g: 'close', title: 'Match the bank lines of October', st: 'done', landed: '132 of 132', kindLabel: 'Sheet', file: 'bank-2026-10.xlsx', model: 'Haiku 5.5', acct: 'agent', machine: 'pluto', ago: '10h', kids: [] },
      { id: 'invoices', g: 'close', title: 'November invoices', st: 'done', landed: '3 sent', kindLabel: 'Document', file: '3 invoices', model: 'Haiku 5.5', acct: 'agent', machine: 'pluto', ago: '8h', kids: [] },
    ],
  },
  {
    id: 'mail', name: 'Mail and admin', mono: 'MA', color: '#38bdf8', kind: 'life', ago: '1h', folder: 'OneDrive/Work/Admin',
    repos: [], machines: ['pluto'], connections: ['m365', 'calendar', 'drive'],
    goals: [
      { id: 'replies', name: 'Every mail that needs me is answered the same day', loop: { on: true, every: 'every weekday at 08:00', next: 'tomorrow 08:00', last: '08:00' }, standing: true,
        criteria: [{ text: 'Today: 41 new mails read, 38 filed', done: true, t: 'morning' }, { text: 'Today: 3 replies drafted and sent', done: true, t: 'morning' }] },
      { id: 'nda', name: 'NDA with Atelier Nord signed', loop: { on: false },
        criteria: [{ text: 'Their draft read, unusual clauses listed', done: true, t: 'nda' }, { text: 'Changes sent back', t: 'nda' }, { text: 'Signed copy filed' }] },
    ],
    threads: [
      { id: 'morning', g: 'replies', title: 'Replies of Monday 23 November', st: 'done', landed: '3 sent', kindLabel: 'Mail', file: '3 replies', model: 'Haiku 5.5', acct: 'agent', machine: 'pluto', ago: '9h', kids: [] },
      { id: 'nda', g: 'nda', title: 'NDA from Atelier Nord', st: 'idle', kindLabel: 'Document', file: 'NDA-Atelier-Nord.docx', model: 'Opus 5.5', acct: 'agent', machine: 'pluto', ago: '1h', kids: [{ title: 'Second read of clauses 2 and 4', st: 'done' }] },
    ],
  },
  {
    id: 'trip', name: 'Holidays', mono: 'HO', color: '#2dd4bf', kind: 'life', ago: '1h 20m', folder: 'OneDrive/Personal/Holidays',
    repos: [], machines: ['pluto'], connections: ['calendar', 'm365'],
    goals: [
      { id: 'madeira', name: 'Madeira, 13 to 20 February: everything booked', due: 'Wed 25 Nov', loop: { on: true, every: 'every day at 16:00', next: 'tomorrow 16:00', last: '16:20' },
        criteria: [
          { text: 'Dates checked against both calendars', done: true, t: 'flights' },
          { text: 'Flights chosen and booked', t: 'flights', state: 'you' },
          { text: 'Seven nights booked, close to the trailheads' },
          { text: 'Car booked for the week' },
        ] },
    ],
    threads: [
      { id: 'flights', g: 'madeira', title: 'Flights to Funchal', st: 'idle', kindLabel: 'Booking', file: '3 options', model: 'Haiku 5.5', acct: 'agent', machine: 'pluto', ago: '1h 20m', kids: [] },
    ],
  },
  { id: 'quill', name: 'Quill', mono: 'QU', color: '#a78bfa', kind: 'code', ago: '2d', quiet: true, repos: [{ id: 'quill', name: 'amartin-labs/quill' }], machines: ['pc'], connections: ['github'], goals: [],
    threads: [{ id: 'onboarding', g: null, title: 'Draw the Onboarding Screens', st: 'done', landed: 'Done', repo: 'quill', branch: 'feat/onboarding', model: 'Opus 5.5', acct: 'ai', machine: 'pc', ago: '2d', kids: [] }, { id: 'focus', g: null, title: 'Make the Focus Mode Cross-Platform', st: 'done', landed: 'Done', repo: 'quill', branch: 'main', model: 'Opus 5.5', acct: 'ai', machine: 'pc', ago: '3d', kids: [] }] },
  { id: 'portfolio', name: 'Portfolio', mono: 'PO', color: '#fbbf24', kind: 'code', ago: '3h', quiet: true, repos: [{ id: 'portfolio', name: 'amartin-labs/portfolio' }], machines: ['pc'], connections: ['github'], goals: [],
    threads: [{ id: 'site', g: null, title: 'Design the Personal Website', st: 'done', landed: 'Done', repo: 'portfolio', branch: 'main', model: 'Opus 5.5', acct: 'ai', machine: 'pc', ago: '3h', kids: [] }] },
  { id: 'oddhours', name: 'Odd Hours', mono: 'OH', color: '#facc15', kind: 'code', ago: '5d', quiet: true, repos: [{ id: 'arcade', name: 'odd-hours/arcade' }, { id: 'docs', name: 'odd-hours/docs' }, { id: 'jingles', name: 'odd-hours/jingles' }], machines: ['pc'], connections: ['github'], goals: [],
    threads: [{ id: 'pixel', g: null, title: 'Plan Pixel Animations for the Arcade', st: 'done', landed: 'Done', repo: 'arcade', branch: 'main', model: 'Opus 5.5', acct: 'ai', machine: 'pc', ago: '5d', kids: [] }, { id: 'tune', g: null, title: 'Compose the Odd Hours Theme Tune', st: 'done', landed: 'Done', repo: 'jingles', branch: 'main', model: 'Opus 5.5', acct: 'ai', machine: 'pc', ago: '6d', kids: [] }] },
  { id: 'northwind', name: 'client-northwind', mono: 'CN', color: '#eab308', kind: 'code', ago: '6d', quiet: true, repos: [{ id: 'northwind', name: 'amartin-labs/client-northwind' }], machines: ['pc'], connections: ['github'], goals: [],
    threads: [{ id: 'audit', g: null, title: 'Accessibility Audit and Search Concepts', st: 'done', landed: 'Done', repo: 'northwind', branch: 'main', model: 'Opus 5.5', acct: 'ai', machine: 'pc', ago: '6d', kids: [] }] },
  { id: 'meridian', name: 'client-meridian', mono: 'CM', color: '#9ca3af', kind: 'code', ago: '4w', quiet: true, repos: [{ id: 'meridian', name: 'amartin-labs/client-meridian' }], machines: ['pc'], connections: ['github'], goals: [], threads: [] },
  { id: 'sketches', name: 'sketches', mono: 'SK', color: '#a3e635', kind: 'code', ago: '1w', quiet: true, repos: [{ id: 'sketches', name: 'amartin-labs/sketches' }], machines: ['pc'], connections: ['github'], goals: [],
    threads: [{ id: 'canvas', g: null, title: 'Plugin Loading Flow Canvas', st: 'done', landed: 'Done', repo: 'sketches', branch: 'main', model: 'Opus 5.5', acct: 'ai', machine: 'pc', ago: '1w', kids: [] }] },
  { id: 'letterhead', name: 'paperworks/letterhead', mono: 'PL', color: '#9ca3af', kind: 'code', ago: '5w', quiet: true, repos: [{ id: 'letterhead', name: 'paperworks/letterhead' }], machines: ['pc'], connections: ['github'], goals: [], threads: [] },
  { id: 'helpbot', name: 'helpbot', mono: 'HB', color: '#9ca3af', kind: 'code', ago: '4w', quiet: true, repos: [{ id: 'helpbot', name: 'driftwood/helpbot' }], machines: ['pc'], connections: [], goals: [], threads: [] },
  { id: 'almanac', name: 'almanac', mono: 'AL', color: '#9ca3af', kind: 'code', ago: '3w', quiet: true, repos: [{ id: 'almanac', name: 'amartin-labs/almanac' }], machines: ['pc'], connections: [], goals: [], threads: [] },
];

/* One-off threads that belong to no project, as in T3 Code's "No project". */
const LOOSE = [
  { id: 'licenses', title: 'Compare Three Font Licences', st: 'done', model: 'Opus 5.5', acct: 'ai', machine: 'pc', ago: '2d' },
  { id: 'heatpump', title: 'Compare two heat pump quotes', st: 'done', model: 'Haiku 5.5', acct: 'agent', machine: 'pluto', ago: '4d' },
];

/* What waits on the person. `kind` says what they are asked to do; `ev` is the proof shown with it. */
const ITEMS = [
  {
    id: 'vat', p: 'books', g: 'close', t: 'vat', kind: 'approve', age: '9m', due: 'Due tomorrow', rank: 0,
    ask: 'File the October VAT return and pay €3,240.00?',
    line: 'Prepared from 132 matched bank lines and 14 invoices. A second agent re-added every box and found the same total.',
    asked: 'Standing goal: close each month by the 24th.',
    checks: [['ok', 'Bank lines', '132 of 132 matched to a document'], ['ok', 'Invoices', '14 of 14 linked to a payment or still open'], ['ok', 'Second pass', 'Every box re-added, same total'], ['warn', 'One guess', 'A €64.80 train ticket was counted as travel. It has no receipt.']],
    ev: [{ type: 'doc', title: 'VAT-2026-10.pdf', sub: 'Return for October 2026, as it will be filed', rows: [['Sales excluding VAT', '28,400.00'], ['VAT collected, 20%', '5,680.00'], ['VAT on purchases', '− 2,440.00'], ['VAT to pay', '3,240.00']] },
      { type: 'pay', from: 'Business account ···· 4821', to: 'Tax office', amount: '€3,240.00', ref: 'VAT-2026-10', when: 'On filing', after: 'Balance after: €18,412.37' }],
    note: 'Echo files the return on the tax site and prepares the payment. Your bank asks you to confirm it on your phone.',
    opts: [{ label: 'File and pay €3,240.00', hint: 'Files today, one day early.', does: 'Filed', primary: true }, { label: 'Fix the train ticket first', hint: 'Opens the line so you can attach a receipt or drop it.', reply: 'Leave the train ticket out and prepare the return again.' }, { label: 'Tomorrow morning', hint: 'Comes back at 08:00, the day it is due.', later: true }],
  },
  {
    id: 'perf', p: 'loftline', g: 'viewer', t: 'fix-perf', kind: 'review', age: '12m', blocks: 'The ATRIUM bake starts after it', rank: 1,
    ask: 'Merge the per-frame performance fixes?',
    line: 'Passed its second review, and CI is green on pull request #147.',
    asked: 'Fix the five per-frame findings of the viewer review.',
    changed: ['Furniture is culled against the camera **before** it is drawn, not after.', 'Matrix and colour buffers are reused between frames instead of allocated in the loop.', 'Glass and mirror materials update only when a light moves.'],
    measure: { label: 'Frame time on ATRIUM, debug bake', from: '21.4 ms', to: '12.8 ms', note: 'Measured by the thread on This PC, 300 frames' },
    checks: [['ok', 'Second review', 'No findings left, after 2 rounds'], ['ok', 'Tests', '214 passed'], ['ok', 'Typecheck', 'Clean'], ['ok', 'CI on #147', '3 of 3 checks passed']],
    ev: [{ type: 'change', repo: 'loftline/viewer', from: 'fix/viewer-per-frame', to: 'main', pr: 147, add: 318, del: 142,
      files: [['src/viewer/furniture/instancing.ts', 96, 41], ['src/viewer/core/frame-loop.ts', 58, 37], ['src/viewer/glass/material.ts', 44, 21], ['src/viewer/mirrors/material.ts', 31, 18]], more: [5, 89, 25],
      hunk: [['h', 'src/viewer/furniture/instancing.ts'], ['c', 'export function drawFurniture(frame: Frame, pieces: PieceSet) {'], ['d', '  const matrices = new Float32Array(pieces.count * 16)'], ['d', '  for (const piece of pieces.all) writeMatrix(matrices, piece)'], ['a', '  const visible = cull(pieces, frame.camera.frustum)'], ['a', '  const matrices = frame.scratch.matrices(visible.length)'], ['a', '  for (const piece of visible) writeMatrix(matrices, piece)'], ['c', '  frame.batch.draw(pieces.mesh, matrices)'], ['c', '}']] }],
    opts: [{ label: 'Merge #147', hint: 'Squash into main and delete the branch.', does: 'Merged #147', primary: true }, { label: 'Ask for changes', hint: 'Your note goes back to the thread, then to a new review.', ask: true }, { label: 'Later', hint: 'The bake keeps waiting.', later: true }],
  },
  {
    id: 'export', p: 'banter', g: 'testflight', t: 'export', kind: 'question', age: '40m', rank: 2,
    ask: 'Does Banter use encryption beyond what the phone provides?',
    line: 'Apple asks this before a build can reach testers. It is a legal declaration, so the thread will not guess.',
    asked: 'Find out what Apple asks about encryption and tell me what applies.',
    ev: [],
    found: { title: 'What the thread found in the code', rows: [['ok', 'Network', 'HTTPS only, through the system’s own stack', 'app/api/client.ts'], ['ok', 'Libraries', 'No encryption library in the three build targets', 'package.json'], ['warn', 'Recordings', 'Stored as plain files in the app’s own folder', 'app/store/recordings.ts']] },
    opts: [{ label: 'No, only standard encryption', hint: 'Sets ITSAppUsesNonExemptEncryption to NO. Nothing to file with Apple.', does: 'Answered', rec: true, primary: true }, { label: 'Yes, it uses its own', hint: 'You will have to send Apple a yearly self-classification report.', does: 'Answered' }, { label: 'Encrypt the recordings first', hint: 'Starts a thread for it. The answer then becomes “yes, exempt”.', does: 'Thread started' }],
  },
  {
    id: 'push', p: 'lantern', g: null, t: 'copies', kind: 'approve', age: '1h', rank: 3,
    ask: 'Push 2 commits to origin/main?',
    line: 'Both pass `pnpm check` on Windows. They stayed local because you decide every push.',
    asked: 'Take issue #83, a local copy of every notebook, then stop and report.',
    checks: [['ok', 'pnpm check', 'Typecheck, lint, 1,126 tests'], ['ok', 'Built app', 'Self-check passed on scratch data'], ['warn', 'Not tried live', 'No real sync has run against a copy yet']],
    ev: [{ type: 'command', where: 'This PC · lantern-notes/lantern', cmd: 'git push origin main',
      commits: [['a41c9e7', 'Keep a local copy of a notebook beside the synced one'], ['3f0b2d8', 'Remove a notebook’s copy when nothing is lost, and list those kept']], stat: '31 files, +1,204 −186' }],
    opts: [{ label: 'Try it live first', hint: 'Syncs two devices against one notebook and reports.', does: 'Thread started', rec: true }, { label: 'Push to origin/main', hint: 'CI then runs on Windows, macOS and Linux.', does: 'Pushed' }, { label: 'Later', hint: 'The commits stay local.', later: true }],
  },
  {
    id: 'limit', p: 'banter', g: 'testflight', t: 'native', kind: 'stopped', age: '1h 54m', rank: 4,
    ask: 'Two helper threads stopped at the session limit. Retry them now?',
    line: 'claude-two reached its session limit at 15:48. The main thread moved to claude-one by itself; its two helpers did not.',
    ev: [{ type: 'stopped', error: 'Usage limit reached for this session. It resets at 19:00.',
      rows: [['banter: share and invite pages', '113 steps, 9 files changed, nothing committed'], ['banter: CI and the contributor guide', '106 steps, 4 files changed, nothing committed']] },
      { type: 'accounts' }],
    opts: [{ label: 'Retry on claude-one now', hint: '38% of its session is left. Both resume from their last step.', does: 'Resumed', rec: true, primary: true }, { label: 'Wait for claude-two at 19:00', hint: 'They resume by themselves when it resets.', does: 'Scheduled' }, { label: 'Drop both', hint: 'Their changes are kept in their copies for seven days.', does: 'Dropped' }],
    rule: 'Always move helpers to another account when one runs out',
  },
  {
    id: 'flight', p: 'trip', g: 'madeira', t: 'flights', kind: 'question', age: '1h 20m', due: 'Fare held until Wed', rank: 5,
    ask: 'Which flight to Funchal?',
    line: 'Three ways to get there on 13 February. Prices are for two, read on the airlines’ sites at 16:20 today.',
    asked: 'Book Madeira for the week of 13 February.',
    ev: [{ type: 'compare', cols: ['', 'Leaves', 'Lands', 'Stops', 'Bags', 'For two'], rows: [
      ['Sat 13 Feb, direct', '08:15', '11:05', 'None', 'Cabin', '€412'], ['Sat 13 Feb, via Lisbon', '14:40', '19:55', '1, 55 min', 'Cabin', '€338'], ['Fri 12 Feb, direct', '19:20', '22:10', 'None', 'Hold', '€476']],
      note: 'The car desk at the airport closes at 20:00.' }],
    note: 'Echo opens the checkout with both travellers filled in. Paying stays with you.',
    opts: [{ label: 'Saturday 08:15, direct', hint: '€412. You land before the car desk closes.', does: 'Chosen', rec: true, primary: true }, { label: 'Saturday via Lisbon', hint: '€338. You land five minutes before the car desk closes.', does: 'Chosen' }, { label: 'Friday evening, direct', hint: '€476, and one more night to book.', does: 'Chosen' }],
  },
  {
    id: 'replies', p: 'mail', g: 'replies', t: 'morning', kind: 'approve', age: '8:02', rank: 3, night: true,
    ask: 'Send 3 replies?',
    line: '41 new mails since last night. 38 needed nothing from you and are filed; 3 need an answer.',
    asked: 'Standing goal: every mail that needs me is answered the same day.',
    ev: [{ type: 'mails', mails: [
      { to: 'Claire Besson', org: 'Atelier Nord', subject: 'Re: Workshop dates in December', body: 'Hello Claire,\n\nBoth the 9th and the 10th work for me. I would rather take the 9th, so we keep the 10th as a spare day if we run over.\n\nI will bring the two prototypes we discussed.\n\nBest,\nAlex' },
      { to: 'Hosting support', org: 'Ticket HS-20771', subject: 'Re: Quota increase request', body: 'Hello,\n\nThank you for your answer. To confirm the request: 8 more large instances in the Paris region, for the production project.\n\nWe plan the change for next week.\n\nKind regards,\nAlex Martin' },
      { to: 'Thomas', org: 'Personal', subject: 'Re: Padel on Thursday?', body: 'Yes for Thursday at 19:00. I booked court 3.\n\nAlex' }] }],
    opts: [{ label: 'Send all 3', hint: 'From your own mailbox, as written.', does: 'Sent', primary: true }, { label: 'Go through them', hint: 'One by one, with Send, Edit and Skip.', ask: true }, { label: 'Later', hint: 'The drafts stay in your Drafts folder.', later: true }],
  },
  {
    id: 'ci2', p: 'loftline', g: 'rehearsal', t: 'ci2', kind: 'approve', age: '50m', blocks: 'Six jobs are queued behind it', rank: 2, night: true,
    ask: 'Clear the cache on build-2 and restart its runner?',
    line: 'build-2 stopped taking jobs at 16:52. Its disk is 97% full of old build layers.',
    asked: 'Standing goal: a rehearsal release that passes on staging.',
    found: { title: 'What the thread found on build-2', rows: [['warn', 'Disk', '/var/lib/docker at 97%, 4.1 GB free', 'df -h'], ['warn', 'Runner', 'Last job cancelled at 16:52, service still up', 'journalctl'], ['ok', 'build-1', 'Healthy, taking jobs', '']] },
    ev: [{ type: 'command', where: 'build-2, over SSH from pluto', cmd: 'docker builder prune --all --force && sudo systemctl restart actions-runner', stat: 'Removes build cache only. Images and volumes are kept.' }],
    opts: [{ label: 'Clear the cache and restart', hint: 'About 60 GB freed. The six queued jobs start again.', does: 'Ran on build-2', rec: true, primary: true }, { label: 'Restart only', hint: 'It will fill up again within a day.', does: 'Ran on build-2' }, { label: 'Later', hint: 'The rehearsal stays queued.', later: true }],
    rule: 'Clear the build cache on the runners when a disk passes 90%',
  },
  {
    id: 'nda', p: 'mail', g: 'nda', t: 'nda', kind: 'review', age: '1h', rank: 6, night: true,
    ask: 'Send the NDA back with two changes?',
    line: 'A standard mutual NDA, except for two clauses: a five-year term and no carve-out for what you already knew.',
    asked: 'Read the NDA Claire sent and tell me what is unusual.',
    checks: [['ok', 'Second read', 'Another agent read clauses 2 and 4 and agrees'], ['warn', 'Not legal advice', 'Two agents read it. No lawyer did.']],
    ev: [{ type: 'redline', title: 'NDA-Atelier-Nord.docx', sub: '6 pages, 2 changes proposed', clauses: [
      { n: '2.3', head: 'Exclusions', before: '', after: 'This Agreement does not apply to information the Receiving Party already knew, or developed independently, before the disclosure.', why: 'Missing. Without it, what you already built could be claimed as theirs.' },
      { n: '4.1', head: 'Term', before: 'five (5) years', after: 'two (2) years', why: 'Two to three years is usual for a workshop of this size.' }] }],
    opts: [{ label: 'Send the changed version', hint: 'To Claire Besson, with a short note explaining both changes.', does: 'Sent', primary: true }, { label: 'Accept it as it is', hint: 'Replies that you will sign their draft.', does: 'Sent' }, { label: 'Edit the changes', hint: 'Opens the document with the two changes marked.', ask: true }],
  },
  {
    id: 'undoplan', p: 'lantern', g: 'undo', t: null, kind: 'plan', age: '2h', rank: 7, night: true,
    ask: 'Start #84, undoing a sync?',
    line: 'The issue is approved and #83, which it depends on, is built. This is how I would split it.',
    asked: 'After #83: take #84, #86, #85 in order, one at a time, and stop after each.',
    ev: [{ type: 'plan', threads: [
      ['Snapshots in the notebook’s folder', 'packages/sync, packages/store', 'Opus 5.5', 'This PC'],
      ['Undo in the sync log', 'packages/sync', 'Opus 5.5', 'This PC'],
      ['The undo control in a notebook', 'packages/ui', 'Opus 5.5', 'This PC'],
      ['Review of the three, by a second agent', 'whole change', 'Fable 5.2', 'This PC']] }],
    opts: [{ label: 'Start', hint: 'Three threads now, the review when they end.', does: 'Started', primary: true }, { label: 'Change the plan', hint: 'Tell the orchestrator what to split differently.', ask: true }, { label: 'Not now', hint: 'It asks again when you open this goal.', later: true }],
  },
];

const LANDED = [
  { id: 'l1', p: 'loftline', t: 'fix-life', verb: 'Merged', what: '#144', title: 'Viewer fixes: resources and lifecycle', at: '14:05', by: 'you', note: 'You merged it after a clean second review. 14 files, +264 −198.' },
  { id: 'l2', p: 'lantern', t: 'ui-layout', verb: 'Done', title: "Describe the sync engine's conflict screens", at: '13:40', by: 'echo', note: 'A written tour of the conflict list, the merge page and the history panel, with file references.', fresh: true },
  { id: 'l3', p: 'loftline', t: 'token', verb: 'Done', title: 'Rotate the deploy token', at: '11:20', by: 'echo', note: 'New token stored in Bitwarden and read by both staging hosts. The old one is revoked.' },
  { id: 'l4', p: 'loftline', t: 'hosts', verb: 'Done', title: 'Reinstall the staging hosts after #641', at: '10:02', by: 'echo', note: 'Three hosts reinstalled. All services answer their health checks.' },
  { id: 'l5', p: 'books', t: 'invoices', verb: 'Sent', what: '3 invoices', title: 'November invoices', at: '09:40', by: 'you', note: 'You approved all three at 09:40. They left from your mailbox with the PDF attached.' },
  { id: 'l6', p: 'mail', t: 'morning', verb: 'Sent', what: '3 replies', title: 'Replies of Monday 23 November', at: '08:15', by: 'you', note: '38 mails filed without an answer, 3 answered after you read the drafts.' },
  { id: 'l7', p: 'portfolio', t: 'site', verb: 'Done', title: 'Design Personal Developer Website', at: '14:26', by: 'echo', note: 'Home, work and contact pages, in the look of the old site.', fresh: true },
];

/* What the orchestrators settled without asking, each one reversible. */
const DECIDED = [
  { id: 'd1', p: 'banter', at: '15:48', text: 'Moved the main thread to claude-one when claude-two reached its limit.', why: 'Rule: keep a running thread running.', undo: 'Move it back at 19:00' },
  { id: 'd2', p: 'loftline', at: '13:52', text: 'Removed the unused disposeAll helper instead of keeping it.', why: 'The fix thread asked. Nothing else calls it.', undo: 'Put it back' },
  { id: 'd3', p: 'books', at: '07:41', text: 'Counted a €64.80 train ticket as travel, with no receipt.', why: 'Same route and price as three earlier trips.', undo: 'Leave it out' },
  { id: 'd4', p: 'mail', at: '08:02', text: 'Filed 38 mails that needed no answer.', why: 'Newsletters, receipts and notifications.', undo: 'Show them' },
];

/* The conversation with each orchestrator. A chip is a receipt of something it did. */
const CONVO = {
  home: [
    { r: 'echo', at: '13:10', brief: 'Midday', key: 'b1', text: 'Seven threads are going, and nothing was blocked for more than a few minutes. Two things wait on you; neither has a date.' },
    { r: 'user', at: '16:58', text: 'is the staging rehearsal going to pass today?' },
    { r: 'echo', at: '16:58', to: 'loftline', text: 'Not yet. The runner build-2 stopped taking jobs at 16:52, and the rehearsal is queued behind it. I am finding out why.', chips: [['server', 'Started · CI runner build-2 offline', 'pluto']] },
    { r: 'user', at: '17:31', text: 'ok. anything urgent?' },
    { r: 'echo', at: '17:31', text: 'One thing has a date: the VAT return is due tomorrow and is ready to file. The rest can wait for you.', item: 'vat' },
    { r: 'echo', at: '17:42', brief: 'Coming back', key: 'b2', text: 'You were away 4 h 32 min. Eight things landed, and six wait on you. Start with the VAT return: it is due tomorrow and ready to file. The staging rehearsal still waits on the runner build-2.' },
  ],
  loftline: [
    { r: 'echo', at: '09:12', text: 'The three review threads ended overnight with 14 findings. I grouped them into three fix threads, by what they touch.', chips: [['plus', 'Started · Viewer fixes: resources and lifecycle', 'This PC'], ['plus', 'Started · Viewer fixes: per-frame performance', 'This PC'], ['plus', 'Started · Viewer fixes: leftovers, docs, mirrors, room cap', 'This PC']] },
    { r: 'user', at: '11:40', text: 'also bake ATRIUM with the fixes so we can compare frame times' },
    { r: 'echo', at: '11:40', text: 'Added to the goal. The bake runs on pluto once the performance fix is merged, so the numbers are for main.', chips: [['target', 'Goal · criterion added', ''], ['clock', 'Queued · Bake ATRIUM with the fix', 'pluto']] },
    { r: 'echo', at: '13:52', text: 'The lifecycle thread asked whether to keep the old disposeAll helper. Nothing calls it, so I had it removed.', decided: 'd2' },
    { r: 'echo', at: '17:30', text: 'Per-frame performance passed its second review. It is yours to merge.', item: 'perf' },
  ],
  lantern: [
    { r: 'user', at: 'Sat', text: 'take #83 then stop and report' },
    { r: 'echo', at: 'Sat', text: '#83 is built in two commits. They pass every check but were never tried with a real sync, so I kept them local.', item: 'push' },
    { r: 'echo', at: '15:10', text: 'You picked the side panel, the conflict list and the history tab. The mock-up thread is building the next one around them.', chips: [['loader', 'Working · Mock-ups of the sync screens', 'This PC']] },
  ],
  banter: [
    { r: 'echo', at: '15:48', text: 'claude-two ran out for this session. I moved the main thread to claude-one so the build keeps going.', decided: 'd1' },
    { r: 'echo', at: '15:49', text: 'Its two helpers stopped with it. Moving helpers is not something you have let me do yet, so that one is yours.', item: 'limit' },
    { r: 'echo', at: '17:02', text: 'Apple needs one declaration before any tester can install the app.', item: 'export' },
  ],
  books: [
    { r: 'echo', at: '07:41', text: 'All 132 bank lines of October now have a document. One train ticket had no receipt; I counted it as travel, like the three before it.', decided: 'd3' },
    { r: 'echo', at: '09:38', text: 'Three invoices for November are ready.', chips: [['send', 'Sent after your approval · 3 invoices', '09:40']] },
    { r: 'echo', at: '17:33', text: 'The October return is prepared and checked twice. It is due tomorrow.', item: 'vat' },
  ],
  mail: [
    { r: 'echo', at: '08:02', text: '41 new mails. 38 are filed. Three need your voice.', decided: 'd4' },
    { r: 'echo', at: '16:40', text: 'Claire sent the NDA for the workshop. Two clauses are unusual. I am having them read a second time before I bring it to you.', chips: [['file', 'Reading · NDA from Atelier Nord', 'pluto']] },
  ],
  trip: [
    { r: 'user', at: 'Sun', text: 'book madeira for the week of 13 feb, we want to hike' },
    { r: 'echo', at: 'Sun', text: 'Both calendars are free from the 13th to the 20th. I am comparing flights first, since the direct fare changes every day.', chips: [['calendar', 'Checked · both calendars', '']] },
    { r: 'echo', at: '16:20', text: 'Three flights are worth choosing from. The cheapest direct one is held until Wednesday.', item: 'flight' },
  ],
};

const CONNECTIONS = [
  { id: 'github', name: 'GitHub', icon: 'branch', by: 'Official', account: 'amartin-labs, 3 organisations', read: 'Repositories, pull requests, issues, checks', write: 'Push, open and merge pull requests, comment', tools: 31, state: 'ok' },
  { id: 'm365', name: 'Microsoft 365 mail', icon: 'mail', by: 'Official', account: 'Work mailbox', read: 'Read and search mail', write: 'Draft, send, move, label', tools: 14, state: 'ok' },
  { id: 'calendar', name: 'Microsoft 365 calendar', icon: 'calendar', by: 'Official', account: 'Work and personal calendars', read: 'Read events and free time', write: 'Create and change events', tools: 9, state: 'ok' },
  { id: 'drive', name: 'OneDrive', icon: 'folder', by: 'Official', account: 'OneDrive/Work, OneDrive/Personal', read: 'Read and search files', write: 'Create and replace files', tools: 11, state: 'ok' },
  { id: 'bank', name: 'Business bank', icon: 'bank', by: 'Open banking', account: 'Account ···· 4821, read only', read: 'Balances and lines', write: 'Prepare a transfer. Your bank confirms it with you.', tools: 6, state: 'expiring', note: 'Consent ends in 12 days' },
  { id: 'bitwarden', name: 'Bitwarden', icon: 'key', by: 'Official', account: 'Machine account, 4 secrets', read: 'Read the secrets you shared with it', write: 'Rotate a secret', tools: 5, state: 'ok' },
  { id: 'sentry', name: 'Sentry', icon: 'activity', by: 'Official', account: 'loftline', read: 'Issues and releases', write: 'Resolve, assign', tools: 8, state: 'error', note: 'Sign-in expired yesterday' },
];
const DIRECTORY = [
  ['Linear', 'Issues and projects', 'Official'], ['Notion', 'Pages and databases', 'Official'], ['Slack', 'Messages and channels', 'Official'], ['Gmail', 'Mail', 'Official'], ['Google Calendar', 'Events', 'Official'], ['Google Drive', 'Files', 'Official'],
  ['Stripe', 'Payments and invoices', 'Official'], ['Vercel', 'Deployments and logs', 'Official'], ['Cloudflare', 'Workers, DNS, logs', 'Official'], ['Postgres', 'Read a database', 'Community'], ['Figma', 'Files and comments', 'Official'], ['Home Assistant', 'Devices at home', 'Community'],
];

/* Ready-made lines an orchestrator answers with when the person types in the mock-up. */
const REPLIES = [
  'Noted. I split that into one thread and will bring you only what is yours to decide.',
  'On it. It runs on pluto, so it keeps going if this PC sleeps.',
  'Done. I added it to the goal as a criterion, so the loop checks it each run.',
];
