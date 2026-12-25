//! Shared types. UI-facing types are mirrored in `packages/protocol/src/index.ts`;
//! `fixtures/protocol/*.json` keeps the two in step.

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const PROTOCOL_VERSION: u32 = 1;
pub const MAX_LINE_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AgentKind {
    ClaudeCode,
    Codex,
    GeminiCli,
    CopilotCli,
    Cursor,
    ChatgptWeb,
    ClaudeWeb,
    GeminiWeb,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionState {
    NeedsYou,
    Error,
    Done,
    Working,
    Idle,
    Unknown,
}

/// What this agent lets us do. The UI decides its buttons from this alone.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub approve: bool,
    pub deny: bool,
    pub deny_with_note: bool,
    pub answer_questions: bool,
    pub open: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    /// `<agent>:<agent's own session id>`
    pub id: String,
    pub agent: AgentKind,
    /// Project folder name, or tab title for web chats.
    pub title: String,
    pub cwd: Option<String>,
    pub state: SessionState,
    /// Short current step, e.g. "Editing auth.ts".
    pub step: Option<String>,
    pub started_at: u64,
    /// Start of the current turn, when working.
    pub turn_started_at: Option<u64>,
    pub last_activity_at: u64,
    pub capabilities: Capabilities,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RiskFlag {
    Deletes,
    ForcePush,
    PipesToShell,
    Elevated,
    /// Contains hidden or direction-changing characters.
    HiddenText,
    /// Too long or too nested to check for the risks above.
    Unchecked,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionOption {
    pub label: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub question: String,
    pub header: Option<String>,
    pub options: Vec<QuestionOption>,
    pub multi_select: bool,
}

/// Full, uncut content of a request. All strings are untrusted plain text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum RequestBody {
    Command {
        command: String,
        reason: Option<String>,
    },
    FileEdit {
        path: String,
        before: Option<String>,
        after: String,
    },
    /// Raw patch text (Codex `apply_patch`).
    Patch {
        patch: String,
    },
    Plan {
        plan: String,
    },
    Questions {
        questions: Vec<Question>,
    },
    /// Any other tool. `input` is pretty-printed JSON.
    Tool {
        tool: String,
        input: String,
    },
    /// We can only point at the app (sandbox network prompts, Gemini, ...).
    Notice {
        message: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub id: String,
    pub session_id: String,
    pub agent: AgentKind,
    /// Where the agent was when it asked. Can differ from the session's folder.
    pub cwd: Option<String>,
    pub created_at: u64,
    pub body: RequestBody,
    pub risks: Vec<RiskFlag>,
    /// Per request: a `Notice` can only be opened or dismissed.
    pub capabilities: Capabilities,
    /// Made by "send test request".
    pub is_test: bool,
}

/// Requests are oldest first. Sessions are most urgent first, then newest activity.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// Goes up by at least 1 on every change; the UI drops older ones.
    pub revision: u64,
    pub now: u64,
    pub sessions: Vec<Session>,
    pub requests: Vec<Request>,
    pub extension_connected: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionAnswer {
    pub question: String,
    /// Chosen option labels, or one free-text entry.
    pub answers: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Answer {
    AllowOnce,
    Deny {
        note: Option<String>,
    },
    Questions {
        answers: Vec<QuestionAnswer>,
    },
    /// Give up our claim: the agent shows its own prompt.
    AnswerInApp,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub pets_visible: bool,
    pub do_not_disturb: bool,
    pub sound: bool,
    /// Ask the OS to leave pets out of screenshots and screen sharing.
    pub hide_from_capture: bool,
    pub launch_at_login: bool,
    pub muted_agents: Vec<AgentKind>,
    /// Pet window position, physical pixels.
    pub position: Option<Point>,
    pub scale: f64,
    pub setup_done: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            pets_visible: true,
            do_not_disturb: false,
            sound: false,
            hide_from_capture: true,
            launch_at_login: false,
            muted_agents: vec![],
            position: None,
            scale: 1.0,
            setup_done: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

/// CSS pixels, relative to the pet window.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionStatus {
    NotInstalled,
    NotConnected,
    Connected,
    /// Our entries exist but are old or damaged. Connecting again repairs them.
    NeedsRepair,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSetup {
    pub agent: AgentKind,
    pub status: ConnectionStatus,
    pub config_path: String,
    /// What the user still has to do, e.g. trust the hook in Codex.
    pub next_step: Option<String>,
    /// False for status-only agents.
    pub can_answer: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupPreview {
    pub agent: AgentKind,
    pub config_path: String,
    pub before: String,
    pub after: String,
    /// Hash of `before`. Connecting fails with `config_changed` if the file moved on.
    pub preview_hash: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiError {
    pub code: ErrorCode,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    /// Already answered, withdrawn or never existed.
    RequestGone,
    NotSupported,
    ConfigChanged,
    ConfigInvalid,
    Io,
    Internal,
}

// ---- socket messages -------------------------------------------------------

/// Where the agent runs, so we can watch the process and bring its app forward.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Origin {
    /// Best guess at the agent's own process.
    pub agent_pid: Option<u32>,
    /// OS start time of `agent_pid` in seconds; guards against pid reuse.
    pub agent_started_at: Option<u64>,
    /// All ancestors, nearest first.
    pub ancestors: Vec<u32>,
    /// macOS `__CFBundleIdentifier` of the host terminal or app.
    pub bundle_id: Option<String>,
    pub term_program: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WebState {
    Working,
    Done,
    Idle,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebSession {
    pub tab_id: i64,
    pub agent: AgentKind,
    pub title: String,
    pub state: WebState,
    /// When `state` last changed.
    pub since: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum ClientMessage {
    Hook {
        v: u32,
        agent: AgentKind,
        event: Value,
        origin: Origin,
        sent_at: u64,
        wants_reply: bool,
        is_test: bool,
    },
    /// First message from the native host. Makes this connection role "web".
    WebHello { v: u32 },
    /// Full list, replaces the previous one from this connection.
    WebSessions { sessions: Vec<WebSession> },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum ServerMessage {
    /// `stdout: None` means "print nothing, use the normal prompt".
    Reply { stdout: Option<Value> },
    /// To the web role only. Local agent sessions, without requests, folders or step details.
    WebSnapshot {
        revision: u64,
        sessions: Vec<Session>,
    },
    /// To the web role only.
    FocusTab { tab_id: i64 },
    /// Never sent by the app. The native host tells the browser that the app is not running.
    DesktopClosed,
}
