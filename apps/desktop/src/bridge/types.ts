import type {
  AgentKind, AgentSetup, Answer, Rect, Settings, SetupPreview, Snapshot, UiError,
} from "@agentwidget/protocol";

export type PanelPage = "sessions" | "settings" | "setup";
export type Unsubscribe = () => void;

/** Everything the UI can ask of the app. One method per command in docs/ARCHITECTURE.md. */
export interface Bridge {
  getSnapshot(): Promise<Snapshot>;
  answerRequest(requestId: string, answer: Answer): Promise<void>;
  markSeen(sessionId: string): Promise<void>;
  openSession(sessionId: string): Promise<void>;
  getSettings(): Promise<Settings>;
  updateSettings(patch: Partial<Settings>): Promise<Settings>;
  detectAgents(): Promise<AgentSetup[]>;
  previewConnect(agent: AgentKind): Promise<SetupPreview>;
  previewDisconnect(agent: AgentKind): Promise<SetupPreview>;
  connectAgent(agent: AgentKind, previewHash: string): Promise<AgentSetup>;
  disconnectAgent(agent: AgentKind, previewHash: string): Promise<AgentSetup>;
  sendTestRequest(): Promise<void>;
  setHitRegions(regions: Rect[]): Promise<void>;
  beginTextInput(): Promise<void>;
  endTextInput(): Promise<void>;
  openPanel(page: PanelPage): Promise<void>;

  /** Resolves once the listener is in place, so no change is missed after it. */
  onSnapshot(listener: (snapshot: Snapshot) => void): Promise<Unsubscribe>;
  onSettings(listener: (settings: Settings) => void): Promise<Unsubscribe>;
  /** Hands the current pointer drag to the OS so it moves the window. */
  startDragging(): Promise<void>;
}

const CODES = new Set(["request_gone", "not_supported", "config_changed", "config_invalid", "io", "internal"]);

/** Tauri rejects with the plain UiError object; anything else becomes "internal". */
export function toUiError(cause: unknown): UiError {
  if (typeof cause === "object" && cause !== null && "code" in cause && CODES.has(String(cause.code))) {
    const { code, message } = cause as UiError;
    return { code, message: typeof message === "string" ? message : "" };
  }
  return { code: "internal", message: cause instanceof Error ? cause.message : String(cause) };
}
