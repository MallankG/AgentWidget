// Link to the desktop app through the browser's native messaging.
import type { LocalAgentKind, NativeOut, Session, SessionState, WebSession } from "@agentwidget/protocol";

/** What the popup needs from a local session. The rest is dropped on arrival. */
export interface LocalSession {
  id: string;
  agent: LocalAgentKind;
  title: string;
  state: SessionState;
  step: string | null;
  startedAt: number;
  turnStartedAt: number | null;
}
export type NativeEvent =
  | { kind: "web_snapshot"; sessions: LocalSession[] }
  | { kind: "focus_tab"; tabId: number }
  /** The helper is fine, but the desktop app is closed. The helper keeps looking for it. */
  | { kind: "desktop_closed" };

const LOCAL: Record<LocalAgentKind, true> = {
  "claude-code": true, codex: true, "gemini-cli": true, "copilot-cli": true, cursor: true,
};
const STATES: Record<SessionState, true> = {
  needs_you: true, error: true, done: true, working: true, idle: true, unknown: true,
};
const MAX_SESSIONS = 200;
const has = (map: object, key: unknown): boolean => typeof key === "string" && Object.hasOwn(map, key);
const text = (v: unknown): string | null => (typeof v === "string" ? v.slice(0, 300) : null);
const time = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

function parseSession(v: unknown): LocalSession | null {
  if (typeof v !== "object" || v === null) return null;
  const s = v as Partial<Record<keyof Session, unknown>>;
  const id = text(s.id);
  const title = text(s.title);
  const startedAt = time(s.startedAt);
  if (!id || title === null || startedAt === null || !has(LOCAL, s.agent) || !has(STATES, s.state)) return null;
  return {
    id, title, startedAt,
    agent: s.agent as LocalAgentKind,
    state: s.state as SessionState,
    step: text(s.step),
    turnStartedAt: time(s.turnStartedAt),
  };
}

/** Null for anything that is not exactly one of the messages we know. */
export function parseNativeIn(v: unknown): NativeEvent | null {
  if (typeof v !== "object" || v === null) return null;
  const m = v as Record<string, unknown>;
  if (m.kind === "desktop_closed") return { kind: "desktop_closed" };
  if (m.kind === "focus_tab") {
    return Number.isInteger(m.tabId) && (m.tabId as number) >= 0 ? { kind: "focus_tab", tabId: m.tabId as number } : null;
  }
  if (m.kind === "web_snapshot") {
    if (!Array.isArray(m.sessions) || typeof m.revision !== "number") return null;
    // Web chats and agents we do not know yet are left out; one odd entry does not lose the rest.
    const sessions = m.sessions.slice(0, MAX_SESSIONS).map(parseSession).filter((s) => s !== null);
    return { kind: "web_snapshot", sessions };
  }
  return null;
}

/** 1 s, 2 s, 4 s ... 60 s. */
export const backoffMs = (attempt: number): number => Math.min(60_000, 1_000 * 2 ** Math.min(attempt, 10));

/**
 * The helper says at once whether the desktop app is running. If it says nothing for this long we
 * show "not running", but keep the port: it still reports when the app starts.
 */
export const ANSWER_WITHIN_MS = 5_000;

export type LinkStatus = "off" | "connecting" | "connected" | "not_installed" | "not_running";

export interface NativePort {
  postMessage(message: NativeOut): void;
  disconnect(): void;
  onMessage: { addListener(fn: (message: unknown) => void): void };
  onDisconnect: { addListener(fn: () => void): void };
}

export interface LinkDeps {
  connect(): NativePort;
  /** The browser's reason for the last disconnect. Must be read inside the disconnect handler. */
  lastError(): string | undefined;
  onStatus(status: LinkStatus): void;
  onEvent(event: NativeEvent): void;
  /** Asks for `retry()` to be called at this time. */
  schedule(at: number, attempt: number): void;
  now(): number;
}

export class NativeLink {
  #port: NativePort | null = null;
  #attempt = 0;
  #sessions: WebSession[] = [];
  #lastSent = "";
  #silence: ReturnType<typeof setTimeout> | undefined;
  status: LinkStatus = "off";
  readonly #deps: LinkDeps;

  constructor(deps: LinkDeps) {
    this.#deps = deps;
  }

  start(sessions: WebSession[]): void {
    this.#sessions = sessions;
    this.#attempt = 0;
    this.retry();
  }

  /** After a service worker restart in the middle of a wait: keep waiting, do not start over. */
  resume(sessions: WebSession[], attempt: number, status: LinkStatus): void {
    this.#sessions = sessions;
    this.#attempt = attempt;
    this.#set(status);
  }

  retry(): void {
    if (this.#port) return;
    if (this.status !== "not_installed" && this.status !== "not_running") this.#set("connecting");
    let port: NativePort;
    try {
      port = this.#deps.connect();
    } catch {
      this.#failed("not_running");
      return;
    }
    this.#port = port;
    this.#silence = setTimeout(() => this.#set("not_running"), ANSWER_WITHIN_MS);
    port.onMessage.addListener((message) => {
      if (this.#port !== port) return;
      const event = parseNativeIn(message);
      if (!event) return;
      // Only a snapshot proves the app is there. Nothing else resets the back-off either, so a
      // helper that starts, says something and dies is still retried more and more slowly.
      if (event.kind === "web_snapshot") {
        clearTimeout(this.#silence);
        this.#attempt = 0;
        this.#set("connected");
      } else if (event.kind === "desktop_closed") {
        clearTimeout(this.#silence);
        this.#set("not_running");
      }
      this.#deps.onEvent(event);
    });
    port.onDisconnect.addListener(() => {
      const error = this.#deps.lastError() ?? "";
      if (this.#port !== port) return;
      this.#port = null;
      clearTimeout(this.#silence);
      this.#failed(/not found|forbidden/i.test(error) ? "not_installed" : "not_running");
    });
    this.#lastSent = "";
    this.#post({ kind: "web_hello", v: 1 });
    this.#push();
  }

  update(sessions: WebSession[]): void {
    this.#sessions = sessions;
    this.#push();
  }

  stop(): void {
    const port = this.#port;
    this.#port = null;
    clearTimeout(this.#silence);
    this.#attempt = 0;
    port?.disconnect();
    this.#set("off");
  }

  #push(): void {
    if (!this.#port) return;
    const next = JSON.stringify(this.#sessions);
    if (next === this.#lastSent) return;
    if (this.#post({ kind: "web_sessions", sessions: this.#sessions })) this.#lastSent = next;
  }

  #post(message: NativeOut): boolean {
    try {
      this.#port?.postMessage(message);
      return true;
    } catch {
      return false; // Closing. onDisconnect follows and reconnects.
    }
  }

  #failed(status: LinkStatus): void {
    this.#set(status);
    this.#deps.schedule(this.#deps.now() + backoffMs(this.#attempt), this.#attempt + 1);
    this.#attempt += 1;
  }

  #set(status: LinkStatus): void {
    if (status === this.status) return;
    this.status = status;
    this.#deps.onStatus(status);
  }
}
