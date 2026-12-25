# AgentWidget: product requirements

Status: draft 1 · 2026-12-24 · Owner: Mallank Gogri

## Summary

AgentWidget puts a small animated pet on your desktop for each AI agent you are running. The pet shows whether the agent is working, waiting or finished. When an agent needs a yes, a no or an answer, you click it on the pet and never open the agent's app.

It ships as one desktop app for Mac and Windows, plus a browser extension that adds web chats such as ChatGPT and Claude.

**Three things to know before building:**

1. **The core idea works today.** Claude Code and Codex both let an outside program answer their permission prompts. Most other agents only let us show status.
2. **Close competitors exist.** Clawd on Desk already has a desktop pet, approvals and 25+ agents on Mac, Windows and Linux. We need a clear difference (see [Competition](#competition)).
3. **We cannot simply use Claude's or OpenAI's pets.** Both companies restrict use of their brand assets. V1 ships our own characters, one per agent (see [Pets](#pets)).

## Problem

People now run several agents at once, in terminals, desktop apps and browser tabs. An agent that stops to ask a question sits idle until someone notices. So people keep switching windows to check, or come back to find an agent has been stuck since minute two.

Each vendor's alerts cover only its own product. Nobody shows one view of everything.

*Evidence so far: several active open-source tools target this problem. We have no user interviews yet. Doing five is part of phase 0.*

## Who it is for

| User | Situation | Needs most |
|---|---|---|
| **Primary: developer with several agents** | 2 to 6 Claude Code and Codex sessions across projects | Know which one is blocked, unblock it fast |
| **Secondary: heavy AI chat user** | Long ChatGPT, Claude or Gemini tasks in browser tabs | Know when it is done, jump to the right tab |

## Goals

1. Unblock an agent in **under 10 seconds** (median) from the time it asks, when the user is at the computer.
2. Answer **70% or more** of supported prompts from the widget without opening the agent's app.
3. Go from install to first live pet in **under 2 minutes**.
4. Be pleasant enough to keep: **40% of new users** still run it after 4 weeks.

These targets are first guesses. Reset them after the beta.

## Not in v1

- **Starting or managing agents.** We watch and answer. The agent's own app does the rest.
- **Auto-approve.** One wrong automatic "yes" can delete work. Trust comes first.
- **Phone app, cloud sync or accounts.** Everything stays on the device.
- **Cloud or remote (SSH) agents.** The promise is "agents on this device".
- **Linux and Safari.** Later, if users ask.
- **Cost and quota tracking.** Other tools already do this well.

## How it works for the user

### Pet states

| State | Meaning | Pet | Alert |
|---|---|---|---|
| Working | Agent is running | Typing or building | None |
| **Needs you** | Waiting for approval or an answer | Waves, bubble opens | Bubble, optional sound |
| Done | Turn finished | Short celebration | Quiet badge |
| Error | Turn failed | Dizzy | Badge |
| Idle | Session open, nothing running | Sits, then sleeps | None |
| Unknown | We lost contact | Faded, "?" | None |

Each state also has a text label and icon, so meaning never depends on colour or animation alone.

### One pet per agent type

Three Claude Code sessions show as **one Claude Code pet with a "3" badge**, not three pets. This keeps the screen calm. Clicking the pet lists its sessions, with blocked ones first. The pet shows its most urgent session: Needs you > Error > Done > Working > Idle.

### Approval bubble

```
  ┌──────────────────────────────────────────┐
  │ Claude Code · wayfare · 0:12 waiting     │
  │ Wants to run a command:                  │
  │   npm install zod                        │
  │ in ~/code/wayfare                        │
  │                                          │
  │ [ Allow once ]  [ Deny ]  [ Open app ]   │
  └──────────────────────────────────────────┘
        \
         (pet waving)
```

- The bubble shows the **exact** command, file change or question. If it is too long, it scrolls. It is never silently cut.
- Deny can carry a short note, such as "use pnpm". The agent reads it as the reason.
- Questions with choices show the choices as buttons, where the agent supports it.
- Several requests queue up, oldest first, with a count.

### Progress

The hook docs we read offer no "percent done", so we will not fake one. We show the current step ("editing auth.ts"), time running, and time since the last activity.

## What each agent allows

A **hook** is a small program the agent runs when something happens, such as "about to ask permission". It is how we learn status and send answers back.

| Agent | Status | Approve from widget | Answer questions | Plan |
|---|---|---|---|---|
| **Claude Code** (terminal, IDE, desktop app) | Yes | **Yes** [1] | **Yes** [1] | v1 |
| **Codex** (CLI, desktop app) | Yes | **Yes**, "once" only [2] | No, open app [3] | v1 |
| **Gemini CLI** | Yes | No, alert only [4] | No | v1.1 |
| **GitHub Copilot CLI** | Yes | Likely [5] | To check | v1.1 |
| **Cursor** | Yes | Unreliable today [6] | No | v1.1, status only |
| **ChatGPT, Claude, Gemini in the browser** | By reading the page | No official way found | No official way found | v1 extension, status and jump |
| **Ordinary chats in vendor desktop apps** | No known way | No | No | Not planned |

Limits to design around:

- **Claude Code** does not send its approval hook for a sandboxed command's network request. We can alert, but the user answers in the app. [1]
- **Codex** makes the user review and trust our hook before it runs. Setup must walk them through it. [2]
- **Codex desktop** keeps some extra-access requests inside its own window. [3]
- **Web pages change without notice.** Browser status will break sometimes, and must then show "Unknown", never a wrong state.

When we can only alert, the button says **Open app**. We never show an Allow button that does nothing.

## Pets

The original idea was to use Claude's own pet and ChatGPT's own pet. The risk:

- **Anthropic** allows its trademarks "only as specifically permitted by us and only in materials we approve beforehand". The policy covers "brand elements" and bans alterations. It does not name mascots, but Clawd plausibly falls under it. [7]
- **OpenAI** also requires permission for its logo and bars anything that implies endorsement. [8]
- An open-source project called Clawdbot reportedly had to rename after an Anthropic trademark complaint. [9]

**Decision for v1:** ship an original cast, one distinct character per agent, with a plain text label such as "Claude Code". Do not copy Clawd or OpenAI's pets, or draw near-copies.

**In parallel:** ask both companies for written permission. If they agree, official pets become a free add-on pack.

**Custom pets (P1):** users can load their own pet pack from their computer. We do not host or bundle packs that use other companies' characters.

## Requirements

### P0: v1 does not ship without these

**R1. Detect sessions**
- [ ] A new Claude Code or Codex session appears within 2 seconds of its first event.
- [ ] State changes show within 1 second.
- [ ] A session that ends or crashes leaves the list within 60 seconds.
- [ ] Two sessions in the same folder show as two sessions.

**R2. Answer from the widget**
- [ ] Given a supported request, when the user clicks Allow once or Deny, then the agent continues with that answer and no app is opened.
- [ ] An answer only ever reaches the exact request shown.
- [ ] If the request was already answered elsewhere, the bubble closes and a late click does nothing.
- [ ] Claude Code multiple-choice questions can be answered from the bubble.
- [ ] **If AgentWidget is closed, crashed or times out, the agent shows its normal prompt.** It is never auto-allowed, and never stuck.

**R3. Desktop pets (Mac and Windows)**
- [ ] Pets float above other windows, can be dragged, and remember their position.
- [ ] A bubble appearing never steals keyboard focus, so typing cannot approve something by accident.
- [ ] Empty parts of the pet window let clicks through.
- [ ] Pets work across several monitors.
- [ ] "Hide pets" leaves a menu bar or system tray icon with the same list and bubbles.

**R4. Calm alerts**
- [ ] Only "Needs you" opens a bubble. Everything else is a badge.
- [ ] Sound is off by default. Each agent can be muted.
- [ ] Do Not Disturb and full-screen sharing hold bubbles back. The normal prompt stays available in the agent.

**R5. Safe setup**
- [ ] Setup finds installed agents and lets the user pick which to connect.
- [ ] It shows the exact settings change first, makes a backup, and keeps the user's existing hooks.
- [ ] Disconnect or uninstall removes only our entries.
- [ ] A "send test request" button proves the whole loop works.

**R6. Browser extension (Chrome and Edge)**
- [ ] Shows working, done or unknown for ChatGPT, Claude and Gemini tabs.
- [ ] Clicking an item opens the right tab.
- [ ] Works alone. With the desktop app installed, web chats appear as desktop pets, and the popup lists local agents too.
- [ ] Asks for access only to the sites the user turns on.

**R7. Privacy and accessibility**
- [ ] No prompt, command, code or page text leaves the device.
- [ ] The app collects no usage stats at all in v1.
- [ ] Every action works by keyboard and screen reader, and "reduce motion" is respected.

### P1: soon after

- Answer local agents' requests from the extension popup.
- Global shortcuts for "show next request", Allow and Deny.
- "Always allow" for Claude Code, showing the exact rule being saved. Codex does not support this yet. [2]
- Gemini CLI, Copilot CLI and Cursor.
- Custom pet packs. Firefox.
- Jump to the exact terminal tab, not just the app.

### P2: keep the door open

- Reply to web chats from the widget, only if an official route appears.
- A public way for any agent to report its status.
- Phone approvals, remote agents, Linux.

## Main user stories

1. As a developer with several agents, I want to see which one is blocked, so I do not check every window.
2. As a developer in a meeting document, I want to approve a safe command in one click, so I keep my focus.
3. As a careful user, I want to see the full command before I approve, so I never allow something harmful blindly.
4. As a chat user, I want to know when a long answer is ready, so I can work in other tabs.
5. As a new user, I want to see what setup changes and undo it, so I can trust the app.
6. As a user whose widget crashed, I want my agent to ask me the normal way, so no work is lost.

## Technical approach

```
Claude Code / Codex ── hook ──> small helper ──┐
                                               ├─> AgentWidget core ─> pets, tray, bubbles
Browser extension ── native messaging ─────────┘
```

| Choice | Recommendation | Why |
|---|---|---|
| App framework | **Tauri** (Rust core, web UI) | One codebase for Mac and Windows, lighter than Electron. Confirm in phase 0 |
| Agent connection | **Command hook that runs our helper** | Clawd on Desk documents trouble with fixed local ports. A helper avoids ports and works for both agents |
| Local channel | Unix socket on Mac, named pipe on Windows, current user only | Web pages cannot reach it |
| Extension link | Browser native messaging | The browser limits it to our extension |
| Storage | Local settings only. Request text stays in memory | Less to leak |

One adapter per agent turns its events into a shared format: session, state, step, request, and *what this agent allows*. The UI reads that last field to decide which buttons to show.

### Security rules

An Allow click can run code on the user's machine, so this is the most sensitive part.

- **Protect:** the approval path, the user's agent settings, and the text of commands and code.
- **Agent text is untrusted.** Show it as plain text. Reveal hidden or direction-changing characters.
- **Risky commands** (delete, force push, download-and-run) need press-and-hold. This is a hint for the user, not a security guarantee.
- **Web pages can never approve anything.** Only our own app window, and later the extension popup, can.
- **Out of scope:** malware already running as the same user. It could edit the agent's settings directly.

## Competition

| Product | What it does | Gap we can use |
|---|---|---|
| **Clawd on Desk** [10] | Desktop pet, approvals, 25+ agents, Mac, Windows and Linux. Free, open source | We found no browser chat support in its docs. Built around one themed pet, as far as we can tell |
| **AgentBar** [11] | Approvals, stop and undo in the Mac menu bar, with a Windows version. Free, open source | Power-user tool. No browser chats listed |
| **OpenAI pets** [12] | Floating pet in the ChatGPT desktop app, Mac and Windows | Made for OpenAI's own chats |
| **Anthropic desktop buddy** [13] | Sample hardware pet that approves Claude requests over Bluetooth | Developer mode only, needs a device |
| **Browser notifiers** | Sound or alert when a web chat finishes | No desktop agents |

**Our bet:** *desktop agents and browser chats in one place, with a different pet for each, simple enough to need no manual.* No product above clearly does all three.

**Main risk:** Clawd on Desk could add this, and it is well ahead on agent count. We should not compete there. If interviews show people do not care about browser chats or a cast of pets, the better move is to contribute to Clawd on Desk or stop. Its code is AGPL and its art is all rights reserved, so we should not copy either into this project.

## Measuring success

| Metric | Target | How |
|---|---|---|
| Setup finished | 80% of installs | Beta diary and interviews |
| First approval from widget, day 1 | 60% of setups | Beta diary and interviews |
| Supported prompts answered in widget | 70% | Beta diary and interviews |
| Median time to answer | Under 10 s | Beta diary and interviews |
| Still in use after 4 weeks | 40% | Beta diary and interviews |
| Answers sent to the wrong request | **0** | Tests and bug reports |
| Memory with 3 pets / idle CPU | Under 200 MB / under 1% | Tested every release |

V1 sends no data, so these numbers come from beta users directly.

## Plan

No deadline was given, so this is order, not dates. Each phase must pass its gate.

| Phase | Build | Gate to continue |
|---|---|---|
| **0. Prove it** | Rough Mac prototype, one Claude Code and one Codex approval, 5 user interviews | Both approvals work, closing the app is safe, 3 of 5 people want it |
| **1. Mac alpha** | R1 to R5 and R7 on Mac, 2 original pets | Used daily for a week with 0 wrong answers |
| **2. Windows** | Same on Windows | Same tests pass |
| **3. Extension** | R6 | Correct state in 95% of test runs per site |
| **4. Public v1** | Signed installers, auto-update, website | Goals checked with beta users |

If time is short, cut to **Mac + Claude Code + Codex + Chrome**. That still tests the bet.

## Open questions

**Must answer in phase 0**

1. ~~*Engineering:* While our hook waits, can the user still answer in the terminal?~~ **Answered by tests on the real tools:** yes in Claude Code. No in Codex, which hides its prompt while a hook runs, so the pet holds a Codex request for 60 seconds and then hands it back.
2. *Engineering:* Can Tauri pets float over full-screen Mac apps and pass clicks through on both systems?
3. *Product:* Do people want one place for browser and desktop agents, or only desktop?
4. *Legal:* Do site terms allow an extension to read chat status? Can we name agents in text labels?

**Can wait**

5. ~~*Product:* Free and open source, or paid? Which licence?~~ **Answered:** completely free and open source, MIT licence.
6. *Product:* Final name. It must not sound like Claude, Clawd, ChatGPT or Codex.
7. *Design:* Who draws the pets, and in what style?
8. *Engineering:* What can OpenAI's own pet approve today? We could not open its docs page.

## Sources

Checked 2026-12-24. "Read" means we read the page. "Search" means we saw only a search summary, so confirm it before relying on it.

1. [Claude Code hooks](https://code.claude.com/docs/en/hooks) (read)
2. [Codex hooks](https://developers.openai.com/codex/hooks) (read)
3. [Clawd on Desk known limitations](https://github.com/rullerzhou-afk/clawd-on-desk/blob/main/docs/guides/known-limitations.md) (read; a third party's findings about Codex)
4. [Gemini CLI hooks](https://github.com/google-gemini/gemini-cli/blob/main/docs/hooks/reference.md) (read)
5. [GitHub Copilot hooks](https://docs.github.com/en/copilot/reference/hooks-reference) (search)
6. [Cursor forum report](https://forum.cursor.com/t/beforeshellexecution-hook-permissions-allow-ask-ignored-allow-list-takes-precedence/144244) (search)
7. [Anthropic trademark guidelines](https://anthropic.com/legal/trademark-guidelines) (read)
8. [OpenAI brand guidelines](https://openai.com/brand/) (search)
9. [Clawdbot rename](https://secureyourtrademark.com/blog/anthropic-forces-clawdbot-to-rebrand-as-moltbot/) (search; law firm blog)
10. [Clawd on Desk](https://github.com/rullerzhou-afk/clawd-on-desk) (read)
11. [AgentBar](https://github.com/michalstrnadel/AgentBar) (read)
12. [ChatGPT pets](https://learn.chatgpt.com/docs/pets) (search)
13. [Claude desktop buddy](https://github.com/anthropics/claude-desktop-buddy) (read)
