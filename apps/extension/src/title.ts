import type { WebAgentKind } from "@agentwidget/protocol";

const SITE_NAMES: Record<WebAgentKind, string> = {
  "chatgpt-web": "ChatGPT",
  "claude-web": "Claude",
  "gemini-web": "(?:Google )?Gemini",
};
const MAX = 200;

/**
 * Makes a tab title safe to list: control, invisible and direction-changing characters go, length
 * is capped, and the site's own name is dropped. Still untrusted text: only use textContent.
 */
export function cleanTitle(agent: WebAgentKind, raw: string | undefined): string {
  const name = SITE_NAMES[agent];
  const text = (raw ?? "")
    // Keep U+200C and U+200D: Persian, Indic scripts and joined emoji need them.
    .replace(/(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(new RegExp(`\\s*[-–|]\\s*${name}$`), "")
    .replace(new RegExp(`^${name}\\s*[-–|]\\s*`), "")
    .trim();
  if (text === "" || new RegExp(`^${name}$`).test(text)) return "New chat";
  const chars = Array.from(text);
  return chars.length > MAX ? `${chars.slice(0, MAX - 1).join("")}…` : text;
}
