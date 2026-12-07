# Threads and goals: how they link, and when a goal is achieved

A design note for Echo. It is a proposal, drawn in the mock-up; nothing here is built yet.

## The three questions, answered

| Question | Answer |
|---|---|
| Can one thread serve several goals? | Yes. A link joins a thread to a check of a goal, and a thread can have any number of links, in its own project or in another one. |
| May a thread have no goal? | Yes. Most quick questions and explorations never get one. A thread the loop of a goal starts always has one, because that goal is why it exists. |
| What counts as evidence? | Anything that shows the check is true: a thread's result, a document, a message received, a bank line, a photo, a phone call, or your own word. Each check says who decides it is met, and for some checks that is only you. |

## The model

- **A goal** is a sentence and its checks. A check is one thing that must be true.
- **A link** joins one thread to one check. It records who made it and what the thread does for the check: it works for it, or its result is the proof.
- **Progress is counted in checks, never in threads.** A thread that finishes does not move a goal; a check that is met does. So a thread linked to three goals is never counted three times, and ten finished threads with no proof move nothing.

## Rules for links

1. **A thread started by a goal's loop declares its check when it starts.** The orchestrator knows why it starts the thread, so nothing is guessed.
2. **A thread you start has no goal unless you say so.** You can name a goal in the request, or link one later from the thread's page.
3. **The orchestrator may suggest a link, and never makes one silently.** A suggestion shows on the thread as "Suggested", with Link and Dismiss. A dismissed suggestion is not made again.
4. **Links cross projects.** A thread in Accounting can work for a check of Company's goal. The thread still belongs to its own project and its own orchestrator; the other goal only reads its result.
5. **Unlinking never deletes work.** It only says the thread no longer counts for that check. If it was the check's proof, the check goes back to not met.
6. **A thread's page shows every goal it works for**, each with its check. A goal's page shows, under each check, every thread that works for it.

## Rules for proof

1. **Each check has a decider.** Echo decides when the proof is a fact it can read. You decide when it is not. This is a setting of the check ("Only I can say"), and you can change it at any time.
2. **Echo decides by itself only on facts.** A pull request merged, a payment on the bank statement, a receipt received by mail, a file that exists. It reads the fact again on each run of the loop, so a check can go back to not met: a merge reverted, a payment bounced.
3. **A thread saying "done" is not proof.** A finished thread on an unmet check shows as "Finished", not "Met". The orchestrator must then attach a proof, ask you, or start more work.
4. **Proof need not be digital.** A check can wait for a signed paper, a phone call, a visit to the site. It then names the proof it waits for ("Proof: a scan of the signed copy"), and you mark it met when you have it. Adding the scan or a photo is optional: your word is a proof, and it is recorded as yours with its date.
5. **Some checks are only yours.** "You are happy with the kitchen", "the master sounds right on small speakers", "the review is signed off". Echo can prepare everything around them and remind you; it never marks them.
6. **A proof is shown where the check is**, in one line: what it is, and when. "Merged #144", "The rights society's confirmation · 12 Oct", "You said so · 17:42".
7. **Anything you marked can be unmarked** ("Not met after all"), and so can anything Echo marked.

## When a goal is achieved

- **By default, when every check is met.** Echo then stops its loop and tells you in the next briefing.
- **Or when you say.** A goal can be set to "When I say": Echo never closes it, even with every check met, and you can close it with checks still open. Use it when the checks cannot say everything, which is common outside code.
- **A standing goal is never achieved.** It is kept true, run after run.
- **An achieved goal can be reopened.** Its checks, links and proofs are kept.

## What the orchestrator does with this

- On each run of a goal's loop: read the facts again, mark what is now proven, start threads for checks nobody works for, and bring you the checks that are yours.
- When a thread finishes: look at the checks it is linked to. Proven: mark them. Not proven: say what is missing.
- When a check is yours and its proof seems to have arrived (a mail, a document), bring it to you as an action; do not mark it.
- Never add a check to a goal by itself. It can propose one; adding it is your call.

## What the mock-up shows

- **A goal's page.** Under each check: its threads with their state, the proof it was met by, or the proof it waits for. A check that is yours has "Mark as met". Each check has options: Mark as met or Not met after all, Only I can say, Remove. Under the checks, "Achieved: When every check is met / When I say", and "Mark as achieved".
- **A thread's page.** A strip at the top: "For", then each goal with its check; goals of another project carry that project's mark. Its options tick and untick goals. Under the composer: the goal, or "2 goals".
- **Examples to open:**
  - Builder, the thread "Replies of Monday 23 November": two goals, one in another project.
  - Builder, the goal "Scene review": a check only you can sign off.
  - Home and family, the goal "Kitchen redone before Christmas": a proof that is a phone call, a check that is your opinion, and a goal you close yourself.
  - Small company, the goal "Annual accounts approved and filed": threads of Accounting working for a check of Company, and proofs on paper.
  - Musician, the goal "Low Tide out on 15 January": a master only your ears can approve.

## Still open

- **Who else can attest.** A partner, an accountant or a client could be the decider of a check. Not drawn; Echo has one person today.
- **Proof that expires.** An insurance certificate or a consent is true until a date. A check could carry that date and reopen by itself.
- **Weight.** Every check counts the same in "2 of 6". Some goals may want one check to matter more; not proposed.
