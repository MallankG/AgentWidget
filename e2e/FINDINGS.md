# How the real CLIs treat our hooks

Measured with **Claude Code 2.1.358** and **Codex CLI 0.180.0** on Linux, in their real terminal UI, against a fake model server. Every statement marked ✔ is checked by `tests/claude-facts.test.ts` or `tests/codex-facts.test.ts`. Real payloads are in `fixtures/`.

This answers open question 1 of the PRD: **in Claude Code the user can still answer in the terminal while our hook waits. In Codex they cannot.**

| | Claude Code | Codex |
|---|---|---|
| a. `PermissionRequest` fires; allow runs the command, deny does not, and the model reads our note | ✔ yes | ✔ yes |
| b. Terminal prompt while our hook waits | ✔ visible and usable | ✔ hidden. Only the hook's status text shows, and only Esc works |
| b. User says Yes in the terminal first | ✔ hook keeps running, nothing is closed. `PostToolUse` follows. A late answer is ignored | not possible |
| b. User presses Esc | ✔ hook gets SIGTERM, `Interrupt` fires, no `Stop` | ✔ hook gets SIGKILL, `Interrupt` fires, no `Stop` |
| b. CLI is killed | ✔ hook stays alive, no `SessionEnd` | ✔ same, also when the terminal is only closed |
| c. Hook prints nothing | ✔ normal prompt works, 0.2 to 0.4 s after the hook ran | ✔ normal prompt works, 0.3 to 0.7 s after |
| d. Questions and plans | ✔ `PermissionRequest` is enough | does not apply |
| f. Hook trust | none needed | ✔ must be trusted first |
| g. Helper path with spaces, in double quotes | ✔ works | ✔ works |

## What this means for the app

- **Claude Code:** a closed socket does not tell us that the user answered in the terminal. Withdraw the request on `PostToolUse`, `PostToolUseFailure`, `Interrupt` or `Stop`. While an allowed command is still running there is no event yet, so the bubble stays until it ends. A click in that time does nothing.
- **Codex:** a long wait locks people out of their own terminal. Keep the hold time short, offer "Answer in app", and say so in the hook's `statusMessage`.
- **Neither CLI** puts `tool_use_id` in `PermissionRequest`. The `PreToolUse` just before it has one. Claude Code sends the same `tool_input` in both. Codex adds `description` and `sandbox_permissions` to the request, so compare `tool_input.command` only.

## Details

**d. Questions and plans (Claude Code).** Both work with `{"behavior": "allow", "updatedInput": ...}`. Send back the whole `tool_input` we got. For `AskUserQuestion` add `"answers": {"<question text>": "<option label>"}`. `ExitPlanMode` carries `plan` and `planFilePath`; a deny message reaches the model and plan mode stays on.

**e. Order of events** ✔

- Tool that needs no approval: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`
- Approved: ..., `PreToolUse`, `PermissionRequest`, `PostToolUse`, `Stop`
- Denied by us: ..., `PreToolUse`, `PermissionRequest`, `Stop`
- Command failed (Claude Code): `PostToolUseFailure` in place of `PostToolUse`
- Codex sends `SessionStart` with the first prompt, not when it opens.

**f. Codex trust** ✔ Until the hooks are trusted none of them run, and Codex behaves as if we were not there. At start-up it shows "Hooks need review"; the user picks "2. Trust all and continue", or `/hooks` later. Trust is remembered. `--dangerously-bypass-hook-trust` skips the review for one run. The tests use the dialog, like a user.

**Codex's background server.** By default Codex starts one shared `codex app-server` per `CODEX_HOME`, and hooks are its children. This has three effects:

- `SessionEnd` never fires, not even on `/quit`. With `--no-daemon` it does. ✔
- The server outlives the terminal, so the nearest `codex` process above a hook is not a sign that the session is alive.
- All terminals share the server, which is a child of whichever terminal started first. A hook from the second terminal has the *first* terminal's Codex as its ancestor.

Core therefore matches Codex sessions to terminals by working folder. Known gap: with two Codex terminals open in the *same* folder, closing one leaves its pet until the other closes too.

**Claude Code's default mode.** With `claude-sonnet-5` it starts in auto mode, where a harmless command raises no `PermissionRequest`. The pet then shows progress but has nothing to ask. The tests use `--permission-mode default`.

**Process chain.** Claude Code: `claude` > `sh -c` > helper. Codex: `codex` > `codex app-server` > helper, with no shell between.

## How the tests stay safe

- Temporary home, `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and project for each test. The environment is built from an allowlist.
- Dummy keys. The mock servers refuse any other key and the test then fails.
- Proxies point at a closed port. A system call trace of one session per CLI showed connections to the mock and to that closed port only.
- Claude Code also looks for a login under a fixed path, `/home/claude`, whatever `HOME` says. Where that folder exists (cloud containers), the CLI runs in a private mount namespace that covers it. If that fails, the tests refuse to run.

## Running

```
npm ci
npm test -w @agentwidget/e2e
```

Needs Node 22 or newer, Rust and git. The setup step builds the helper and `driver/`, which is the real core without windows. No account or network access to the model providers is needed.

- `AW_E2E_TARGET`: folder for the Rust build.
- `AW_E2E_KEEP=1`: keep the temporary folders.
- `AW_UPDATE_FIXTURES=1`: rewrite `fixtures/` after a CLI upgrade. Read the diff.

The CLI versions are pinned. Upgrade them in a change of their own: a failing fact test means the CLI changed, not necessarily our code. Only Linux has been run so far.
