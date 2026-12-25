# Product

The short version. The full plan is in [PRD.md](PRD.md).

## What it is for

You run several AI agents at once. One of them stops and waits for a "yes", and you do not notice. AgentWidget gives each agent a pet on your screen. It shows who is working, who is done and who needs you, and you can answer right there.

## Who it is for

- **First:** developers who run Claude Code or Codex, often several at a time.
- **Also:** people who start a long answer in ChatGPT, Claude or Gemini in the browser and switch to another tab.

## What it must do

1. Show the true state. If we do not know, say so. Never guess "done".
2. Get you to a waiting agent fast, with one click for simple answers.
3. Show exactly what you are approving.
4. Stay out of the way: never take the keyboard, never block clicks beside a pet.
5. Be fun. The pets are the reason to keep it open.

## What it must not do

- **Never approve anything by itself.** Every "yes" is your click. "Always allow" is not in this version. The plan keeps it as a later idea, and it would have to show the exact rule being saved.
- **Never replace the agent's own prompt.** If we fail, the agent asks as usual.
- Never send anything over the internet, count usage or ask for an account.
- Never click or type in a chat website for you.
- Not a chat app, not a cost tracker, not a way to start agents.
- Never use a company's official character without its permission.

## Price

Completely free, for everyone, for good. Every feature is included: no paid version, ads, accounts or data collection. The code is open under the [MIT licence](../LICENSE), so anyone may use, change and share it.

Keep running costs at zero too: no servers. Before adding anything that costs money each month, find a way that does not.

## How we know it works

- People notice a waiting agent within seconds, not minutes.
- They keep the pets on after the first week.
- Nobody ever approves something they did not mean to.

We ask people. The app itself measures nothing.
