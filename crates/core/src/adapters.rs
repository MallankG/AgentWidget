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
    let label = match kind {
        "rate_limit" => "Rate limit reached",
        "authentication_failed" | "oauth_org_not_allowed" | "cloud_credential_error" => {
            "Sign-in failed"
        }
        "billing_error" | "account_on_hold" => "Billing problem",
        "server_error" => "Server error",
        "max_output_tokens" => "Reply was too long",
        "unknown" | "" => "Turn failed",
        other => return one_line(&format!("Error: {}", other.replace('_', " ")), STEP_CHARS),
    };
    label.to_owned()
}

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

fn known_body(agent: AgentKind, tool: &ToolCall) -> Option<RequestBody> {
    let input = tool.input.as_object()?;
    let get = |key: &str| input.get(key).and_then(Value::as_str).map(str::to_owned);
    let is_on = |key: &str| input.get(key) == Some(&Value::Bool(true));
    match (agent, tool.name.as_str()) {
        (_, "Bash") | (AgentKind::ClaudeCode, "PowerShell") => {
            let mut reason = get("description").filter(|r| !r.trim().is_empty());
            let mut add = |note: &str| {
                reason = Some(match reason.take() {
                    Some(r) => format!("{r}\n{note}"),
                    None => note.to_owned(),
                });
            };
            if is_on("dangerouslyDisableSandbox") {
                add("Runs outside the sandbox.");
            }
            if let Some(wanted) = get("sandbox_permissions") {
                add(&format!("Sandbox permission: {wanted}"));
            }
            Some(RequestBody::Command {
                command: get("command")?,
                reason,
            })
        }
        (AgentKind::Codex, "apply_patch") => Some(RequestBody::Patch {
            patch: get("command")?,
        }),
        (AgentKind::ClaudeCode, "Write") => Some(RequestBody::FileEdit {
            path: get("file_path")?,
            before: None,
            after: get("content")?,
        }),
        // With replace_all the change reaches further than the text shows, so show it raw.
        (AgentKind::ClaudeCode, "Edit") if !is_on("replace_all") => Some(RequestBody::FileEdit {
            path: get("file_path")?,
            before: Some(get("old_string")?),
            after: get("new_string")?,
        }),
        (AgentKind::ClaudeCode, "ExitPlanMode") => Some(RequestBody::Plan { plan: get("plan")? }),
        (AgentKind::ClaudeCode, "AskUserQuestion") => {
            let questions = input.get("questions")?.as_array()?;
            let questions: Option<Vec<_>> = questions.iter().map(question).collect();
            questions
                .filter(|q| !q.is_empty())
                .map(|questions| RequestBody::Questions { questions })
        }
        _ => None,
    }
}

fn question(value: &Value) -> Option<Question> {
    let options = match value.get("options") {
        Some(options) => options
            .as_array()?
            .iter()
            .map(|o| {
                Some(QuestionOption {
                    label: text(o, "label")?,
                    description: text(o, "description"),
                })
            })
            .collect::<Option<Vec<_>>>()?,
        None => vec![],
    };
    Some(Question {
        question: text(value, "question")?,
        header: text(value, "header"),
        options,
        multi_select: value.get("multiSelect") == Some(&Value::Bool(true)),
    })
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
            tool,
            shown: shown(&body),
            risks: crate::risk::assess(&body),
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
