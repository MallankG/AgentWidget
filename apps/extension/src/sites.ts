import type { WebAgentKind } from "@agentwidget/protocol";

export interface Site {
  agent: WebAgentKind;
  /** Short name for the UI. */
  name: string;
  host: string;
  /** Match pattern, also the optional host permission we ask for. */
  pattern: string;
  /** Shown next to the switch, so the user knows what the access is for. */
  reason: string;
}

export const SITES: readonly Site[] = [
  {
    agent: "chatgpt-web", name: "ChatGPT", host: "chatgpt.com", pattern: "https://chatgpt.com/*",
    reason: "Needs access to chatgpt.com to see when a reply is running and the tab's title.",
  },
  {
    agent: "claude-web", name: "Claude", host: "claude.ai", pattern: "https://claude.ai/*",
    reason: "Needs access to claude.ai to see when a reply is running and the tab's title.",
  },
  {
    agent: "gemini-web", name: "Gemini", host: "gemini.google.com", pattern: "https://gemini.google.com/*",
    reason: "Needs access to gemini.google.com to see when a reply is running and the tab's title.",
  },
];

export const siteFor = (agent: WebAgentKind): Site => SITES.find((s) => s.agent === agent)!;

/** The site a page belongs to. Exact https host only: no subdomains, no look-alikes. */
export function siteForUrl(url: string | undefined): Site | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.port !== "") return null;
    return SITES.find((s) => s.host === u.hostname) ?? null;
  } catch {
    return null;
  }
}
