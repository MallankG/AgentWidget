import type {
  AgentKind, AgentSetup, Capabilities, Request, Session, Settings, SetupPreview, Snapshot, UiError,
} from "@agentwidget/protocol";
import type { Bridge } from "./types.ts";

export const DEFAULT_SETTINGS: Settings = {
  petsVisible: true, doNotDisturb: false, sound: false, hideFromCapture: true, launchAtLogin: false,
  mutedAgents: [], position: null, scale: 1, setupDone: false,
};
const ALL: Capabilities = { approve: true, deny: true, denyWithNote: true, answerQuestions: true, open: true };
const VIEW: Capabilities = { approve: false, deny: false, denyWithNote: false, answerQuestions: false, open: true };

type Command = Exclude<keyof Bridge, "onSnapshot" | "onSettings">;
export interface MockCall { command: Command; args: unknown[] }

/** Stands in for the app in a plain browser and in tests. Drive it through window.__mock. */
export class MockBridge implements Bridge {
  calls: MockCall[] = [];
  settings: Settings = { ...DEFAULT_SETTINGS };
  agents: AgentSetup[] = [];
  /** Files as the pretend installer sees them. */
  configs: Partial<Record<AgentKind, string>> = {};
  /** When false, sendTestRequest succeeds but nothing arrives. */
  testArrives = true;

  private state: Snapshot = { revision: 1, now: Date.now(), sessions: [], requests: [], extensionConnected: false };
  private snapshotListeners = new Set<(s: Snapshot) => void>();
  private settingsListeners = new Set<(s: Settings) => void>();
  private failures = new Map<Command, UiError>();
  private gates = new Map<Command, Promise<void>>();
  private nextId = 1;

  // ---- driving it ----

  static session(over: Partial<Session> = {}): Session {
    const now = Date.now();
    const agent = over.agent ?? "claude-code";
    return {
      id: `${agent}:1`, agent, title: "wayfare", cwd: "/Users/sam/code/wayfare", state: "working", step: null,
      startedAt: now - 600_000, turnStartedAt: now - 65_000, lastActivityAt: now - 4_000,
      capabilities: agent.endsWith("-web") ? VIEW : ALL, ...over,
    };
  }

  static request(over: Partial<Request> = {}): Request {
    const agent = over.agent ?? "claude-code";
    return {
      id: "r1", sessionId: `${agent}:1`, agent, createdAt: Date.now() - 12_000,
      cwd: "/Users/sam/code/wayfare",
      body: { type: "command", command: "npm install zod", reason: "Add the zod package" },
      risks: [], capabilities: { ...ALL, answerQuestions: false }, isTest: false, ...over,
    };
  }

  set(change: Partial<Pick<Snapshot, "sessions" | "requests" | "extensionConnected">>): void {
    this.state = { ...this.state, ...change, revision: this.state.revision + 1, now: Date.now() };
    this.emit(this.state);
  }

  /** Sends any snapshot as is, for example an out of date one. */
  emit(snapshot: Snapshot): void {
    for (const listener of this.snapshotListeners) listener(snapshot);
  }

  addSession(over: Partial<Session> = {}): Session {
    const session = MockBridge.session(over);
    this.set({ sessions: [...this.state.sessions.filter((s) => s.id !== session.id), session] });
    return session;
  }

  /** Adds a request and marks (or creates) its session as needing the user. */
  addRequest(over: Partial<Request> = {}): Request {
    const request = MockBridge.request({ id: `r${this.nextId++}`, ...over });
    const known = this.state.sessions.some((s) => s.id === request.sessionId);
    const sessions = known
      ? this.state.sessions.map((s) => (s.id === request.sessionId ? { ...s, state: "needs_you" as const } : s))
      : [...this.state.sessions, MockBridge.session({ id: request.sessionId, agent: request.agent, state: "needs_you" })];
    this.set({ sessions, requests: [...this.state.requests, request] });
    return request;
  }

  removeRequest(id: string): void {
    const gone = this.state.requests.find((r) => r.id === id);
    const requests = this.state.requests.filter((r) => r.id !== id);
    const sessions = this.state.sessions
      .filter((s) => !(gone?.isTest && s.id === gone.sessionId))
      .map((s) => s.id === gone?.sessionId && !requests.some((r) => r.sessionId === s.id)
        ? { ...s, state: "working" as const, lastActivityAt: Date.now() } : s);
    this.set({ requests, sessions });
  }

  setSettings(patch: Partial<Settings>): void {
    this.settings = { ...this.settings, ...patch };
    for (const listener of this.settingsListeners) listener(this.settings);
  }

  fail(command: Command, error: UiError | null): void {
    if (error) this.failures.set(command, error);
    else this.failures.delete(command);
  }

  /** Makes a command wait. Returns the function that lets it go on. */
  hold(command: Command): () => void {
    let release!: () => void;
    this.gates.set(command, new Promise((resolve) => { release = resolve; }));
    return () => { this.gates.delete(command); release(); };
  }

  callsTo(command: Command): unknown[][] {
    return this.calls.filter((c) => c.command === command).map((c) => c.args);
  }

  private async run(command: Command, ...args: unknown[]): Promise<void> {
    this.calls.push({ command, args });
    await this.gates.get(command);
    const failure = this.failures.get(command);
    if (failure) throw failure;
  }

  // ---- Bridge ----

  async getSnapshot() { await this.run("getSnapshot"); return { ...this.state, now: Date.now() }; }

  async answerRequest(...args: Parameters<Bridge["answerRequest"]>) {
    await this.run("answerRequest", ...args);
    const [id] = args;
    if (!this.state.requests.some((r) => r.id === id)) {
      throw { code: "request_gone", message: "That request is gone." } satisfies UiError;
    }
    this.removeRequest(id);
  }

  async markSeen(sessionId: string) {
    await this.run("markSeen", sessionId);
    this.set({
      sessions: this.state.sessions.map((s) => s.id === sessionId && s.state === "done" ? { ...s, state: "idle" } : s),
    });
  }

  openSession(sessionId: string) { return this.run("openSession", sessionId); }
  async getSettings() { await this.run("getSettings"); return this.settings; }
  async updateSettings(patch: Partial<Settings>) {
    await this.run("updateSettings", patch);
    this.setSettings(patch);
    return this.settings;
  }

  async detectAgents() { await this.run("detectAgents"); return this.agents.map((a) => ({ ...a })); }

  async previewConnect(agent: AgentKind) { await this.run("previewConnect", agent); return this.preview(agent, true); }
  async previewDisconnect(agent: AgentKind) { await this.run("previewDisconnect", agent); return this.preview(agent, false); }

  private preview(agent: AgentKind, connect: boolean): SetupPreview {
    const before = this.configs[agent] ?? "{}\n";
    const config = JSON.parse(before) as { hooks?: Record<string, unknown> };
    const hooks = { ...config.hooks };
    if (connect) {
      hooks["PermissionRequest"] = [{
        hooks: [{ type: "command", command: `"/Applications/AgentWidget.app/agentwidget-hook" hook --agent ${agent}`, timeout: 600 }],
      }];
    } else delete hooks["PermissionRequest"];
    const after = `${JSON.stringify({ ...config, hooks }, null, 2)}\n`;
    return { agent, configPath: this.setup(agent).configPath, before, after, previewHash: `hash-${before.length}` };
  }

  private setup(agent: AgentKind): AgentSetup {
    const found = this.agents.find((a) => a.agent === agent);
    if (!found) throw { code: "not_supported", message: "Unknown agent" } satisfies UiError;
    return found;
  }

  private write(agent: AgentKind, previewHash: string, connect: boolean): AgentSetup {
    const preview = this.preview(agent, connect);
    if (preview.previewHash !== previewHash) {
      throw { code: "config_changed", message: `${preview.configPath} changed` } satisfies UiError;
    }
    this.configs[agent] = preview.after;
    const next: AgentSetup = {
      ...this.setup(agent), status: connect ? "connected" : "not_connected",
      nextStep: connect && agent === "codex" ? "Open Codex, type /hooks and trust the AgentWidget hook." : null,
    };
    this.agents = this.agents.map((a) => (a.agent === agent ? next : a));
    return next;
  }

  async connectAgent(agent: AgentKind, previewHash: string) {
    await this.run("connectAgent", agent, previewHash);
    return this.write(agent, previewHash, true);
  }
  async disconnectAgent(agent: AgentKind, previewHash: string) {
    await this.run("disconnectAgent", agent, previewHash);
    return this.write(agent, previewHash, false);
  }

  async sendTestRequest() {
    await this.run("sendTestRequest");
    if (!this.testArrives) return;
    this.addRequest({
      sessionId: "claude-code:test", createdAt: Date.now(), isTest: true,
      body: { type: "command", command: "echo hello from AgentWidget", reason: "This is a test. Nothing will run." },
    });
  }

  setHitRegions(...args: Parameters<Bridge["setHitRegions"]>) { return this.run("setHitRegions", ...args); }
  beginTextInput() { return this.run("beginTextInput"); }
  endTextInput() { return this.run("endTextInput"); }
  openPanel(...args: Parameters<Bridge["openPanel"]>) { return this.run("openPanel", ...args); }
  startDragging() { return this.run("startDragging"); }

  async onSnapshot(listener: (s: Snapshot) => void) {
    this.snapshotListeners.add(listener);
    return () => { this.snapshotListeners.delete(listener); };
  }
  async onSettings(listener: (s: Settings) => void) {
    this.settingsListeners.add(listener);
    return () => { this.settingsListeners.delete(listener); };
  }
}

export const SAMPLE_AGENTS: AgentSetup[] = [
  { agent: "claude-code", status: "not_connected", configPath: "~/.claude/settings.json", nextStep: null, canAnswer: true },
  { agent: "codex", status: "not_connected", configPath: "~/.codex/hooks.json", nextStep: null, canAnswer: true },
  { agent: "gemini-cli", status: "not_installed", configPath: "~/.gemini/settings.json", nextStep: null, canAnswer: false },
];

const connected = SAMPLE_AGENTS.map((a) => (a.status === "not_connected" ? { ...a, status: "connected" as const } : a));

/** Starting points, picked with ?scenario=. "blank" is what most tests use. */
export const SCENARIOS: Record<string, (mock: MockBridge) => void> = {
  blank(mock) {
    mock.agents = connected;
    mock.settings.setupDone = true;
  },
  fresh(mock) {
    mock.agents = SAMPLE_AGENTS;
    mock.configs["claude-code"] = `${JSON.stringify({ model: "opus", hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } }, null, 2)}\n`;
  },
  demo(mock) {
    SCENARIOS["blank"]!(mock);
    const now = Date.now();
    mock.addSession({ id: "claude-code:1", title: "wayfare" });
    mock.addSession({ id: "claude-code:2", title: "docs-site", cwd: "/Users/sam/code/docs-site", step: "Editing auth.ts" });
    mock.addSession({ id: "claude-code:3", title: "api", cwd: "/Users/sam/code/api", state: "done", step: null, lastActivityAt: now - 95_000 });
    mock.addSession({ id: "codex:1", agent: "codex", title: "payments", cwd: "/Users/sam/code/payments", step: "Running tests" });
    mock.addSession({ id: "chatgpt-web:1", agent: "chatgpt-web", title: "Trip ideas", cwd: null, state: "done", turnStartedAt: null });
    mock.set({ extensionConnected: true });
    mock.addRequest({ sessionId: "claude-code:1" });
    mock.addRequest({
      agent: "codex", sessionId: "codex:1", risks: ["deletes"], createdAt: now - 4_000, cwd: "/Users/sam/code/payments",
      body: { type: "command", command: "rm -rf node_modules dist && npm ci", reason: null },
      capabilities: { ...ALL, answerQuestions: false },
    });
  },
};

declare global {
  interface Window { __mock?: MockBridge }
}

export function installMockBridge(): MockBridge {
  const mock = new MockBridge();
  const name = new URLSearchParams(location.search).get("scenario") ?? "demo";
  (SCENARIOS[name] ?? SCENARIOS["demo"]!)(mock);
  window.__mock = mock;
  return mock;
}
