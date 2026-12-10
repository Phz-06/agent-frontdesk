# Agent Frontdesk verification map

This directory is the maintained source for verifying what a person can do in the console's page.
Read this index before driving, then use the matching feature file as the recipe. `control` stands
for `node .claude/skills/verify-agent-frontdesk/control.mjs`.

## Baseline preconditions

- `control up` has printed `ok    up:` in this checkout, and `control doctor` prints no `FAIL`.
- The page is in Chinese (the default of `up`). Texts quoted in the feature files are the Chinese ones.
- The fixture is as started: agents `codex` and `claude` on, `antigravity` listed and off; each agent
  has the chats `acceptance` (one finished turn, first message `把控制台做成能一键调度多个引擎的工作台`)
  and `empty`. `control down` then `control up` gives this state back.
- No run is in progress: `control doctor` says `runs in progress: none`.
- Never drive an instance this run did not start.

## Driving conventions

- Start each recipe from the baseline unless its preconditions say otherwise.
- Prefer ids and data attributes over shown text, and shown text over position.
- Treat every command as literal. Keep the quotes.
- Act with `click`, `fill`, `press`, `hover`; read with `text`, `eval`, `api`.
- Wait with `control wait`, never with `sleep`. A send in the fixture ends after about ten seconds.
- A recipe that changes the fixture (a sent message, a new chat, an agent switched on) says so;
  restart the run before a recipe that needs the baseline.

## Proof and skip reporting

- Capture the action and what followed: `control snap <feature>-<state>` at each state the recipe
  names, and keep `actions.log`.
- A proof of something sent or changed includes a second look that does not go through the page:
  `control api …`, `control logs fixture`, or the run's `scratch/settings.json`.
- Name the feature id and the entry point used with every artifact.
- Report an entry point that could not be driven with the command tried and what stopped it.
- Do not report an entry point as verified through a different one.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph on what the person sees. Then exactly
four H2 sections, in this order:

1. `Sub-features`: short ids, one line each.
2. `How to get to it (user POV)`: every way a person reaches it.
3. `Driving it with control`: starts with `Preconditions:`, then labeled bullets that pair each
   action with an exact command and what must be seen.
4. `Gotchas`: what wastes or spoils a run.

Keep implementation out of the map: only what a person does, stable handles, needed state, commands
and what is seen.

## Features

- [Send a message](./send-message.md): sending by button and by Enter, the run as it goes, the
  finished turn, stopping, queueing, and a turn waiting on the desktop app.
- [Switch agents and chats](./switch-agents-and-chats.md): the agent rail, the chat list, a chat's
  address, search, and the draft each chat keeps.
- [Start a new chat](./new-chat.md): the three ways in, the project picker, and the first message.
- [Switch an agent on or off](./agents.md): the Add Agent dialog and what the console remembers.

## Not mapped yet

These exist in the page and have no recipe here. A change to one of them is not verified by this
map until a feature file is written for it: settings (language, theme, rail layout, avatars),
renaming and reordering agents, the file preview side panel, attachments and referring to another
chat, dictation, the usage dialog, the session info popover, and the narrow layout.
