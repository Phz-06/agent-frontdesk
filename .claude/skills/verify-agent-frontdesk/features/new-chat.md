# Start a new chat

A person opens an empty page for the agent on screen, picks the project the chat belongs to under
the composer, and sends a first message. The chat is made by that message: it then appears at the
top of the list, running.

## Sub-features

- `new-open-button` opens the new-chat page from the button above the list.
- `new-open-key` opens it with the shortcut.
- `new-open-project` opens it from a project's row, with that project chosen.
- `new-target` shows and changes where the chat will start.
- `new-first-message` makes the chat with the first message.

## How to get to it (user POV)

- Choose `新建聊天` above the chat list.
- Press ⌘⇧O (Control+Shift+O off macOS).
- Hold the pointer over a project in the list and choose the `+` at its right.

## Driving it with control

Preconditions:

- Baseline state; the open chat is `codex/acceptance`.
- `new-first-message` adds a chat to the fixture; restart the run before a recipe that needs the baseline.

- **Open by button.** Run `control click '#new-chat'`. `control text '#session-title'` prints `新建聊天`, `control eval 'location.hash'` prints `#codex`, and `control text '#timeline'` includes `和 Codex 开始新聊天`. The list still has two chats: nothing is made yet.
- **Open by key.** Run `control goto '/#codex/acceptance'`, `control click '#conversation'`, `control press Mod+Shift+O`. The same page: title `新建聊天`, address `#codex`.
- **Open from a project.** Run `control goto '/#codex/acceptance'`, `control hover '#session-list .side-project-head'`, `control click '#session-list [data-project-new]'`. The new-chat page opens and `control text '#new-target-name'` prints `agent-frontdesk`.
- **Where it starts.** Run `control click '#new-target'`. `control text '[role=option]' --all` lists `agent-frontdesk`, `不指定项目` and `其他文件夹…`. Run `control press Escape`: the list closes and the choice is unchanged.
- **First message.** Run `control fill '#prompt' '新聊天的第一条'`, `control press Enter`, `control wait '#stop'`. The address becomes `#codex/draft-<number>`, and `control eval "document.querySelector('#session-list .session-row').className"` includes `is-running`: the new chat is first in the list. Capture `control snap new-chat-running`.
- **Second look.** Run `control api '/api/sessions?engine=codex'`. The first entry's `id` starts with `draft-` and its `title` is `新建聊天`.

## Gotchas

- The `+` on a project row shows only under the pointer. Without the `hover` first, `click` fails with `is covered by`, which is right: a person could not press it either.
- Opening the new-chat page makes nothing. Only the first message does; assert the list before and after.
- The fixture does not keep the turns of a chat made during the run: after `control reload` the new chat is listed and empty.
- The project a new chat last started in is remembered per agent in the Chrome profile, so `#new-target-name` can read `不指定项目` or `agent-frontdesk` depending on what was done before in the run. Open from the project row when the recipe needs a certain one.
- The fixture's agents ask nothing before a new chat. The desktop-read controls a real agent shows there (model, environment, worktree) cannot be driven here.
