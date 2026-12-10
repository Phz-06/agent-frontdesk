# Switch agents and chats

A person moves between agents on the rail at the left and between an agent's chats in the list
beside it. The header, the timeline and the composer follow, the address names the open chat, and
what was typed in a chat is still there on coming back.

## Sub-features

- `switch-agent-click` opens an agent by its button on the rail.
- `switch-agent-key` opens an agent by Alt and its number.
- `switch-chat` opens a chat from the list.
- `switch-address` opens a chat by its address and keeps the address in step.
- `switch-draft` keeps each chat's unsent text and marks the chat as holding a draft.
- `switch-search` narrows the list by title, shows an empty state, and is reached by a shortcut.
- `switch-quota` shows an agent's quota on its rail button.
- `switch-show-desktop` offers to open the chat in the desktop app where the agent can (Claude in the fixture).

## How to get to it (user POV)

- Choose an agent's button on the rail.
- Press Alt+1, Alt+2, … for the first, second, … agent on the rail.
- Choose a chat in the list.
- Open or reload the page at `/#<agent>/<chat>`.
- Type in `搜索聊天`, or press ⌘K (Control+K off macOS) to put the cursor there.
- Hold the pointer over an agent's button for its quota card.
- Choose `在 Claude 打开` in a Claude chat's header.

## Driving it with control

Preconditions:

- Baseline state; the open chat is `codex/acceptance`.

- **Agent by click.** Run `control click '#engine-dock [data-engine="claude"]'`, then `control wait --js "document.querySelector('#engine-label').textContent === 'Claude'"`. `control text '#session-title'` prints `Claude · 快捷切换验收`, `control eval 'location.hash'` prints `#claude/acceptance`, and the button's `aria-pressed` is `true`.
- **Draft is kept.** Run `control fill '#prompt' '留在 Claude 的草稿'`, then `control press Alt+1`. `control eval "document.querySelector('#engine-label').textContent"` prints `Codex` and `control eval "document.querySelector('#prompt').value"` prints an empty line. Run `control press Alt+2`: the same two reads give `Claude` and `留在 Claude 的草稿`.
- **Chat by click.** Run `control click '#session-list [data-session="empty"]'`. `control text '#session-title'` prints `Claude · 待开始的聊天`, the address ends in `#claude/empty`, and `control text '#timeline'` includes `从一条消息开始`. The box is empty: the draft belongs to the other chat.
- **Draft mark.** Run `control text '#session-list [data-session="acceptance"]'`. It includes `草稿`.
- **Chat by address.** Run `control goto '/#codex/acceptance'`. The header reads `Codex · 快捷切换验收` and the Codex button is the pressed one. Run `control reload`: the same chat is open.
- **Search, match.** Run `control fill '#session-search' '待开始'`. `control text '#session-list .session-row' --all` prints one line, `Codex · 待开始的聊天 …`.
- **Search, nothing.** Run `control fill '#session-search' '没有这个聊天'`. `control text '#session-list'` prints `没有匹配的聊天`.
- **Search, cleared.** Run `control fill '#session-search' ''`. Both chats are listed again.
- **Search by shortcut.** Run `control click '#conversation'`, then `control press Mod+K`. `control eval 'document.activeElement.id'` prints `session-search`.
- **Quota.** Run `control hover '#engine-dock [data-engine="codex"]'`, then `control text '#engine-dock [data-engine="codex"] .quota-card'`. It shows `5 小时` at `66%` and `每周` at `50%`. Claude's card says `验收样例：此引擎未公开额度`.
- **Open in the desktop app.** Run `control goto '/#claude/acceptance'`, `control wait '#show-desktop'`, `control click '#show-desktop'`. `control logs fixture --lines 3` ends with `show in desktop: acceptance`, and no error notice shows (`control eval "document.querySelector('#notice').hidden"` is `true`). In a Codex chat the button is not shown: `control wait '#show-desktop' --gone`.

## Gotchas

- `#engine-label` is for screen readers and has no size on screen, so `control text` and `control wait '#engine-label'` do not see it. Read it with `eval`, as above.
- An agent opens on the chat it last showed, or on a chat with news, not always on the first in the list. Name the chat with `goto` when a recipe needs a certain one.
- Drafts, read marks, theme and language live in the run's Chrome profile. They survive `reload` and are gone after `down`.
- The quota card's reset time counts down (`1 小时后重置`, then `59 分钟后重置`). Assert the percentages.
- After a turn finishes, the agent's rail button carries the reply's first words for a while; match the button by `data-engine`, not by its text.
- Antigravity has no rail button in the baseline. Switch it on first (see `agents.md`), and then it answers to Alt+3.
