// chatgpt.com. Sources, all read on 2026-12-24 (we could not open the site itself):
//  [oracle]  github.com/steipete/oracle, src/browser/constants.ts @ c320082
//  [miuuyy]  github.com/miuuyy/codex-chatgpt-web, src/chatgpt-ui/composer.ts @ e32d398
//  [voyager] github.com/voyager-crew/voyager, core/chatgpt + catalog/sites/chatgpt @ a45bcfc
//  [yab]     github.com/yetanotherbrowser/yab, Sources/Fast/ChatBusy.swift @ f71f452
//  [steroid] github.com/totec448-spec/chat-on-steroids, docs/chatgpt-turn-signals.md @ 1b8da0d
//  [tincan]  github.com/mvanhorn/agent-tincan, extension/send.js @ e71638d
// Several layouts are live at once, so old and new markers are both kept.
import { findShown, firstSignal, resting, stopButtonByLabel } from "./shared.ts";
import type { Detector } from "./types.ts";

/** Path of the square Stop glyph, captured live 2026-10-09 [miuuyy]. Needs no label or test id. */
export const STOP_GLYPH =
  "M4.5 5.75C4.5 5.05964 5.05964 4.5 5.75 4.5H14.25C14.9404 4.5 15.5 5.05964 15.5 5.75V14.25C15.5 14.9404 14.9404 15.5 14.25 15.5H5.75C5.05964 15.5 4.5 14.9404 4.5 14.25V5.75Z";

/** Best first. None depends on the page's language. */
const WORKING = [
  // Five independent sources; [steroid] saw it present for the whole reply, and absent after.
  ["stop-testid", '[data-testid="stop-button"], [data-testid="composer-stop-button"]'],
  // Seen live 2026-10-15 [yab].
  ["stop-attribute", "button[data-stop-generating]"],
  ["stop-glyph", `form button:has(svg path[d="${STOP_GLYPH}"])`],
  // On the reply itself [voyager].
  ["streaming-attribute", '[data-message-streaming="true"], [data-is-streaming="true"], .result-streaming'],
] as const;

/** Message box, newest layout first [voyager] [miuuyy] [tincan]. */
const COMPOSER = [
  "form[data-chatgpt-composer]",
  '[data-composer-markdown][contenteditable="true"]',
  "#prompt-textarea",
  'form[data-type="unified-composer"]',
  "form[data-mobile-composer] textarea",
  'main form [contenteditable="true"][role="textbox"]',
].join(", ");

export const chatgpt: Detector = {
  replyArea:
    '[data-turn="assistant"], [data-message-author-role="assistant"], [data-conversation-role="assistant"], [data-chatgpt-search-unit-key$=":assistant"], [data-markdown-text-style="assistant-message"]',
  detect(doc, activity) {
    const composer = findShown(doc, COMPOSER);
    const signal = firstSignal(doc, WORKING);
    if (signal) return { state: "working", signal };
    // Label last, and only in the message box: a page-wide "stop" also matches read-aloud [oracle].
    if (stopButtonByLabel(composer?.closest("form") ?? null)) return { state: "working", signal: "stop-label" };
    return resting(composer, activity);
  },
};
