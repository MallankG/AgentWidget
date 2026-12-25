//! Turns raw agent events into one shared shape, and an answer into the agent's own JSON.
//!
//! Field names follow each vendor's hook reference: Claude Code `hooks`, Codex `hooks`,
//! Gemini CLI `hooks/reference`, GitHub Copilot `hooks-reference`. Pure functions only.

use crate::text::{file_name, one_line, reveal};
use aw_protocol::{
    AgentKind, Answer, Capabilities, Question, QuestionAnswer, QuestionOption, RequestBody,
    RiskFlag,
};
use serde_json::{json, Map, Value};

const STEP_CHARS: usize = 80;
const DEFAULT_DENY: &str = "The user denied this in AgentWidget.";

#[derive(Debug, Clone, PartialEq)]
pub struct Update {
    pub session: String,
    pub cwd: Option<String>,
    /// Set when the event comes from a subagent.
    pub subagent: Option<String>,
    pub phase: Phase,
    pub step: Option<String>,
    pub tool: Option<ToolCall>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Phase {
    /// Session opened, nothing running.
    Start,
    /// User sent a prompt.
    Prompt,
    ToolStart,
    ToolEnd,
    /// The agent asks for permission and can take an answer from us.
    Ask,
    /// The agent waits for the user, but only its own app can answer.
    Attention(String),
    /// Such a wait is over.
    AttentionOver,
    Done,
    Failed,
    Interrupted,
    SubagentEnd,
    End,
    /// Known or unknown event that only proves the session is alive.
    Alive,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ToolCall {
    /// `tool_use_id`. Permission requests come without one.
    pub id: Option<String>,
    pub name: String,
    pub input: Value,
}

impl ToolCall {
    /// Is `other` (from a later event) the same call as this one? Some tools gain or lose
    /// fields on the way: Codex adds a reason to the permission request, and answers are
    /// merged into Claude Code questions.
    pub fn same_call(&self, other: &ToolCall) -> bool {
        if self.name != other.name {
            return false;
        }
        if matches!(self.name.as_str(), "AskUserQuestion" | "ExitPlanMode") {
            return true;
        }
        match (self.input.get("command"), other.input.get("command")) {
            (Some(a), Some(b)) => a == b,
            _ => without_reason(&self.input) == without_reason(&other.input),
        }
    }
}

fn without_reason(input: &Value) -> Value {
    let mut input = input.clone();
    if let Some(map) = input.as_object_mut() {
        map.shift_remove("description");
    }
    input
}

/// None when the event cannot be tied to a session.
pub fn read_event(agent: AgentKind, event: &Value) -> Option<Update> {
    let field = |a: &str, b: &str| text(event, a).or_else(|| text(event, b));
    let session = field("session_id", "sessionId").filter(|s| !s.is_empty())?;
    let name = text(event, "hook_event_name").unwrap_or_default();
    let tool = text(event, "tool_name").map(|name| ToolCall {
        id: text(event, "tool_use_id"),
        name,
        input: event.get("tool_input").cloned().unwrap_or(Value::Null),
    });
    let message = |fallback: &str| {
        text(event, "message")
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| fallback.to_owned())
    };
    let kind = text(event, "notification_type").unwrap_or_default();

    let phase = match (agent, name.as_str()) {
        // After compaction the agent carries on with the same turn.
        (_, "SessionStart") if text(event, "source").as_deref() == Some("compact") => Phase::Alive,
        (_, "SessionStart") => Phase::Start,
        (_, "SessionEnd") => Phase::End,
        (_, "UserPromptSubmit" | "BeforeAgent") => Phase::Prompt,
        (_, "PreToolUse" | "BeforeTool") => Phase::ToolStart,
        (_, "PostToolUse" | "PostToolUseFailure" | "AfterTool") => Phase::ToolEnd,
        (AgentKind::ClaudeCode | AgentKind::Codex, "PermissionRequest") if tool.is_some() => {
            Phase::Ask
        }
        (_, "Stop" | "AfterAgent") => Phase::Done,
        (_, "StopFailure") => Phase::Failed,
        (_, "ErrorOccurred") if event.get("recoverable") != Some(&Value::Bool(true)) => {
            Phase::Failed
        }
        (_, "Interrupt") => Phase::Interrupted,
        (_, "SubagentStop") => Phase::SubagentEnd,
        (_, "Notification") => match kind.as_str() {
            "permission_prompt" | "ToolPermission" => {
                Phase::Attention(message("Permission needed"))
            }
            "elicitation_dialog" | "elicitation_url_dialog" | "agent_needs_input" => {
                Phase::Attention(message("Input needed"))
            }
            "elicitation_complete" | "elicitation_response" => Phase::AttentionOver,
            _ => Phase::Alive,
        },
        _ => Phase::Alive,
    };

    let step = match &phase {
        Phase::Prompt => Some("Thinking".to_owned()),
        Phase::ToolStart | Phase::Ask => tool.as_ref().map(step_for),
        Phase::Failed => Some(failure(event)),
        _ => None,
    };
    let subagent = field("agent_id", "agentId").filter(|s| !s.is_empty());
    Some(Update {
        session,
        cwd: text(event, "cwd").filter(|c| !c.is_empty()),
        subagent,
        phase,
        step,
        tool,
    })
}

fn text(value: &Value, key: &str) -> Option<String> {
    value.get(key)?.as_str().map(str::to_owned)
}

fn failure(event: &Value) -> String {
    let error = event.get("error");
    let kind = error
        .and_then(Value::as_str)
        .or_else(|| error?.get("message")?.as_str())
        .unwrap_or("unknown");
    match FAILURES.iter().find(|(k, _)| *k == kind) {
        Some((_, label)) => (*label).to_owned(),
        None => one_line(&format!("Error: {}", kind.replace('_', " ")), STEP_CHARS),
    }
}

const FAILURES: &[(&str, &str)] = &[
    ("rate_limit", "Rate limit reached"),
    ("authentication_failed", "Sign-in failed"),
    ("oauth_org_not_allowed", "Sign-in failed"),
    ("cloud_credential_error", "Sign-in failed"),
    ("billing_error", "Billing problem"),
    ("account_on_hold", "Billing problem"),
    ("server_error", "Server error"),
    ("max_output_tokens", "Reply was too long"),
    ("unknown", "Turn failed"),
    ("", "Turn failed"),
];

/// Short human text for the current step, e.g. "Editing auth.ts".
pub fn step_for(tool: &ToolCall) -> String {
    let input = |key: &str| tool.input.get(key).and_then(Value::as_str);
    let file = || {
        ["file_path", "path", "notebook_path", "absolute_path"]
            .iter()
            .find_map(|k| input(k))
            .map(file_name)
            .filter(|f| !f.is_empty())
    };
    let on_file = |verb: &str| format!("{verb} {}", file().unwrap_or("a file"));
    let step = match tool.name.as_str() {
        "Bash" | "PowerShell" | "Monitor" | "run_shell_command" | "shell" => {
            match input("command").and_then(|c| c.lines().find(|l| !l.trim().is_empty())) {
                Some(command) => format!("Running {}", command.trim()),
                None => "Running a command".into(),
            }
        }
        "apply_patch" => {
            let files = input("command").map(patched_files).unwrap_or_default();
            match files.as_slice() {
                [] => "Editing files".into(),
                [one] => format!("Editing {}", file_name(one)),
                many => format!("Editing {} files", many.len()),
            }
        }
        "Edit" | "MultiEdit" | "NotebookEdit" | "replace" => on_file("Editing"),
        "Write" | "write_file" => on_file("Writing"),
        "Read" | "NotebookRead" | "read_file" => on_file("Reading"),
        "read_many_files" => "Reading files".into(),
        "Glob"
        | "Grep"
        | "glob"
        | "grep_search"
        | "search_file_content"
        | "LS"
        | "list_directory" => "Searching files".into(),
        "WebFetch" | "web_fetch" => "Reading a web page".into(),
        "WebSearch" | "google_web_search" => "Searching the web".into(),
        "Agent" | "Task" | "spawn_agent" => "Running a subagent".into(),
        "TodoWrite" | "write_todos" | "update_plan" => "Planning".into(),
        "AskUserQuestion" | "ask_user" => "Asking a question".into(),
        "ExitPlanMode" => "Presenting a plan".into(),
        name => match name
            .strip_prefix("mcp__")
            .and_then(|rest| rest.split_once("__"))
        {
            Some((server, name)) => format!("Using {name} ({server})"),
            None => format!("Using {name}"),
        },
    };
    one_line(&step, STEP_CHARS)
}

/// The same step without file names, commands or tool names, for the browser. Anything not
/// known to be harmless is left out.
pub fn generic_step(step: &str) -> Option<&'static str> {
    const FIXED: &[&str] = &[
        "Thinking",
        "Running a subagent",
        "Reading files",
        "Reading a web page",
        "Searching files",
        "Searching the web",
        "Planning",
        "Asking a question",
        "Presenting a plan",
        "Waiting for approval",
        "Waiting in its app",
    ];
    const DETAILED: &[(&str, &str)] = &[
        ("Running ", "Running a command"),
        ("Editing ", "Editing a file"),
        ("Writing ", "Writing a file"),
        ("Reading ", "Reading a file"),
        ("Using ", "Using a tool"),
        ("Error: ", "Turn failed"),
    ];
    let fixed = FIXED.iter().chain(FAILURES.iter().map(|(_, label)| label));
    let detailed = DETAILED.iter().filter(|(start, _)| step.starts_with(start));
    let mut found = fixed
        .filter(|f| **f == step)
        .chain(detailed.map(|(_, generic)| generic));
    found.next().copied()
}

fn patched_files(patch: &str) -> Vec<&str> {
    patch
        .lines()
        .filter_map(|l| {
            ["*** Update File: ", "*** Add File: ", "*** Delete File: "]
                .iter()
                .find_map(|p| l.strip_prefix(p))
        })
        .collect()
}

/// A permission request, with what is needed to answer it later.
#[derive(Debug, Clone, PartialEq)]
pub struct Answerable {
    pub agent: AgentKind,
    pub tool: ToolCall,
    /// Raw content, for matching answers.
    pub body: RequestBody,
    /// Content for the UI, with hidden characters made visible.
    pub shown: RequestBody,
    pub risks: Vec<RiskFlag>,
}

/// Unexpected shapes fall through to the raw JSON view, so nothing is ever hidden.
fn body_for(agent: AgentKind, tool: &ToolCall) -> RequestBody {
    known_body(agent, tool).unwrap_or_else(|| RequestBody::Tool {
        tool: tool.name.clone(),
        input: serde_json::to_string_pretty(&tool.input).unwrap_or_default(),
    })
}

/// Fields we know are handled one by one. Every other field is shown as it is, or makes the
/// whole request fall back to the raw view.
fn known_body(agent: AgentKind, tool: &ToolCall) -> Option<RequestBody> {
    let input = tool.input.as_object()?;
    let get = |key: &str| input.get(key).and_then(Value::as_str).map(str::to_owned);
    match (agent, tool.name.as_str()) {
        (_, "Bash") | (AgentKind::ClaudeCode, "PowerShell") => Some(RequestBody::Command {
            command: get("command")?,
            reason: reason(input),
        }),
        // `description` says why Codex asks. It changes nothing about the patch.
        (AgentKind::Codex, "apply_patch") if has_only(input, &["command", "description"]) => {
            Some(RequestBody::Patch {
                patch: get("command")?,
            })
        }
        (AgentKind::ClaudeCode, "Write") if has_only(input, &["file_path", "content"]) => {
            Some(RequestBody::FileEdit {
                path: get("file_path")?,
                before: None,
                after: get("content")?,
            })
        }
        (AgentKind::ClaudeCode, "Edit") => {
            let mut input = input.clone();
            // With replace_all the change reaches further than the text shows, so only the
            // default may go unmentioned.
            if input.get("replace_all") == Some(&Value::Bool(false)) {
                input.shift_remove("replace_all");
            }
            has_only(&input, &["file_path", "old_string", "new_string"]).then_some(())?;
            Some(RequestBody::FileEdit {
                path: get("file_path")?,
                before: Some(get("old_string")?),
                after: get("new_string")?,
            })
        }
        (AgentKind::ClaudeCode, "ExitPlanMode") => {
            let mut plan = get("plan")?;
            // `planFilePath` is only where Claude Code keeps this same text.
            let others = others(input, &["plan", "planFilePath"]);
            if !others.is_empty() {
                plan.push_str("\n\nAlso in this request:\n");
                plan.push_str(&others.join("\n"));
            }
            Some(RequestBody::Plan { plan })
        }
        // `metadata` is documented as analytics that is not shown to the user.
        (AgentKind::ClaudeCode, "AskUserQuestion")
            if has_only(input, &["questions", "metadata"]) =>
        {
            let questions = input.get("questions")?.as_array()?;
            let questions: Vec<_> = questions.iter().map(question).collect::<Option<_>>()?;
            let texts = questions.iter().map(|q| q.question.as_str());
            (!questions.is_empty() && all_differ(texts))
                .then_some(RequestBody::Questions { questions })
        }
        _ => None,
    }
}

fn has_only(input: &Map<String, Value>, known: &[&str]) -> bool {
    input.keys().all(|k| known.contains(&k.as_str()))
}

/// `key: value` for every field that is not in `known`.
fn others(input: &Map<String, Value>, known: &[&str]) -> Vec<String> {
    let others = input.iter().filter(|(k, _)| !known.contains(&k.as_str()));
    others.map(|(k, v)| line(k, v)).collect()
}

fn line(key: &str, value: &Value) -> String {
    match value {
        Value::String(text) => format!("{key}: {text}"),
        other => format!("{key}: {other}"),
    }
}

/// The agent's reason, then everything else that says how the command will run.
fn reason(input: &Map<String, Value>) -> Option<String> {
    let mut lines = vec![];
    let description = input.get("description");
    if let Some(Value::String(text)) = description {
        if !text.trim().is_empty() {
            lines.push(text.clone());
        }
    }
    for (key, value) in input {
        lines.push(match (key.as_str(), value) {
            ("command", _) | ("description", Value::String(_) | Value::Null) => continue,
            // Off is the default.
            ("run_in_background" | "dangerouslyDisableSandbox", Value::Bool(false)) => continue,
            ("run_in_background", Value::Bool(true)) => "Runs in the background.".into(),
            ("dangerouslyDisableSandbox", Value::Bool(true)) => "Runs outside the sandbox.".into(),
            ("sandbox_permissions", Value::String(wanted)) => {
                format!("Sandbox permission: {wanted}")
            }
            _ => line(key, value),
        });
    }
    (!lines.is_empty()).then(|| lines.join("\n"))
}

/// Compares what the user will see, so an answer always belongs to exactly one text.
fn all_differ<'a>(texts: impl Iterator<Item = &'a str>) -> bool {
    let mut seen = std::collections::HashSet::new();
    texts.map(reveal).all(|t| seen.insert(t))
}

/// None if anything in it is unknown, or if two options look the same.
fn question(value: &Value) -> Option<Question> {
    let known = ["question", "header", "options", "multiSelect"];
    has_only(value.as_object()?, &known).then_some(())?;
    let options = match value.get("options") {
        Some(options) => options
            .as_array()?
            .iter()
            .map(option)
            .collect::<Option<_>>()?,
        None => vec![],
    };
    let options: Vec<QuestionOption> = options;
    all_differ(options.iter().map(|o| o.label.as_str())).then_some(())?;
    Some(Question {
        question: text(value, "question")?,
        header: optional(value, "header")?,
        options,
        multi_select: match value.get("multiSelect") {
            None | Some(Value::Null) => false,
            Some(multi) => multi.as_bool()?,
        },
    })
}

fn option(value: &Value) -> Option<QuestionOption> {
    has_only(value.as_object()?, &["label", "description", "preview"]).then_some(())?;
    let details = [optional(value, "description")?, optional(value, "preview")?];
    let details: Vec<_> = details.into_iter().flatten().collect();
    Some(QuestionOption {
        label: text(value, "label")?,
        description: (!details.is_empty()).then(|| details.join("\n")),
    })
}

/// `Some(None)` if the field is missing, None if it is not text.
fn optional(value: &Value, key: &str) -> Option<Option<String>> {
    match value.get(key) {
        None | Some(Value::Null) => Some(None),
        Some(Value::String(text)) => Some(Some(text.clone())),
        Some(_) => None,
    }
}

/// What a session of this agent supports in general. `open` is filled in elsewhere.
pub fn session_capabilities(agent: AgentKind) -> Capabilities {
    let answers = matches!(agent, AgentKind::ClaudeCode | AgentKind::Codex);
    Capabilities {
        approve: answers,
        deny: answers,
        deny_with_note: answers,
        answer_questions: agent == AgentKind::ClaudeCode,
        open: false,
    }
}

impl Answerable {
    pub fn new(agent: AgentKind, tool: ToolCall) -> Self {
        let body = body_for(agent, &tool);
        Self {
            agent,
            shown: shown(&body),
            risks: crate::risk::assess(&body, &tool.input),
            tool,
            body,
        }
    }

    pub fn capabilities(&self) -> Capabilities {
        // The raw view of a malformed question or plan cannot be answered faithfully.
        let needs_input = matches!(self.tool.name.as_str(), "AskUserQuestion");
        let is_questions = matches!(self.body, RequestBody::Questions { .. });
        Capabilities {
            approve: !needs_input,
            deny: true,
            deny_with_note: true,
            answer_questions: is_questions,
            open: false,
        }
    }

    /// The exact JSON the hook must print. `Err` is a message for the user.
    pub fn stdout(&self, answer: &Answer) -> Result<Option<Value>, String> {
        let can = self.capabilities();
        let decision = match answer {
            Answer::AnswerInApp => return Ok(None),
            Answer::AllowOnce if can.approve => {
                let mut decision = json!({ "behavior": "allow" });
                // Claude Code only accepts a plan when its input is sent back. Codex rejects
                // every extra field.
                if self.agent == AgentKind::ClaudeCode && self.tool.name == "ExitPlanMode" {
                    decision["updatedInput"] = self.tool.input.clone();
                }
                decision
            }
            Answer::Deny { note } => {
                let note = note.as_deref().map(str::trim).filter(|n| !n.is_empty());
                json!({ "behavior": "deny", "message": note.unwrap_or(DEFAULT_DENY) })
            }
            Answer::Questions { answers } if can.answer_questions => {
                json!({ "behavior": "allow", "updatedInput": self.answered(answers)? })
            }
            _ => return Err("This agent cannot take that answer.".into()),
        };
        Ok(Some(json!({
            "hookSpecificOutput": {
                "hookEventName": "PermissionRequest",
                "decision": decision,
            }
        })))
    }

    /// Original questions plus an `answers` object, question text to answer text.
    fn answered(&self, given: &[QuestionAnswer]) -> Result<Value, String> {
        let RequestBody::Questions { questions } = &self.body else {
            return Err("This request has no questions.".into());
        };
        let mut answers = Map::new();
        for q in questions {
            // The UI saw the revealed text, so compare with that and send back the original.
            let found = given
                .iter()
                .find(|a| a.question == q.question || a.question == reveal(&q.question));
            let chosen: Vec<&str> = found
                .map(|a| a.answers.as_slice())
                .unwrap_or_default()
                .iter()
                .map(|a| original_label(q, a))
                .filter(|a| !a.trim().is_empty())
                .collect();
            if chosen.is_empty() {
                return Err(format!("Still to answer: {}", reveal(&q.question)));
            }
            if chosen.len() > 1 && !q.multi_select {
                return Err(format!("Pick one answer for: {}", reveal(&q.question)));
            }
            answers.insert(q.question.clone(), Value::String(chosen.join(", ")));
        }
        let known = |a: &QuestionAnswer| {
            questions
                .iter()
                .any(|q| a.question == q.question || a.question == reveal(&q.question))
        };
        if !given.iter().all(known) {
            return Err("That answer belongs to another question.".into());
        }
        let mut input = self.tool.input.clone();
        input["answers"] = Value::Object(answers);
        Ok(input)
    }
}

fn original_label<'a>(question: &'a Question, given: &'a str) -> &'a str {
    question
        .options
        .iter()
        .map(|o| o.label.as_str())
        .find(|label| *label == given || reveal(label) == given)
        .unwrap_or(given)
}

/// Copy of the body with hidden characters made visible. Nothing is shortened.
pub fn shown(body: &RequestBody) -> RequestBody {
    let show = |s: &String| reveal(s).into_owned();
    let maybe = |s: &Option<String>| s.as_ref().map(show);
    match body {
        RequestBody::Command { command, reason } => RequestBody::Command {
            command: show(command),
            reason: maybe(reason),
        },
        RequestBody::FileEdit {
            path,
            before,
            after,
        } => RequestBody::FileEdit {
            path: show(path),
            before: maybe(before),
            after: show(after),
        },
        RequestBody::Patch { patch } => RequestBody::Patch { patch: show(patch) },
        RequestBody::Plan { plan } => RequestBody::Plan { plan: show(plan) },
        RequestBody::Questions { questions } => RequestBody::Questions {
            questions: questions
                .iter()
                .map(|q| Question {
                    question: show(&q.question),
                    header: maybe(&q.header),
                    options: q
                        .options
                        .iter()
                        .map(|o| QuestionOption {
                            label: show(&o.label),
                            description: maybe(&o.description),
                        })
                        .collect(),
                    multi_select: q.multi_select,
                })
                .collect(),
        },
        RequestBody::Tool { tool, input } => RequestBody::Tool {
            tool: show(tool),
            input: show(input),
        },
        RequestBody::Notice { message } => RequestBody::Notice {
            message: show(message),
        },
    }
}

#[cfg(test)]
#[path = "adapters_tests.rs"]
mod tests;
