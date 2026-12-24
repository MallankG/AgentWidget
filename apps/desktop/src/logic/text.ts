import type { Request, RiskFlag, SessionState } from "@agentwidget/protocol";

// Characters that are invisible or change reading order. Same list and marks as
// crates/core/src/text.rs, which runs first; doing it here too means the UI is
// safe on its own. Kept as they are: line ends, and the style marks and joiners of emoji.
const EMOJI = "\\u2190-\\u2BFF\\u{1F000}-\\u{1FAFF}\u00A9\u00AE";
const HIDDEN = new RegExp(
  "[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F\\u00AD\\u034F\\u061C\\u115F\\u1160\\u17B4\\u17B5" +
  "\\u180B-\\u180F\\u200B\\u200C\\u200E\\u200F\\u2028-\\u202E\\u2060-\\u206F\\u3164\\uFE00-\\uFE0D\\uFEFF\\uFFA0" +
  "\\uFFF0-\\uFFFB\\u{1D173}-\\u{1D17A}\\u{E0000}-\\u{E0FFF}]" +
  "|\\r(?!\\n)" +
  `|(?<![${EMOJI}#*0-9])[\\uFE0E\\uFE0F]` +
  `|(?<![${EMOJI}\\uFE0F])\\u200D|\\u200D(?![${EMOJI}])`,
  "gu",
);

/** Turns hidden characters into visible marks such as ⟦U+202E⟧. */
export function reveal(text: string): string {
  return text.replace(HIDDEN, (c) => `⟦U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟧`);
}

/** /Users/sam/code/app becomes ~/code/app */
export function shortPath(path: string): string {
  return reveal(path).replace(/^(?:\/(?:Users|home)\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=[\\/]|$)/, "~");
}

export const STATE_LABELS: Record<SessionState, string> = {
  needs_you: "Needs you", error: "Error", done: "Done", working: "Working", idle: "Idle", unknown: "Unknown",
};

export const RISK_LABELS: Record<RiskFlag, string> = {
  deletes: "Deletes files",
  force_push: "Overwrites shared code",
  pipes_to_shell: "Downloads and runs code",
  elevated: "Runs as admin",
  hidden_text: "Has hidden characters",
};

/** Follows the agent name: "Claude Code wants to run a command". */
export function requestTitle({ body }: Request): string {
  switch (body.type) {
    case "command": return "Wants to run a command";
    case "file_edit": return body.before === null ? "Wants to write a file" : "Wants to edit a file";
    case "patch": return "Wants to change files";
    case "plan": return "Has a plan for you to check";
    case "questions": return body.questions.length === 1 ? "Has a question" : `Has ${body.questions.length} questions`;
    case "tool": return "Wants to use a tool";
    case "notice": return "Needs you in its app";
  }
}
