# Design

How AgentWidget looks, speaks and behaves. How the code fits together is in [ARCHITECTURE.md](ARCHITECTURE.md).

![Light](images/overlay-light.png)

## Feel

Warm paper and dark ink, like a sticker book. The pets are playful. The bubble is plain and calm, because that is where decisions happen. **Never make a risky choice look cute.**

## Pets

| Agent | Pet |
|---|---|
| Claude Code | Fig, an axolotl |
| Codex | Tuck, a snail |
| Gemini CLI | Juno, a rabbit |
| Copilot CLI | Dew, a frog |
| Cursor | Button, a mushroom |
| ChatGPT (browser) | Pip, a hedgehog |
| Claude (browser) | Dusk, a bat |
| Gemini (browser) | Perry, a pear |

- All are our own drawings: simple shapes, ink outline, white sticker edge. A new pet follows the same style.
- No company logos, and no character that looks like a company's own. The agent's name is only a text label.
- The label always shows, so nobody has to remember which pet is which.

## States

Highest first: **Needs you**, error, done, working, idle, unknown. The most urgent one wins when an agent has several sessions.

- Every state has a pose, a word and a mark. Colour is never the only sign.
- Only "Needs you" gets the yellow. Do not use it for anything else.
- Working pets move a little, in small steps, so they use little power. With "reduce motion" on they stay still.

## The bubble

- One request at a time, oldest first.
- Shows the agent, the folder, and the full command or change. Long text scrolls and says so. Never shorten a path.
- Buttons match what the agent accepts. No button that might not work.
- Clicks do nothing for the first 0.4 seconds, so a bubble that pops up under your mouse cannot be approved by accident.
- Risky commands need a press and hold of 0.8 seconds.
- After a click, say what we know: "Allow sent", not "Done".

## Words

- Short, plain sentences. Say what happened and what to do next.
- Same word on the button and in the result: "Allow once", then "Allow sent".
- **Agent** is the tool. **Session** is one conversation. **Request** is a question from the agent. **Pet** is the character.
- No jokes in errors or approvals.

## Colour and type

Colours are variables at the top of `apps/desktop/src/styles/base.css`, with a light and a dark set. Use them, do not add loose colours. Text uses the system font; commands use the system's code font.

## Everyone can use it

- Everything works by keyboard, with a clear focus ring.
- New requests are announced to screen readers.
- High-contrast mode works. The browser tests check for common accessibility mistakes.
