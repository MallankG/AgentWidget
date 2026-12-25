// UI-facing mirror of crates/protocol/src/lib.rs. Keep in step; fixtures/protocol tests both.

export type LocalAgentKind = "claude-code" | "codex" | "gemini-cli" | "copilot-cli" | "cursor";
export type WebAgentKind = "chatgpt-web" | "claude-web" | "gemini-web";
export type AgentKind = LocalAgentKind | WebAgentKind;

export const AGENT_LABELS: Record<AgentKind, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  "gemini-cli": "Gemini CLI",
  "copilot-cli": "Copilot CLI",
  cursor: "Cursor",
  "chatgpt-web": "ChatGPT (browser)",
  "claude-web": "Claude (browser)",
  "gemini-web": "Gemini (browser)",
};

export type SessionState = "needs_you" | "error" | "done" | "working" | "idle" | "unknown";

/** Highest priority first. */
export const STATE_PRIORITY: readonly SessionState[] = [
  "needs_you", "error", "done", "working", "idle", "unknown",
];

export interface Capabilities {
  approve: boolean;
  deny: boolean;
  denyWithNote: boolean;
  answerQuestions: boolean;
  open: boolean;
}

export interface Session {
  id: string;
  agent: AgentKind;
  title: string;
  cwd: string | null;
  state: SessionState;
  step: string | null;
  startedAt: number;
  turnStartedAt: number | null;
  lastActivityAt: number;
  capabilities: Capabilities;
}

export type RiskFlag = "deletes" | "force_push" | "pipes_to_shell" | "elevated" | "hidden_text"
  /** Too long or too nested to check for the others. */
  | "unchecked";

export interface QuestionOption { label: string; description: string | null }
export interface Question {
  question: string;
  header: string | null;
  options: QuestionOption[];
  multiSelect: boolean;
}

/** All strings are untrusted plain text. Never render as HTML. */
export type RequestBody =
  | { type: "command"; command: string; reason: string | null }
  | { type: "file_edit"; path: string; before: string | null; after: string }
  | { type: "patch"; patch: string }
  | { type: "plan"; plan: string }
  | { type: "questions"; questions: Question[] }
  | { type: "tool"; tool: string; input: string }
  | { type: "notice"; message: string };

export interface Request {
  id: string;
  sessionId: string;
  agent: AgentKind;
  /** Where the agent was when it asked. Can differ from the session's folder. */
  cwd: string | null;
  createdAt: number;
  body: RequestBody;
  risks: RiskFlag[];
  capabilities: Capabilities;
  isTest: boolean;
}

export interface Snapshot {
  revision: number;
  now: number;
  sessions: Session[];
  requests: Request[];
  extensionConnected: boolean;
}

export interface QuestionAnswer { question: string; answers: string[] }
export type Answer =
  | { type: "allow_once" }
  | { type: "deny"; note: string | null }
  | { type: "questions"; answers: QuestionAnswer[] }
  | { type: "answer_in_app" };

export interface Point { x: number; y: number }
export interface Rect { x: number; y: number; width: number; height: number }

export interface Settings {
  petsVisible: boolean;
  doNotDisturb: boolean;
  sound: boolean;
  hideFromCapture: boolean;
  launchAtLogin: boolean;
  mutedAgents: AgentKind[];
  position: Point | null;
  scale: number;
  setupDone: boolean;
}

export type ConnectionStatus = "not_installed" | "not_connected" | "connected" | "needs_repair";
export interface AgentSetup {
  agent: AgentKind;
  status: ConnectionStatus;
  configPath: string;
  nextStep: string | null;
  canAnswer: boolean;
}
export interface SetupPreview {
  agent: AgentKind;
  configPath: string;
  before: string;
  after: string;
  previewHash: string;
}

export type ErrorCode =
  | "request_gone" | "not_supported" | "config_changed" | "config_invalid" | "io" | "internal";
export interface UiError { code: ErrorCode; message: string }

// ---- native messaging (extension <-> agentwidget-hook native-host) ----

export type WebState = "working" | "done" | "idle" | "unknown";
export interface WebSession {
  tabId: number;
  agent: WebAgentKind;
  title: string;
  state: WebState;
  since: number;
}
export type NativeOut =
  | { kind: "web_hello"; v: 1 }
  | { kind: "web_sessions"; sessions: WebSession[] };
export type NativeIn =
  | { kind: "web_snapshot"; revision: number; sessions: Session[] }
  | { kind: "focus_tab"; tabId: number }
  /** From the native host itself: the desktop app is not running. */
  | { kind: "desktop_closed" };

export const NATIVE_HOST_NAME = "com.agentwidget.host";
