# AgentWidget

A small pet for every AI agent running on your computer. It shows what each agent is doing, and when one needs you, you answer in the pet's bubble instead of hunting for the right window.

![A pet asks to run a command](docs/images/app-linux.png)

**Completely free and open source.** No paid version, no ads, no account.

- **Desktop app** for Mac and Windows: floating pets, tray icon, sessions, settings and setup.
- **Browser extension** for Chrome and Edge: pets for ChatGPT, Claude and Gemini tabs.

The pets are our own drawings, not the companies' official characters. The desktop app sends nothing over the internet.

![All eight pets](docs/images/pets.png)

## What works with what

| Agent | See status | Answer from the pet |
|---|---|---|
| Claude Code | Yes | Yes: commands, file edits, questions, plans. The terminal prompt keeps working too |
| Codex CLI | Yes | Yes, for 60 seconds. Codex hides its own prompt meanwhile, then takes it back |
| Gemini CLI, Copilot CLI | Yes, not tested with the real tools | No |
| ChatGPT, Claude, Gemini in the browser | Yes, tested on copies of the pages only | No. Clicking the pet opens the tab |
| Cursor | Not yet | No |

## How it works

1. During setup you see the exact change to your agent's settings, and nothing is written until you agree. It adds a *hook*: a small program the agent runs when something happens.
2. The hook passes the event to the desktop app over a private channel on your computer.
3. If you click Allow or Deny, the hook hands that answer to the agent.
4. **If anything goes wrong, the agent simply asks you itself.** A closed app or a crash never counts as "yes".

Risky commands (deleting, `sudo`, downloads that run) need a press and hold. This check is a hint, not a guard: read the command.

## Status

The full app is tested on Linux. On Mac and Windows the core is tested and the installers are built, but **nobody has opened the app there yet**. See [docs/STATUS.md](docs/STATUS.md) for what is tested and what is left.

## Develop

You need Node 22 and Rust, plus the [Tauri system packages](https://v2.tauri.app/start/prerequisites/).

```bash
npm ci
```

```bash
npm run tauri:dev -w @agentwidget/desktop
```

Build an installer for the system you are on:

```bash
npm run tauri:build -w @agentwidget/desktop
```

Build the extension, then load `apps/extension/dist` in `chrome://extensions` with developer mode on:

```bash
npm run build -w @agentwidget/extension
```

## Test

| What | Command |
|---|---|
| Core and helper | `cargo test` |
| Pets, UI, extension logic | `npm test --workspaces --if-present` (also runs the real tool tests) |
| UI in a browser | `npm run test:e2e -w @agentwidget/desktop` |
| Extension in Chromium | `npm run test:e2e -w @agentwidget/extension` |
| Extension with the real helper and core | `npm run test:e2e:real -w @agentwidget/extension` |
| Real Claude Code and Codex, fake model | `npm test -w @agentwidget/e2e` |
| The real desktop app (Linux) | `npm run tauri:e2e -w @agentwidget/desktop` |

## Where things are

- `crates/core`: sessions, requests, settings, installing hooks
- `crates/helper`: the small hook program
- `crates/platform`: system details the app and the hook must agree on, such as where the private channel lives
- `crates/protocol`, `packages/protocol`: the shared message types, in Rust and TypeScript, kept in step by `fixtures/protocol`
- `apps/desktop`: the UI, and the app around it in `src-tauri`
- `apps/extension`: the browser extension
- `packages/pets`: the drawings
- `e2e`: tests that run the real Claude Code and Codex against a fake model
- `docs`: [what it is for](docs/PRODUCT.md), [look and feel](docs/DESIGN.md), [security](docs/SECURITY.md), [how it is built](docs/ARCHITECTURE.md), the [full plan](docs/PRD.md), and [how the real tools behave](e2e/FINDINGS.md)

## Why

Running several agents at once means watching several windows. The one that is stuck waiting for a "yes" is always the one you are not looking at. A pet that waves at you is hard to miss, and more fun than another dashboard.

## What I learned

- **Test with the real tools.** The docs did not say that Codex hides its own prompt while a hook waits. Only running it showed that, and it changed the design.
- **Decide what failure means first.** "Print nothing and let the agent ask" made every crash safe.
- **What you see must be what runs.** A review found that the bubble could show an old folder, hide extra options, or mix up two questions that looked the same.

## Licence

[MIT](LICENSE). Use it, change it and share it for free.
