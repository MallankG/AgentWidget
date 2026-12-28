# Security

What we protect, what we do not, and why. Read this before adding a check, or removing one.

## What matters most

1. **No "yes" without your click.** The worst thing this app could do is approve something for you.
2. **What you see is what runs.** The full command, its real folder and every extra option.
3. **Your text stays on your computer.** Commands, file changes and chats can hold secrets.
4. **Your agent settings survive.** We only add and remove our own lines.

## Who we protect against

| Who | What they might try | What stops them |
|---|---|---|
| Text written by an agent, or by a file it read | Hide or disguise a command, crash the app | Shown as plain text, hidden characters marked, checks have a size limit, look-alike questions cannot be answered |
| A website | Reach the app or fake a status | Only the extension can talk to the app, and it can only report chats. It cannot answer requests |
| Another browser extension | Pretend to be ours | Chrome and Edge start the helper only for our extension's id |
| Another person on the same computer | Read or answer your requests | The channel is open to your user account only |
| Bad luck: crash, late click, two requests at once | Send an answer to the wrong place | Each answer works once, for one open request. Any failure means the agent asks you itself |

## What we do not protect against

Please do not add checks for these.

- **Programs already running as you.** They can change your agent settings or press keys without our help.
- **Someone at your unlocked computer.**
- **A dangerous command you read and allowed.** The risk labels are hints and miss things. Your agent's own rules and sandbox still apply.
- **The agents and their companies.** What Claude Code or Codex sends is up to them.

## Rules for changes

- When anything is unclear, print nothing and let the agent ask.
- No network calls. No request text in logs or files.
- Only the app's own window can answer.
- Do not hide a field you do not know. Show it as it is.
- The browser gets only general steps like "Running a command", never the command.
- A fix for a security problem comes with a test that failed before.

## What is stored

In `~/.agentwidget`: your settings, the hook helper, and what is needed to talk to the browser. Before changing an agent's settings file we keep a backup beside it. If that file holds secrets, so does the backup; it gets the same access rights.

The extension keeps its settings and the current chat status in the browser. It asks for access to each chat site separately, and only when you switch that site on.

## Known weak spots

- **Released files are not signed yet.** Get them only from this repository.
- Nobody has tried the app on a real Mac or Windows computer yet. The "only your account" check has not been tested with a second account.
- The desktop app's outer shell had no separate security review. The rest did.

## Report a problem

Use "Report a vulnerability" under the repository's Security tab if it is there. If not, open an issue that asks for a private contact, without details.
