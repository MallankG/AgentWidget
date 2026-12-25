import { join } from "node:path";
import { isolated, REPO, writeJson, type Sandbox } from "./sandbox.ts";
import { Tui } from "./tui.ts";

export const CLAUDE_BIN = join(REPO, "node_modules/.bin", process.platform === "win32" ? "claude.cmd" : "claude");
export const CLAUDE_KEY = "sk-ant-e2e-dummy-key-not-real-000000000000000000";

export const CLAUDE_EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PermissionRequest", "PostToolUse", "PostToolUseFailure", "PermissionDenied", "Notification", "Stop", "StopFailure", "Interrupt", "SubagentStart", "SubagentStop", "SessionEnd"];

/** First-run answers, so the CLI opens straight at its prompt. */
export function prepareClaude(sb: Sandbox, projects: string[]) {
  writeJson(join(sb.claudeDir, ".claude.json"), {
    hasCompletedOnboarding: true,
    theme: "dark",
    customApiKeyResponses: { approved: [CLAUDE_KEY.slice(-20)], rejected: [] },
    projects: Object.fromEntries(projects.map((p) => [p, { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true, allowedTools: [] }])),
  });
}

export function claudeHooks(command: string, events = CLAUDE_EVENTS) {
  return { hooks: Object.fromEntries(events.map((e) => [e, [{ matcher: "*", hooks: [{ type: "command", command, timeout: 600 }] }]])) };
}

export function startClaude(sb: Sandbox, opts: { cwd: string; url: string; args?: string[] }) {
  return new Tui(...isolated(CLAUDE_BIN, ["--model", "claude-sonnet-5", ...(opts.args ?? [])]), {
    cwd: opts.cwd,
    env: {
      ...sb.env,
      ANTHROPIC_BASE_URL: opts.url,
      ANTHROPIC_API_KEY: CLAUDE_KEY,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
    },
  });
}
