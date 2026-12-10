---
name: verify-run-queue
description: Check the console's message queue (RunService in src/server/core/run-service.ts - start, steer, steerQueued, enqueue, dequeue, drain, interrupt) in every order its events can happen. Use before finishing any change to run-service.ts, to how a turn ends, or to what the engine's send, read, steer or interrupt promise; and when asked whether a queued message can be lost, sent twice, sent out of order, or left stuck.
---

# Verify the run queue

A message typed in the console ends up in a real chat of a desktop app. `RunService` decides when:
at once, into the running turn, or from a queue once the turn has ended. Its methods give way at
every engine call and every timer, so the person's clicks, the engine's answers, timers and the
turn's end can fall in any order. Tests try a few orders. This check tries all of them, within
stated bounds, on the real code.

## What is checked

| Property | In one sentence | If it breaks |
| --- | --- | --- |
| `exactly-once` | A message the console accepted is in exactly one place: in the queue, on its way into the running turn, handed to the desktop once, or handed back to the person. | A message is typed into a real chat twice, or never arrives. |
| `one-at-a-time` | The console never starts a turn in a chat while the turn it started before is still running. | Two writers in one desktop chat. |
| `in-order` | Messages wait in the queue in the order they were queued; one that could not join the running turn goes back to its own place. | The agent gets follow-ups in another order than the person queued them. |
| `no-stuck` | When nothing runs and nothing is pending, the queue is empty. | A queued message sits there forever while the agent is idle. |
| `no-crash` | No step throws what the code does not mean to throw; no promise is left rejected. | A 500, or a request lost part-way. |

## Run it

```bash
npx tsx .claude/skills/verify-run-queue/check.mts
```

About 25 seconds. Exit code 0 means: every property holds, or fails only as
`known-findings.json` already records. Each line reads:

- `ok    <property>`: it held in every order searched.
- `KNOWN <property>`: it is broken in a way already recorded. Not caused by your change; printed
  every time so it is not forgotten.
- `FAIL  <property>`: new. The numbered list under it is the shortest order of events that breaks
  it, in the code's own words (`the person presses "send now" on queued "b" (steerQueued)`,
  `engine.read answers: the desktop is idle`), and `Then:` says what was wrong at the end.
- `NOT COMPLETE` on a scenario line: the search was cut before its end, so the result covers less
  than it says. Lower that scenario's bounds until it ends by itself.

`npx tsx .claude/skills/verify-run-queue/check.mts --only queue` runs one scenario (`queue`,
`stop`, `desktop`, `steer`) while you work on something.

## Does your change touch it?

Run the check when the diff touches any of these:

- `src/server/core/run-service.ts`: `start`, the end-of-turn branch of its `emit`, `steer`,
  `deliver`, `steerQueued`, `enqueue`, `dequeue`, `drain`, `interrupt`, or the `active`, `queues`
  and `draining` maps.
- What an engine's `send`, `read`, `steer` or `interrupt` may do or answer
  (`src/shared/contract.ts`), when `RunService` relies on it.
- The routes that call those methods in `src/server/server.ts` (`/messages`, `/queue/:itemId/steer`,
  `/queue/:itemId`, `/interrupt`), if they come to call them in a new way.

## What it covers, and what it does not

It runs the real `RunService`, `EventHub` and `bindEvents`. The engine and the clock are stand-ins
inside `check.mts`: an engine call stays unanswered until a step answers it, and a timer fires only
when a step fires it. JavaScript runs one thing at a time and `RunService` gives way only at an
engine call or a timer, so the orders of those steps are all the orders there are.

Bounds (in `SCENARIOS`): one chat, one engine; one message sent directly; two or three queued; at
most one each of send-now, take-back, stop, a typed-in steer, a turn the desktop starts by itself,
a failing read, a failing steer. Each of the four scenarios is searched to its end. More messages
or two of the same action at once are not covered.

Assumed of the engine: `send` returns its emitter at once and does not throw; `steer` can succeed
only while some turn is running; a stop answered `{}` has ended the turn it was asked about.

Not covered: `reconcile` and the 30-minute watch on a silent turn; `decide`, `release`, `dispose`,
`holding`; turns started with `observe: true` (a new chat); what the routes add (validation,
`sendBlocked`); the page; a server restart (the queue is in memory and is lost); and whether the
desktop became busy in the instant between `drain` reading it and sending.

Coverage record:

| Code | Checked through |
| --- | --- |
| `run-service.ts` `start`, end-of-turn branch of `emit` | steps "the person sends", "the turn ends"; `one-at-a-time`, `exactly-once`, `no-stuck` |
| `run-service.ts` `enqueue`, `dequeue`, `drain` | steps "queues", "takes back", timers, `engine.read answers`; all five properties |
| `run-service.ts` `steer`, `deliver`, `steerQueued` | steps "types into the running turn", "send now", `engine.steer …`; `exactly-once`, `in-order` |
| `run-service.ts` `interrupt` | steps "presses stop", `engine.interrupt answers`; `no-stuck`, `one-at-a-time` |

Last confirmed to describe the code at commit `71435eb` (2026-12-10). If
`git log 71435eb.. -- src/server/core/run-service.ts` shows commits, the check may be behind the
code: read them against the table above before trusting a pass. Move this commit forward only
after you have done that and the check and the self-test both pass.

## Known findings

`known-findings.json` lists properties the current code breaks. Today it is empty.

One was found when this check was written and fixed on 2026-12-10: `steerQueued` put a message the
turn refused back at the index it was taken from, so when a message ahead of it had left the queue
in between, it landed behind one queued after it (queue a, b, c; send-now b; take a back; the
engine refuses b; the queue was c, b). Each queued message now carries its `order`, and goes back
before the first one with a later `order`. The mutant `send-now-returns-to-old-index` puts the old
line back and must fail `in-order`.

When you fix a finding, remove its entry in the same change (the check fails if an entry no longer
reproduces), and add a mutant that puts the old line back (see below). Do not add an entry to make
a new `FAIL` pass without the person's say: a new failure is a bug in the change, or an error in
the check, until shown otherwise.

## A real bug, or the check's mistake?

Walk the printed history through `run-service.ts`, one numbered step at a time.

- Every step could happen with a real engine, and the code does what `Then:` says: a real bug.
  Report it with the history. Fix the code only if that is your task.
- A step could not happen (the stand-in engine answered in a way no engine can): the check's
  mistake. Tighten when that step is offered, in `World.steps()`, with a comment saying why, and
  add the assumption to the list above.
- `replay lost its way`: the same choices gave another result, so something in `RunService` now
  waits on a thing the check does not control (a new engine call, a real timer, a real clock).
  Give it a stand-in in `World`.
- `no-crash` with `engine.<name> is not a function`: `RunService` now calls an engine method the
  stand-in lacks. Add it to the stand-in engine as a call that a step answers.

## When a change is meant to alter the rules

- A new action of the person, or a new engine call: add its step in `World.steps()`, and say in
  `World.check()` where a message is while that call is unanswered, so `exactly-once` still adds
  up to one.
- A promise that changes on purpose (say, the queue may reorder): change the sentence in
  `PROPERTIES`, the check in `World.check()` and the table above together. Never delete a check to
  get a pass.
- Then run the self-test.

## The check can fail

```bash
npx tsx .claude/skills/verify-run-queue/check.mts --self-test
```

About 30 seconds. For each entry in `MUTANTS` it copies `src/` into `.verify/run-queue/` (ignored
by git, removed afterwards), makes one small edit to the copy of `run-service.ts` (does not put a
refused message back; leaves a copy in the queue; stops refusing a second turn; stops sending the
next message at a turn's end), and requires that the named property fails. The working tree is not
touched. A fifth mutant puts back the old `steerQueued` line and must fail `in-order`.

`FAIL … its edit no longer fits`: the line a mutant edits has changed. Update the mutant's `find`
text to the new line, keeping the same break. `FAIL … still holds`: the check can no longer see
that break, which is a hole in the check; fix `check.mts`, not the mutant.

## Keeping it true

`/pstack:maintain-formal-verification-skill` brings this back in line after changes that did not
recheck it.
