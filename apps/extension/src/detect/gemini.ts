// gemini.google.com. Sources, all read on 2026-12-24 (we could not open the site itself):
//  [zs]      github.com/sebattfg/zeroscript-free, providers/gemini.js @ 32dd846 (live, 2026-06):
//            labels are translated but the Material icon name is not: "stop" for the whole reply
//  [voyager] github.com/voyager-crew/voyager, core/gemini/composer/controls.ts and
//            googleAiLocalBridge/gemini/replyState.ts @ a45bcfc
//  [tincan]  github.com/mvanhorn/agent-tincan, extension/send.js @ e71638d
//
// Two traps those authors met on the live site:
//  - The Stop icon can stay on after a reply has ended [zs]. So it only counts while the reply
//    area is changing. See STUCK_MS and LOST_MS.
//  - In a background tab, finished replies keep aria-busy="true" and never get the "complete"
//    footer until shown [voyager]. So aria-busy is not used at all.
import { findShown, resting, shown, stopButtonByLabel } from "./shared.ts";
import type { Detector } from "./types.ts";

/** The reply says it is complete and nothing moved for this long: the Stop icon is stuck. */
export const STUCK_MS = 10_000;
/** Nothing moved for this long with Stop still shown: long thinking or stuck. We cannot tell. */
export const LOST_MS = 90_000;

const COMPOSER = [
  '[data-test-id="prompt-input"]', // newer Lexical box [voyager]
  'rich-textarea [contenteditable="true"]', // Quill box [zs] [tincan]
  'input-area-v2 [contenteditable="true"]',
  'div.ql-editor[contenteditable="true"]',
].join(", ");

const COMPOSER_ROOT =
  "input-area-v2, input-container, .input-area-container, [data-chat-composer-dock], .text-input-field";

const REPLY = "model-response";
const COMPLETE = ".response-footer.complete";

const composerIn = (doc: Document): Element | null => findShown(doc, COMPOSER);

function stopSignal(doc: Document, composer: Element | null): string | null {
  const root = composer?.closest(COMPOSER_ROOT) ?? null;
  if (findShown(doc, ".send-button.stop")) return "stop-class"; // [voyager]
  if (!root) return null;
  for (const icon of root.querySelectorAll("button mat-icon")) {
    // The icon's own name, not page text: older versions keep it as the element's only text.
    const name = (icon.getAttribute("fonticon") ?? icon.getAttribute("data-mat-icon-name") ?? icon.textContent ?? "")
      .trim().toLowerCase();
    // Judge the button, not the icon: icons are aria-hidden by design.
    if ((name === "stop" || name === "stop_circle") && shown(icon.closest("button")!)) return "stop-icon"; // [zs] [voyager]
  }
  return stopButtonByLabel(root) ? "stop-label" : null;
}

export const gemini: Detector = {
  replyArea: "model-response, message-content, model-thoughts",
  stopShown: (doc) => stopSignal(doc, composerIn(doc)) !== null,
  detect(doc, activity) {
    const composer = composerIn(doc);
    const signal = stopSignal(doc, composer);
    if (!signal) return resting(composer, activity);
    const replies = doc.querySelectorAll(REPLY);
    const complete = !!replies[replies.length - 1]?.querySelector(COMPLETE);
    if (complete && activity.quietMs >= STUCK_MS) return { state: "idle", signal: "stuck-stop" };
    if (activity.quietMs >= LOST_MS) return { state: "unknown", signal: "silent-stop" };
    return { state: "working", signal };
  },
};
