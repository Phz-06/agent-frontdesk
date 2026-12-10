---
name: verify-agent-frontdesk
description: Drive the Agent Frontdesk web console the way a person does and capture proof, against a fixture with stand-in agents (no desktop app is called). Use after a change to the page (src/client), the shared kit, or the server's core (routes, RunService, presentation, event hub) to prove in the real page that it works, and when asked to "verify", "show it working" or "take a screenshot of the console". Not for the real desktop bridges or the native helpers.
---

# Verify Agent Frontdesk

The console is a web page (`src/client`) served by a Node server (`src/server`). This skill starts a
private copy of both, with three stand-in agents in place of the desktop apps, opens the page in a
headless Chrome, and drives it with real clicks and keys. Everything goes through one helper:

```bash
node .claude/skills/verify-agent-frontdesk/control.mjs help
```

Below, `control` stands for `node .claude/skills/verify-agent-frontdesk/control.mjs`. Run it from the
checkout you are verifying (a worktree too: it drives the checkout it is run in).

## What this proves, and what it does not

- **Proves:** the page and the server's core, end to end, as a person meets them: the agent rail, the
  chat list, a chat's timeline, the composer, sending, the run state, queueing, stopping, dialogs.
- **Does not prove:** anything that needs a real desktop app. The data adapters
  (`src/server/*-bridge.ts`, `src/server/plugins/`), the window helpers (`src/server/native/`) and
  Windows are outside this harness. For those, `npm test` holds what can be held without an app, and
  `skills/add-desktop-engine/references/acceptance.md` lists what is checked against the real app.
- **Never point this at a real instance** (one started with `npm start`, `npm run dev`, or
  `node dist/server/server.js`). There, a request about one agent already keeps its desktop app
  ready, the new-chat page reads the desktop's menus live, and a send writes into a real chat. Any
  check on a real instance needs the person's go-ahead first, and is not done with this helper: it
  only ever drives the fixture it started itself.

## Launch

```bash
control up
```

It needs `node_modules` (`npm ci`) and Chrome, Chromium or Edge (`CHROME_BIN` names another binary).
It does not need a build and does not touch `dist/`. It starts, each on a free port:

1. the fixture, `test/preview-server.ts`: agents Codex and Claude switched on, Antigravity listed as
   not installed; each has the chats `acceptance` (one finished turn) and `empty`;
2. Vite, serving the page from `src/client` and handing `/api` and `/uploads` to the fixture;
3. a headless Chrome with its own empty profile, 1440 wide, opened on the console.

Ready is when `up` prints `ok    up: http://127.0.0.1:<port>`: by then the fixture has answered with
its chats and the page has drawn the agent rail and the chat list. `up --lang en` opens the page in
English (the default is Chinese, which the fixture's own texts are in).

Two runs side by side: give each a name, `control --run second up`, and pass `--run second` to every
later command. Each run has its own ports, its own console settings file and its own Chrome profile.
What they share: files uploaded through the page land in `/private/tmp/agent-frontdesk-preview-uploads`
(fixed in `test/preview-server.ts`).

## Doctor

```bash
control doctor
```

Read-only. Run it first whenever something looks off, and before trusting a run you did not just
start. It answers: are the three processes the ones this run started; does each port belong to them;
do the stand-in agents answer; is the tab the console; which chat is open; is a run in progress; and
is the fixture older than the server sources. A line starting `FAIL` says what to do. The one you
will meet most: after editing `src/server`, `src/shared` or `test/preview-server.ts`, the fixture is
stale (it does not reload), so `control down` then `control up`. A page change needs neither: Vite
applies it; `control reload` if in doubt.

## Drive

Start from the feature map: `features/README.md` lists the mapped features, and each feature file
gives the exact commands and what must be seen. The commands:

| Command | What it does |
| --- | --- |
| `control click <css> [--text t] [--nth n]` | A real mouse click at the middle of the element. Refuses an element a person cannot see, one that is disabled, and one covered by something else. |
| `control hover <css>` | Moves the pointer there (for what only shows under the pointer). |
| `control fill <css> <text> [--append]` | Clicks the field and types the text in as a paste does; replaces what was there unless `--append`. |
| `control press <key> [--in <css>]` | `Enter`, `Tab`, `Escape`, `Shift+Enter`, `Alt+1`, `Mod+K` (`Mod` is ⌘ on macOS, Control elsewhere). |
| `control wait <css> [--text t] [--gone] [--timeout ms]` | Until a person can see it (or it is gone). `control wait --js '<expression>'` waits for a condition. |
| `control text <css> [--all]` | What a person reads there. |
| `control goto <path>` / `control reload` | `control goto '/#codex/acceptance'` opens a chat by its address. |
| `control viewport <w> <h>` / `control viewport reset` | The page's size; `390 844` gives the narrow layout. |
| `control eval '<expression>'` | A read-only look at the page. |
| `control api [METHOD] <path> [json]` | The server's own answer, as a second look: `control api /api/activity`. |
| `control console` / `control logs [fixture\|vite\|chrome]` | What the page wrote to its console; what the servers wrote. |

Handles, in order of preference: the ids in `src/client/index.html` (`#prompt`, `#send`, `#stop`,
`#queue`, `#new-chat`, `#session-search`, `#run-state`, `#session-title`, `#engine-label`); the data
attributes the page writes (`#engine-dock [data-engine="claude"]`, `#session-list [data-session="acceptance"]`,
`#timeline article.turn`, `[data-agent-toggle="antigravity"]`); then `--text` with what is shown.
The ids and data attributes are the same in both languages; shown text is not.

Act with `click`, `fill` and `press` only. `eval` is for reading: calling the page's functions or
`element.click()` from it proves nothing about what a person can do. Never wait with `sleep`: a send
takes about ten seconds in the fixture, so `wait` for what must appear.

## Evidence

```bash
control snap <name>
```

writes `<name>.png` (the page) and `<name>.txt` (time, address, open agent and chat, checkout and
commit, then the page as assistive technology reads it) into `.verify/<run>/evidence/`. Every
command also adds a line to `actions.log` there: what was done, to what, and what came of it.
`.verify/` ignores itself in git; nothing in it is committed. The fixture's chats are made up, so
these pictures hold no real chat.

What counts as proof:

- The person's own path: the button, field or key they would use. Not an API call in place of a
  click, and not `eval`.
- The action and what followed, not only the last screen: `snap` before, during (a run in progress)
  and after, with `actions.log` between them.
- The effect behind the page as well as on it: `control api /api/sessions/<agent>/<chat>` for what
  the server now holds, `control api /api/activity` for what is running, `control logs fixture` for
  what reached the stand-in agent, `.verify/<run>/scratch/settings.json` for the console's own
  settings (read it before `down`, which removes it).
- A clean console: `control console` prints nothing for a healthy page.
- What could not be reached is reported as not verified, with the command that failed and why. A
  different path that happened to work does not stand in for it.

## Cleanup

```bash
control down
```

Stops the fixture, Vite and Chrome this run started (by the process ids it recorded, checked against
their start times; never by name) and removes the run's scratch folder (Chrome profile, settings
file). It keeps `.verify/<run>/evidence/` and `.verify/<run>/logs/`. Run it after a failed attempt
too. `up` refuses to start over a run that is still up.

## Helpers

`control.mjs` is the only helper, and every use of it is shown above. It needs Node 22 or later and
has no dependency of its own.

## Keeping this true

`features/` is the maintained map of what can be driven here. When the page gains or loses a way to
reach a feature, or a handle above changes, update the feature file in the same change.
`/pstack:maintain-verification-skill` does a full pass.
