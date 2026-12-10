# Switch an agent on or off

A person opens the Add Agent dialog from the rail, sees every agent the console knows with whether
it is on and whether its desktop app was found, and flips a switch. An agent switched on gets a
button on the rail at once; switched off, the button leaves. The console remembers the choice.

## Sub-features

- `agents-open` opens the dialog and lists every agent with its state.
- `agents-on` switches an agent on: it joins the rail.
- `agents-off` switches it off: it leaves the rail.
- `agents-remembered` writes the choice to the console's settings file.
- `agents-close` closes the dialog.

## How to get to it (user POV)

- Choose the `+` (`添加 Agent`) under the agents on the rail.
- Choose the gear (`设置`) at the foot of the rail: the same list is the first group there.

## Driving it with control

Preconditions:

- Baseline state: `control text '#engine-dock'` names Codex and Claude, not Antigravity.

- **Open.** Run `control click '#add-engine'`, then `control wait '#agents-dialog[open]'`. `control text '#agents-content [data-agent]' --all` prints three lines: `CX ⏎ Codex ⏎ 已启用 · 桌面版已连接` (`CX` is the stand-in's face), `Claude ⏎ 已启用 · 桌面版已连接`, `Antigravity ⏎ 未启用 · 这台电脑上没找到它的桌面版`.
- **Switch on.** Run `control click '#agents-content [data-agent-toggle="antigravity"]'`, then `control wait '#engine-dock [data-engine="antigravity"]'`. `control text '#agents-content [data-agent="antigravity"]'` now ends with `已启用 · 桌面版已连接`. Capture `control snap agents-on`.
- **Second look.** Run `control api /api/engines`: `engines` now holds three ids, `codex`, `claude`, `antigravity`. Read `.verify/default/scratch/settings.json`: `"antigravity": true` under `agents`.
- **Switch off.** Run the same `click` again, then `control wait '#engine-dock [data-engine="antigravity"]' --gone`. The row reads `未启用 · 这台电脑上没找到它的桌面版` again, and the settings file holds `"antigravity": false`.
- **Close.** Run `control click '#close-agents'`, then `control wait '#agents-dialog[open]' --gone`.
- **From settings.** Run `control click '#open-settings'`, `control wait '#settings-dialog[open]'`. `control text '#settings-agents [data-agent]' --all` lists the same three agents. Run `control press Escape`, then `control wait '#settings-dialog[open]' --gone`.

## Gotchas

- The settings file path has the run's name in it: `.verify/<run>/scratch/settings.json`. `down` removes it, so read it before.
- The switch's accessible name is `启用 <agent>` whether it is on or off. Its state is `aria-checked`.
- Switching off an agent that has a turn in progress asks first (a note with two buttons in its row) instead of switching. Have no run in progress, or drive the question on purpose.
- Antigravity's stand-in says its desktop app is not installed, so it starts off and, switched on, behaves like the other two. What a real agent does when its app is missing is not shown here.
- The same list in the settings dialog also has the pencil for renaming and the grip for reordering; those are not mapped yet.
