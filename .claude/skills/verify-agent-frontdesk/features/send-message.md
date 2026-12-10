# Send a message

A person types into the composer and sends. Their message appears in the timeline at once, the
run state above the composer says the agent is working, the reply grows as it is written, and when
the turn ends the composer is ready again. While a turn runs they can stop it or queue the next
message.

## Sub-features

- `send-button` sends what is typed with the send button.
- `send-enter` sends with Enter; Shift+Enter makes a new line.
- `send-running` shows the run in progress: the message, the run state, the stop button.
- `send-finished` shows the finished reply and returns the composer to rest.
- `send-stop` stops the turn in progress.
- `send-queue` holds a message until the turn ends, by the queue button or Tab, and lets it be cancelled.
- `send-desktop-wait` shows a turn that waits on a dialog in the agent's desktop app (Claude in the fixture).

## How to get to it (user POV)

- Type in the message box and choose the send button (the arrow at its right).
- Type in the message box and press Enter.
- While a turn runs: type and choose the queue button, or press Tab.
- While a turn runs: choose the stop button (the square that takes the send button's place).

## Driving it with control

Preconditions:

- Baseline state; the open chat is `codex/acceptance` (`control goto '/#codex/acceptance'`).
- Every recipe here adds a turn to the chat; restart the run before one that needs the baseline.

- **Type.** Run `control fill '#prompt' '验证：发送一条消息'`. It answers that `textarea#prompt` now holds the text, and `#send` is no longer disabled.
- **Send by button.** Run `control click '#send'`, then `control wait '#stop'`. The stop button is there within a second.
- **Running.** Run `control text '#run-state'`: `正在执行`. Run `control text '#timeline .user-message' --all`: the last line is the message. Run `control api /api/activity`: the entry for `codex` / `acceptance` has `"running": true`. Capture `control snap send-running`.
- **Finished.** Run `control wait '#timeline .assistant-message' --text '验收任务完成。可以从顶部绿点一键回到此聊天继续工作。' --timeout 20000`, then `control wait '#stop' --gone`. `control text '#run-state'` prints an empty line. Capture `control snap send-finished`.
- **Second look.** Run `control api /api/sessions/codex/acceptance`. The last of `turns` has `"userPrompt": "验证：发送一条消息"` and `"status": "completed"`, and `"activeTurn"` is `null`.
- **Send by Enter.** Run `control fill '#prompt' '第一行'`, `control press Shift+Enter`, `control fill '#prompt' '第二行' --append`: the box holds two lines and nothing was sent. Run `control press Enter`, then `control wait '#stop'`. The new turn's message is `第一行` and `第二行` on two lines.
- **Queue by Tab.** While that turn runs, run `control fill '#prompt' '排队的一条'`, then `control press Tab`. `control text '#queue-list .queue-text'` prints `排队的一条` and the box is empty.
- **Queue by button, then cancel.** Run `control fill '#prompt' '要取消的一条'`, `control click '#queue'`. `control text '#queue-list .queue-text' --all` prints both. Run `control click '#queue-list [data-dequeue]' --nth 1`. Only `排队的一条` is left.
- **Queue goes out.** Run `control wait '#timeline .user-message' --text '排队的一条' --timeout 20000`. The queued message is now a turn of its own, the stop button is back, and `#queue-list` is hidden.
- **Stop.** Run `control click '#stop'`, then `control wait '#stop' --gone`. The last turn in `#timeline` reads `Interrupted` under its message, and `control api /api/activity` has `"running": false` for the chat.
- **Waiting on the desktop.** Restart the run. Run `control goto '/#claude/acceptance'`, `control fill '#prompt' '等桌面端'`, `control press Enter`, then `control wait '#timeline .approval' --timeout 8000`. The card reads `Claude 桌面版在等你批准` with one button, `回到桌面端`, and `control text '#run-state'` prints `等待操作批准`. Capture `control snap send-desktop-wait`. The card leaves by itself about six seconds later and the turn finishes as above.

## Gotchas

- The fixture's turn lasts about ten seconds and cannot be hurried. Wait for the reply text, not a fixed time.
- Only the chat `acceptance` keeps a finished turn. In `empty`, or in a chat made during the run, the turn is gone after `control reload`; that is the fixture, not the page.
- In the fixture, stopping a turn sends the next queued message at once. To see a stopped turn at rest, have nothing queued.
- Clicking `#send` with an empty box fails with `is disabled`, as it should: the helper refuses what a person cannot press.
- `control press Enter` goes to whatever has the focus. After a `click` elsewhere, use `control press Enter --in '#prompt'`.
- While a turn runs, both `#send` and `#stop` are shown once text is typed: sending then is steering, queueing is `#queue`.
- The approval card belongs to Claude's stand-in only; Codex's turn has no card.
