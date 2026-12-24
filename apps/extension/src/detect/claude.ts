// claude.ai. Sources, all read on 2026-12-24 (we could not open the site itself):
//  [398]     github.com/zrcoderre-ux/Claude/pull/398: "data-is-streaming" is "true" while Claude
//            writes or runs tools, then "false"; Send and Stop are chat-input-send / chat-input-stop
//  [yab]     github.com/yetanotherbrowser/yab, Sources/Fast/ChatBusy.swift @ f71f452
//  [voyager] github.com/voyager-crew/voyager, catalog/sites/claude/site.json @ a45bcfc
//  [tincan]  github.com/mvanhorn/agent-tincan, extension/send.js @ e71638d
import { findShown, firstSignal, resting, stopButtonByLabel } from "./shared.ts";
import type { Detector } from "./types.ts";

/** Best first. None depends on the page's language. */
const WORKING = [
  ["stop-testid", '[data-testid="chat-input-stop"]'], // [398]
  ["streaming-attribute", '[data-is-streaming="true"]'], // [398] [yab] [tincan]
] as const;

const COMPOSER = [
  '[data-testid="chat-input"]', // [voyager]
  "[data-composer-card-holder]", // [voyager]
  'fieldset div[contenteditable="true"]', // [tincan]
  'div.ProseMirror[contenteditable="true"]', // [tincan]
].join(", ");

const COMPOSER_ROOT = "[data-composer-card-holder], fieldset, form";

export const claude: Detector = {
  replyArea: '[data-is-streaming], .font-claude-response, .font-claude-message, [data-testid="assistant-message"]',
  detect(doc, activity) {
    const composer = findShown(doc, COMPOSER);
    const signal = firstSignal(doc, WORKING);
    if (signal) return { state: "working", signal };
    // "Stop response" in English [yab] [tincan].
    if (stopButtonByLabel(composer?.closest(COMPOSER_ROOT) ?? null)) return { state: "working", signal: "stop-label" };
    return resting(composer, activity);
  },
};
