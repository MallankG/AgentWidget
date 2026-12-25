import type { WebAgentKind } from "@agentwidget/protocol";
import { chatgpt } from "./chatgpt.ts";
import { claude } from "./claude.ts";
import { gemini } from "./gemini.ts";
import type { Detector } from "./types.ts";

export const DETECTORS: Record<WebAgentKind, Detector> = {
  "chatgpt-web": chatgpt,
  "claude-web": claude,
  "gemini-web": gemini,
};
export * from "./types.ts";
