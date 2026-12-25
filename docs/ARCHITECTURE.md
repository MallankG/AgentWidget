# Architecture

How AgentWidget is built. The why is in [PRD.md](PRD.md).

```
agent (Claude Code, Codex, ...)
  └─ runs hook: agentwidget-hook hook --agent claude-code      (crates/helper)
        └─ local socket, one JSON object per line               (crates/protocol)
              └─ core: adapters, sessions, requests, installer  (crates/core)
                    └─ Tauri shell: windows, tray, commands     (apps/desktop/src-tauri)
                          └─ web UI: pets, bubbles, settings    (apps/desktop/src)
browser extension (apps/extension)
  └─ native messaging: agentwidget-hook native-host ─> same socket, role "web"
```

## Ownership

| Path | What |
|---|---|
| `crates/protocol` | Shared types and socket messages. Source of truth for names |
| `crates/core` | All logic, no UI, no Tauri. Fully testable headless |
| `crates/helper` | `agentwidget-hook` binary. Thin: it forwards and prints |
| `crates/platform` | Small OS module shared by core and helper: paths, process tree, same-user checks |
| `apps/desktop/src-tauri` | Thin shell over `core` |
| `packages/protocol` | TypeScript copy of the UI-facing types |
| `packages/pets` | Original SVG pets, framework-free. Used by desktop and extension |
| `apps/desktop` | React UI. Talks to a `Bridge` (Tauri or mock) |
| `apps/extension` | Chrome and Edge extension, Manifest V3 |
| `fixtures/protocol` | JSON samples that both the Rust and TypeScript tests must parse |
| `e2e` | Tests against the real Claude Code and Codex CLIs with a fake model server |

## Rules that must always hold

1. **Fail to the normal prompt.** If the widget is closed, slow, crashes or gets odd input, the helper prints nothing and exits 0. It never prints "allow" unless the user clicked it.
2. **An answer reaches only the request it was shown for.** Request ids are random, single use, and tied to one open socket connection.
3. **If the agent goes away, so does the request.** Socket closed, session ended, or the tool ran anyway: withdraw it. Late answers return an error.
4. **Only the app window can answer.** Socket clients can never send an answer. The web role can only report web sessions.
5. **Agent text is untrusted.** The UI renders it as plain text. Core marks hidden and direction-changing characters.
6. **Nothing leaves the device.** No network calls. Request text is never written to disk or logs.
7. **The capability field decides the buttons.** The UI never shows a button the agent cannot honour.

## Files and socket

- Home: `AGENTWIDGET_HOME`, else `~/.agentwidget` (folder mode 0700).
- Settings: `<home>/settings.json`, written atomically.
- Socket, Mac and Linux: `<home>/run/aw.sock` (mode 0600). If that path is over 100 bytes, use `/tmp/aw-<uid>-<hash of home>/aw.sock`, folder 0700 and owner checked.
- Pipe, Windows: `\\.\pipe\agentwidget-<hash of home path and user name>`, current user only.
- A second app instance must not steal a live socket. A stale socket file is replaced.
- Lines are at most 4 MiB. Longer: close the connection.

## Hook flow

1. The agent runs the helper with event JSON on stdin.
2. The helper connects (300 ms limit) and sends `ClientMessage::Hook`.
3. Events that cannot need an answer: `wants_reply: false`, the helper exits at once.
4. `PermissionRequest` events: `wants_reply: true`. The helper waits for `ServerMessage::Reply` and prints `stdout` if there is one.
5. Core replies with no `stdout` when the user picks "Answer in app", in Do Not Disturb, when the agent is muted or paused, or after the hold time. Hold time is 540 s for Claude Code, whose own prompt stays usable meanwhile. It is 60 s for Codex, which hides its prompt while our hook runs; after that a notice points the user to Codex. Both are below the hook limits we set (600 s and 90 s).

Core also withdraws a request when a `PostToolUse` or similar event shows the same tool call already went ahead.

## State

Priority, highest first: `needs_you > error > done > working > idle > unknown`.

- `done` turns into `idle` after 60 s, or when the user opens the bubble.
- `working` with no event for 10 min turns into `unknown`.
- A session ends on `SessionEnd`, or within 60 s of its process exiting.
- Times are Unix milliseconds. Core takes a `Clock` so tests control time.

## Tauri commands (used by `Bridge`)

| Command | Arguments | Returns |
|---|---|---|
| `get_snapshot` | | `Snapshot` |
| `answer_request` | `requestId, answer` | nothing, or `UiError` |
| `mark_seen` | `sessionId` | nothing |
| `open_session` | `sessionId` | nothing (brings app or tab forward) |
| `get_settings` / `update_settings` | `patch` (partial `Settings`) | `Settings` |
| `detect_agents` | | `AgentSetup[]` |
| `preview_connect` / `preview_disconnect` | `agent` | `SetupPreview` |
| `connect_agent` / `disconnect_agent` | `agent, previewHash` | `AgentSetup` |
| `send_test_request` | | nothing (a fake request goes through the real socket and helper) |
| `set_hit_regions` | `regions: Rect[]` | nothing (everything else is click-through) |
| `begin_text_input` / `end_text_input` | | nothing (lets the pet window take focus for a note) |
| `open_panel` | `page: "sessions" / "settings" / "setup"` | nothing |

Event `snapshot` carries a full `Snapshot` on every change. Event `settings` carries `Settings`.
