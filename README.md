# ccr-route-bar

A Claude Code mod that surfaces [ccr-route](https://github.com/rodrigoniebla-cyber/ccr-route) — the local Claude Code Router and its shared chats — right inside the app, so you never have to flip to a browser tab to see what's going on.

## What it does

- **A compact cell beside the prompt** (right gutter on the desktop app). Shows a connection dot, how many models the router has, how many chats are open, and how many are replying right now. Degrades gracefully as the gutter gets narrow.
- **A full chat pane in the app** (open with `/ccr-chat`, closed with the normal pane keys). Shows the router status, the client-key form when no key is saved, the list of chats with live reply indicators, the selected chat's messages, and a composer with a model picker. Send, stop, and forget-key all work from the pane; the browser link is still there when you want the full page.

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
