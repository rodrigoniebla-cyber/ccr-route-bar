# ccr-route-bar

A Claude Code mod that surfaces [ccr-route](https://github.com/rodrigoniebla-cyber/ccr-route) — the local Claude Code Router and its shared chats — right inside the app, so you never have to flip to a browser tab to see what's going on.

## What it does

- **A rich card above the prompt** (like Token Optimizer's band). Shows:
  - a status row — connection dot, `router up` / `router down`, models count, chat count, how many are replying right now, with inline `browser`, `[open pane]`, and `[hide]` controls;
  - a key-form row when the CCR client key is not saved yet;
  - the last four chats, each click-to-open with a live reply indicator;
  - an inline composer — model picker, one-line input, `Send`, `[new]`, `[stop]`, `[forget key]`. Sending opens the chat pane to read the reply.
- **A full chat pane** behind the card, opened with `/ccr-chat` or the `[open pane]` button. Shows the selected chat's messages in full, with back/stop controls and live updates while a reply streams.

## Requirements

- Claude Code 2.1.345 or newer.
- The [ccr-route](https://github.com/rodrigoniebla-cyber/ccr-route) plugin running on this machine, with its router on `127.0.0.1:3456` and its chat page on `127.0.0.1:3457`. The UI token from `~/.ccr-route/ui-token` is read locally to call the chat page's API.

## Install

At the prompt of a Claude Code terminal session:

```bash
/plugin install ccr-route-bar --marketplace rodrigoniebla-cyber/ccr-route-bar
```

Answer `y` to add the marketplace, pick the user scope, and the mod loads at once.

In the desktop app, where `/plugin` is not available: click `+` next to the prompt box, then Plugins, Add marketplace with `rodrigoniebla-cyber/ccr-route-bar`, then Add plugin.

## How it works

- Polls `GET http://127.0.0.1:3456/health` for the router.
- Reads `~/.ccr-route/ui-token` and calls `GET /api/health`, `/api/models`, `/api/chats` on the chat page with that token.
- When a chat is selected, polls `GET /api/chat?id=…`; `POST /api/send`, `/api/stop`, `/api/key` drive the composer, the Stop button, and the key form.
- Nothing leaves your machine: every host it talks to is `127.0.0.1`.

## License

MIT — see [LICENSE](LICENSE).
