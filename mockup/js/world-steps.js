/* ── A thread that answered with a to-do list. The orchestrator read it and made it five steps, each with the
      input it needs, instead of passing the list on. ── */
proj('banter').threads.splice(1, 0, { id: 'upload', g: 'testflight', title: 'Upload the first TestFlight build', st: 'idle', repo: 'banter', branch: 'release/0.1.0', diff: [64, 3], model: 'Opus 5.5', acct: 'ai', machine: 'pc', ago: '6m', kids: [],
  msgs: [
    { r: 'user', text: 'Get the first build onto TestFlight.' },
    { r: 'work', text: 'Worked for 11m 20s' },
    { r: 'reply', paras: ['The release build is archived and signed: **0.1.0 (1)**, on `release/0.1.0`. Before I can upload it I need five things from you:'],
      list: ['Your App Store Connect **issuer ID** (Users and Access, Integrations, App Store Connect API).', 'An **API key** with the App Manager role. Create it on the same page, download the `.p8` file and give me what is inside.', 'Confirm the **bundle ID**. I used `app.banter`; it cannot change once the app is on the store.', 'The **What to Test** text testers will see. My draft is in `fastlane/metadata/testflight.txt`.', 'Whether to **invite the four testers** of the Internal group as soon as Apple has processed the build, or only upload.'],
      after: 'Once I have these I upload with `xcrun altool`, wait for processing and report back.' },
  ] });
goalOf(proj('banter'), 'testflight').criteria.splice(3, 0, { text: 'First build uploaded to TestFlight', t: 'upload', state: 'you' });
ITEMS.push({
  id: 'tf', p: 'banter', g: 'testflight', t: 'upload', kind: 'question', age: '6m', rank: 1.5, blocks: 'Holds the first TestFlight build',
  ask: 'Five things before the first TestFlight upload',
  line: 'The upload thread built and signed 0.1.0 (1), then listed five things only you can do. I made them five steps, each with the answer it needs; they go back to the thread together.',
  asked: 'Get the first build onto TestFlight.',
  checks: [['ok', 'Build', '0.1.0 (1) archived and signed on This PC'], ['ok', 'Read for you', 'Five points of its answer need you; the rest it does by itself'], ['warn', 'Not uploaded', 'Nothing has reached Apple yet']],
  ev: [],
  opts: [{ label: 'Send all five', hint: 'Your answers go back to the thread together.', does: 'Sent', rec: true, primary: true, reply: true }],
  steps: [
    { id: 'issuer', kind: 'value', head: 'Issuer ID', q: 'Your App Store Connect issuer ID', help: 'In App Store Connect, Users and Access, then Integrations: the ID above the list of keys.', hold: 'Paste the issuer ID, as 69a6de7f-…', link: 'Open App Store Connect', sample: '69a6de7f-03f1-47e3-e053-5b8c7c11a4d1' },
    { id: 'key', kind: 'secret', head: 'API key', q: 'An API key with the App Manager role', help: 'Create it on the same page, download its .p8 file, and paste what is inside.', safe: 'Saved to Bitwarden as banter/asc-api-key. The thread reads it from there; it never appears in the conversation.', hold: 'Paste the private key', link: 'Open App Store Connect', sample: '-----BEGIN PRIVATE KEY-----' },
    { id: 'bundle', kind: 'choice', head: 'Bundle ID', q: 'Which bundle ID?', help: 'It cannot change once the app is on the App Store.',
      opts: [{ label: 'app.banter', hint: 'Your domain, reversed. What the build uses now.', rec: true }, { label: 'app.banter.ios', hint: 'Leaves app.banter free for a Mac app later. The thread rebuilds first.' }] },
    { id: 'notes', kind: 'text', head: 'What to Test', q: 'What testers should try', help: 'Shown to testers in TestFlight. The thread drafted it from the goal; change what you like.', draft: 'Practise a two-minute conversation aloud, then open its timeline. Tell us where it hears a word wrong or misses a sentence.' },
    { id: 'invite', kind: 'choice', head: 'Testers', q: 'Invite the testers once Apple has processed it?', help: 'Processing usually takes 10 to 30 minutes. The Internal group has 4 testers.',
      opts: [{ label: 'Upload and invite the 4 testers', hint: 'They get an email from TestFlight as soon as the build is ready.', rec: true }, { label: 'Upload only', hint: 'You invite them yourself, from TestFlight.' }] },
  ],
});
CONVO.banter.push({ r: 'echo', at: '17:36', text: 'The upload thread finished its part and listed five things only you can do. I made them five steps. The API key goes to Bitwarden, never into the thread.', item: 'tf' });
