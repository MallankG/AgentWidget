// Model scripts shared by the tests.
import type { CodexStep } from "./mock-openai.ts";
import type { Turn } from "./mock-anthropic.ts";

export const DONE = "ALL-DONE";
export const claudeTouch = (file = "made.txt", done = DONE): Turn => [
  { tool: "Bash", input: { command: `touch ${file}`, description: "Create a file" } },
  { text: done },
];
export const codexTouch = (file = "made.txt", done = DONE): CodexStep[] => [
  { tool: "exec_command", input: { cmd: `touch ${file}`, sandbox_permissions: "require_escalated", justification: "Need to write a file" } },
  { text: done },
];
export const QUESTION = {
  questions: [{
    question: "Which color?", header: "Color", multiSelect: false,
    options: [{ label: "Red", description: "Warm" }, { label: "Blue", description: "Cool" }],
  }],
};
export const claudeAsk = (done = DONE): Turn => [{ tool: "AskUserQuestion", input: QUESTION }, { text: done }];

/** Text of the native approval prompts. */
export const CLAUDE_PROMPT = "Do you want to proceed?";
export const CODEX_PROMPT = "Would you like to run the following command?";
