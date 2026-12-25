import type { WebAgentKind } from "@agentwidget/protocol";

const PATTERNS: Record<WebAgentKind, RegExp> = {
  "chatgpt-web": /\/c\/([^/]+)/,
  "claude-web": /\/(?:chat|code|cowork)\/([^/]+)/,
  "gemini-web": /\/(?:app|gem\/[^/]+)\/([^/]+)/,
};

/** The chat a path shows, or null for a new chat that has no id yet. */
export function chatKey(agent: WebAgentKind, pathname: string): string | null {
  return PATTERNS[agent].exec(pathname)?.[1] ?? null;
}

/**
 * True when the user moved to a different chat in the same page. A new chat getting its id
 * after the first message is the same chat. ChatGPT first uses a temporary "WEB:" id.
 */
export function isChatSwitch(from: string | null, to: string | null): boolean {
  if (from === to || from === null) return false;
  if (from.startsWith("WEB") && to !== null) return false;
  return true;
}
