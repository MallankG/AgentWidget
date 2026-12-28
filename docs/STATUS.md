# Build status

Updated 2026-12-25.

- [x] Architecture and shared contract
- [x] Core, helper, installer (`crates/*`)
- [x] Desktop UI and pets (`apps/desktop/src`, `packages/pets`)
- [x] Browser extension (`apps/extension`)
- [x] Tauri shell (`apps/desktop/src-tauri`)
- [x] Tests against real Claude Code and Codex CLIs (`e2e`)
- [x] Security review of core, extension and UI, with fixes
- [x] README
- [x] CI on Linux, macOS and Windows, with installers
- [ ] First use by a person on a real Mac and a real Windows computer

## Tested on Linux

Core and helper, UI, extension in Chromium, extension with the real helper, the real CLIs against a fake model, and the real desktop app driven by mouse and keyboard. The README lists the commands.

## Needs a person

- **Mac and Windows:** CI runs the core and helper tests there and builds the installers. Nobody has opened the app itself yet. Check first: a click on a pet does not steal the keyboard, pets float over full-screen apps, dragging between screens, login item, tray, installer and uninstaller, Codex on Windows with an odd install path.
- **Browser extension** on the real chatgpt.com, claude.ai and gemini.google.com, and in Edge. The permission prompts need real clicks.
- **Signing** (optional): without it both systems warn before opening the app. Windows: SignPath Foundation signs open source projects for free, if they accept us. Mac: needs the paid Apple Developer Program. The free way is that users click "Open Anyway" once in Privacy & Security.
- **Licence notices:** ship a file with the licences of the libraries inside the app. Generate it at release time.
- **Store ids:** the Chrome and Edge stores may give the extension other ids. Add them where the app registers its browser helper (`EXTENSION_ID`).

## Known limits

- Claude Code gives no sign when a command was approved in its terminal, so the bubble stays until that command ends.
- Two Codex terminals in the same folder: closing one leaves its pet until both are closed. Idle Codex sessions disappear after 30 minutes.
- Gemini CLI and Copilot CLI: status only, not tested with the real tools. Cursor: not connected yet.
- Linux is for development only. "Open app" does nothing there, and on Wayland the pets' window blocks clicks around it.
