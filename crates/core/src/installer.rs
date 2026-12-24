//! Adds our hook to each agent's settings and takes it out again.
//!
//! Only hook entries that run `agentwidget-hook` are ours. Everything else in the file stays
//! as it is, in the same order.

use crate::{
    error,
    files::{resolve, write_atomic, write_atomic_as},
};
use aw_platform::stable_hash;
use aw_protocol::{AgentKind, AgentSetup, ConnectionStatus, ErrorCode, SetupPreview, UiError};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::{
    ffi::OsString,
    fs, io,
    path::{Path, PathBuf},
    sync::Mutex,
};

pub const HELPER_NAME: &str = "agentwidget-hook";
/// Agents we can set up. Cursor is missing on purpose: its hook format could not be checked
/// against official documentation.
pub const AGENTS: [AgentKind; 4] = [
    AgentKind::ClaudeCode,
    AgentKind::Codex,
    AgentKind::GeminiCli,
    AgentKind::CopilotCli,
];
const BACKUP_SUFFIX: &str = ".agentwidget-backup";
/// Seconds. Must be longer than the hold times in `state`, so the app always lets go first.
const ASK_TIMEOUT: u64 = 600;
const CODEX_ASK_TIMEOUT: u64 = 90;
const STATUS_TIMEOUT: u64 = 5;
/// Codex allows at most 3 s for these.
const CODEX_END_TIMEOUT: u64 = 3;
/// Codex hides its own prompt while our hook runs, so say where to look.
const CODEX_WAITING: &str = "Waiting for AgentWidget. Answer on the pet, or here in 60 seconds.";

/// Where to look. Tests point this at a temporary folder.
#[derive(Debug, Clone)]
pub struct Environment {
    pub home: PathBuf,
    /// Folders to search for agent programs.
    pub path: Vec<PathBuf>,
    pub claude_config_dir: Option<PathBuf>,
    pub codex_home: Option<PathBuf>,
    pub copilot_home: Option<PathBuf>,
    pub windows: bool,
}

impl Environment {
    pub fn from_system() -> Option<Self> {
        let home = aw_platform::paths::user_home()?;
        let dir = |name| {
            std::env::var_os(name)
                .filter(|v: &OsString| !v.is_empty())
                .map(PathBuf::from)
        };
        let mut path: Vec<PathBuf> = std::env::var_os("PATH")
            .map(|p| std::env::split_paths(&p).collect())
            .unwrap_or_default();
        // Apps opened from the Finder or Start menu do not get the shell's PATH.
        path.extend(
            [".local/bin", ".npm-global/bin", ".bun/bin", ".volta/bin"].map(|d| home.join(d)),
        );
        path.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
        Some(Self {
            path,
            claude_config_dir: dir("CLAUDE_CONFIG_DIR"),
            codex_home: dir("CODEX_HOME"),
            copilot_home: dir("COPILOT_HOME"),
            home,
            windows: cfg!(windows),
        })
    }
}

pub struct Installer {
    env: Environment,
    helper: PathBuf,
    writing: Mutex<()>,
}

/// A settings file as read from disk.
struct Config {
    path: PathBuf,
    /// None when there is no file yet.
    text: Option<String>,
    root: Map<String, Value>,
}

impl Installer {
    pub fn new(env: Environment, helper: PathBuf) -> Self {
        Self {
            env,
            helper,
            writing: Mutex::new(()),
        }
    }

    pub fn detect(&self) -> Vec<AgentSetup> {
        AGENTS.iter().map(|a| self.setup(*a)).collect()
    }

    pub fn preview_connect(&self, agent: AgentKind) -> Result<SetupPreview, UiError> {
        let config = self.read(agent)?;
        let after = self.connected(agent, &config)?;
        Ok(preview(agent, &config, Some(after)))
    }

    pub fn preview_disconnect(&self, agent: AgentKind) -> Result<SetupPreview, UiError> {
        let config = self.read(agent)?;
        let after = self.disconnected(agent, &config)?;
        Ok(preview(agent, &config, after))
    }

    pub fn connect(&self, agent: AgentKind, preview_hash: &str) -> Result<AgentSetup, UiError> {
        let helper = self.helper.to_string_lossy();
        if helper.contains("/AppTranslocation/") {
            // macOS runs a downloaded app from a random folder until it is moved.
            return Err(error(
                ErrorCode::Io,
                "Move AgentWidget to your Applications folder and open it again first.",
            ));
        }
        let _writing = self.lock();
        let config = self.read(agent)?;
        let after = self.connected(agent, &config)?;
        if config.text.as_ref() != Some(&after) {
            check_hash(&config, preview_hash)?;
            // Keep the copy from before our first change, not one that contains our entries.
            if !has_ours(&config.root) {
                back_up(&config)?;
            }
            self.save(&config, Some(&after))?;
        }
        Ok(self.setup(agent))
    }

    pub fn disconnect(&self, agent: AgentKind, preview_hash: &str) -> Result<AgentSetup, UiError> {
        let _writing = self.lock();
        let config = self.read(agent)?;
        let after = self.disconnected(agent, &config)?;
        if config.text != after {
            check_hash(&config, preview_hash)?;
            self.save(&config, after.as_deref())?;
        }
        Ok(self.setup(agent))
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, ()> {
        self.writing.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn save(&self, config: &Config, after: Option<&str>) -> Result<(), UiError> {
        // The agent itself also writes this file, so look again right before replacing it.
        if read_text(&config.path)? != config.text {
            return Err(changed());
        }
        match after {
            Some(text) => write_atomic(&config.path, text.as_bytes()),
            None => resolve(&config.path).and_then(fs::remove_file),
        }
        .map_err(|e| io_error(&config.path, &e))
    }

    // ---- where things are ------------------------------------------------

    fn config_dir(&self, agent: AgentKind) -> Option<PathBuf> {
        let (custom, default) = match agent {
            AgentKind::ClaudeCode => (&self.env.claude_config_dir, ".claude"),
            AgentKind::Codex => (&self.env.codex_home, ".codex"),
            AgentKind::GeminiCli => (&None, ".gemini"),
            AgentKind::CopilotCli => (&self.env.copilot_home, ".copilot"),
            _ => return None,
        };
        Some(
            custom
                .clone()
                .unwrap_or_else(|| self.env.home.join(default)),
        )
    }

    fn config_path(&self, agent: AgentKind) -> Result<PathBuf, UiError> {
        let file = match agent {
            AgentKind::Codex => "hooks.json",
            // Copilot reads every file in this folder, so we use one of our own.
            AgentKind::CopilotCli => "hooks/agentwidget.json",
            _ => "settings.json",
        };
        self.config_dir(agent).map(|d| d.join(file)).ok_or_else(|| {
            error(
                ErrorCode::NotSupported,
                "AgentWidget cannot set up this agent.",
            )
        })
    }

    fn is_installed(&self, agent: AgentKind) -> bool {
        let program = match agent {
            AgentKind::ClaudeCode => "claude",
            AgentKind::Codex => "codex",
            AgentKind::GeminiCli => "gemini",
            AgentKind::CopilotCli => "copilot",
            _ => return false,
        };
        let extensions: &[&str] = if self.env.windows {
            &[".exe", ".cmd", ".bat", ".ps1"]
        } else {
            &[""]
        };
        self.config_dir(agent).is_some_and(|d| d.is_dir())
            || self.env.path.iter().any(|dir| {
                extensions
                    .iter()
                    .any(|e| dir.join(format!("{program}{e}")).is_file())
            })
    }

    fn setup(&self, agent: AgentKind) -> AgentSetup {
        let (mut status, mut next_step) = (ConnectionStatus::NotInstalled, None);
        if self.is_installed(agent) {
            match self.read(agent) {
                Ok(config) => {
                    status = self.status(agent, &config.root);
                    if status == ConnectionStatus::Connected {
                        next_step = self.next_step(agent, &config.root);
                    }
                }
                Err(e) => {
                    status = ConnectionStatus::NotConnected;
                    next_step = Some(e.message);
                }
            }
        }
        AgentSetup {
            agent,
            status,
            config_path: self
                .config_path(agent)
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default(),
            next_step,
            can_answer: matches!(agent, AgentKind::ClaudeCode | AgentKind::Codex),
        }
    }

    fn status(&self, agent: AgentKind, root: &Map<String, Value>) -> ConnectionStatus {
        if !has_ours(root) {
            return ConnectionStatus::NotConnected;
        }
        match self.connect_root(agent, root) {
            Some(expected) if expected == *root => ConnectionStatus::Connected,
            _ => ConnectionStatus::NeedsRepair,
        }
    }

    fn next_step(&self, agent: AgentKind, root: &Map<String, Value>) -> Option<String> {
        let step = match agent {
            AgentKind::ClaudeCode if root.get("disableAllHooks") == Some(&Value::Bool(true)) => {
                "Hooks are turned off in Claude Code. Remove \"disableAllHooks\" from this file."
            }
            AgentKind::Codex => {
                "In Codex, run /hooks, review the AgentWidget hooks and trust them. \
                 Codex skips them until you do."
            }
            AgentKind::CopilotCli => "Restart any open Copilot CLI sessions.",
            _ => return None,
        };
        Some(step.to_owned())
    }

    // ---- reading and editing ---------------------------------------------

    fn read(&self, agent: AgentKind) -> Result<Config, UiError> {
        let path = self.config_path(agent)?;
        let text = read_text(&path)?;
        let root = parse(text.as_deref().unwrap_or_default()).map_err(|e| {
            invalid(
                &path,
                &format!(
                    "is not plain JSON (line {}, column {})",
                    e.line(),
                    e.column()
                ),
            )
        })?;
        if let Some(problem) = text.as_deref().and_then(|t| lossy(t, &root)) {
            return Err(invalid(&path, problem));
        }
        Ok(Config { path, text, root })
    }

    fn connected(&self, agent: AgentKind, config: &Config) -> Result<String, UiError> {
        let root = self
            .connect_root(agent, &config.root)
            .ok_or_else(|| invalid(&config.path, "has a \"hooks\" section we do not understand"))?;
        if root == config.root {
            if let Some(text) = &config.text {
                return Ok(text.clone());
            }
        }
        Ok(format_like(config.text.as_deref(), &root))
    }

    /// None if `hooks` has an unexpected shape. Returns an equal map if all is in place.
    fn connect_root(
        &self,
        agent: AgentKind,
        root: &Map<String, Value>,
    ) -> Option<Map<String, Value>> {
        let wanted = self.entries(agent);
        let in_place = wanted
            .iter()
            .all(|(event, entry)| ours_in(root, event).eq([entry]));
        let count: usize = root
            .get("hooks")
            .and_then(Value::as_object)
            .map_or(0, |hooks| {
                hooks.keys().map(|e| ours_in(root, e).count()).sum()
            });
        if in_place && count == wanted.len() {
            return Some(root.clone());
        }
        let mut root = remove_ours(root, None);
        if agent == AgentKind::CopilotCli && !root.contains_key("version") {
            root.insert("version".into(), json!(1));
        }
        let hooks = root.entry("hooks").or_insert_with(|| json!({}));
        let hooks = hooks.as_object_mut()?;
        for (event, entry) in wanted {
            let list = hooks.entry(event).or_insert_with(|| json!([]));
            let list = list.as_array_mut()?;
            list.push(match agent {
                AgentKind::CopilotCli => entry,
                _ => json!({ "hooks": [entry] }),
            });
        }
        Some(root)
    }

    /// None means the file should be deleted, because we made it and nothing else is in it.
    fn disconnected(&self, agent: AgentKind, config: &Config) -> Result<Option<String>, UiError> {
        if !has_ours(&config.root) {
            return Ok(config.text.clone());
        }
        // The backup tells us which empty parts the user already had.
        let backup = read_text(&backup_path(&config.path))?;
        let before = backup.as_deref().and_then(|t| parse(t).ok());
        let mut root = remove_ours(&config.root, before.as_ref());
        if agent == AgentKind::CopilotCli && before.is_some_and(|b| !b.contains_key("version")) {
            root.shift_remove("version");
        }
        let only_ours = root.is_empty() || root.keys().eq(["version"]);
        if only_ours && backup.is_none() {
            return Ok(None);
        }
        Ok(Some(format_like(config.text.as_deref(), &root)))
    }

    /// Our hook for each event of an agent.
    fn entries(&self, agent: AgentKind) -> Vec<(&'static str, Value)> {
        let events: &[&str] = match agent {
            AgentKind::ClaudeCode => &[
                "SessionStart",
                "UserPromptSubmit",
                "PreToolUse",
                "PermissionRequest",
                "PostToolUse",
                "PostToolUseFailure",
                "Notification",
                "SubagentStart",
                "SubagentStop",
                "Stop",
                "StopFailure",
                "Interrupt",
                "SessionEnd",
            ],
            AgentKind::Codex => &[
                "SessionStart",
                "UserPromptSubmit",
                "PreToolUse",
                "PermissionRequest",
                "PostToolUse",
                "SubagentStart",
                "SubagentStop",
                "Stop",
                "Interrupt",
                "SessionEnd",
            ],
            AgentKind::GeminiCli => &[
                "SessionStart",
                "BeforeAgent",
                "BeforeTool",
                "AfterTool",
                "Notification",
                "AfterAgent",
                "SessionEnd",
            ],
            // No PreToolUse: Copilot denies the tool if that hook cannot run, for example
            // after AgentWidget was deleted. No PermissionRequest: it fires for every tool,
            // before Copilot knows whether it will ask.
            AgentKind::CopilotCli => &[
                "SessionStart",
                "UserPromptSubmit",
                "PostToolUse",
                "PostToolUseFailure",
                "Notification",
                "SubagentStop",
                "Stop",
                "ErrorOccurred",
                "SessionEnd",
            ],
            _ => &[],
        };
        events
            .iter()
            .map(|event| (*event, self.entry(agent, event)))
            .collect()
    }

    fn entry(&self, agent: AgentKind, event: &str) -> Value {
        let helper = self.helper.to_string_lossy();
        let kind = serde_json::to_value(agent).expect("agent kinds are strings");
        let kind = kind.as_str().expect("agent kinds are strings");
        let args = ["hook", "--agent", kind];
        let timeout = match (agent, event) {
            (AgentKind::Codex, "PermissionRequest") => CODEX_ASK_TIMEOUT,
            (_, "PermissionRequest") => ASK_TIMEOUT,
            (AgentKind::Codex, "Interrupt" | "SessionEnd") => CODEX_END_TIMEOUT,
            _ => STATUS_TIMEOUT,
        };
        let line = |program: String| format!("{program} {}", args.join(" "));
        let mut entry = match (agent, self.env.windows) {
            // Started directly, without a shell, so spaces need no care. `continue` matters
            // where a failing hook could otherwise block the tool.
            (AgentKind::ClaudeCode, true) => json!({
                "type": "command", "command": helper, "args": args,
                "timeout": timeout, "onFailure": "continue",
            }),
            (AgentKind::CopilotCli, _) => json!({
                "type": "command", "exec": helper, "args": args, "timeoutSec": timeout,
            }),
            // Codex runs hooks through cmd.exe.
            (AgentKind::Codex, true) => json!({
                "type": "command", "command": line(format!("\"{helper}\"")), "timeout": timeout,
            }),
            // Gemini runs hooks through PowerShell on Windows and counts in milliseconds.
            (AgentKind::GeminiCli, windows) => json!({
                "type": "command", "name": "AgentWidget",
                "command": line(if windows {
                    format!("& '{}'", helper.replace('\'', "''"))
                } else {
                    sh_quote(&helper)
                }),
                "timeout": timeout * 1000,
            }),
            _ => json!({
                "type": "command", "command": line(sh_quote(&helper)), "timeout": timeout,
            }),
        };
        if agent == AgentKind::Codex && event == "PermissionRequest" {
            entry["statusMessage"] = json!(CODEX_WAITING);
        }
        entry
    }
}

/// Single quotes keep every character in POSIX shells, and in fish too.
fn sh_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', r"'\''"))
}

/// Does this handler run our helper, from whatever folder?
fn is_ours(handler: &Value) -> bool {
    let command = ["command", "exec"]
        .iter()
        .find_map(|k| handler.get(k)?.as_str())
        .unwrap_or("");
    let Some(at) = command.rfind(HELPER_NAME) else {
        return false;
    };
    let rest = command[at + HELPER_NAME.len()..].trim_start_matches(".exe");
    let in_args = handler
        .get("args")
        .and_then(Value::as_array)
        .is_some_and(|args| args.first() == Some(&json!("hook")));
    // Exec form: the command is only a path. Shell form: arguments follow the quote.
    (rest.is_empty() && in_args)
        || rest
            .trim_start_matches(['"', '\''])
            .starts_with(" hook --agent ")
}

/// Our handlers for one event, whether nested in groups or directly in the list.
fn ours_in<'a>(root: &'a Map<String, Value>, event: &str) -> impl Iterator<Item = &'a Value> {
    root.get("hooks")
        .and_then(|h| h.get(event))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .flat_map(|item| match item.get("hooks").and_then(Value::as_array) {
            Some(handlers) => handlers.iter().collect::<Vec<_>>(),
            None => vec![item],
        })
        .filter(|h| is_ours(h))
}

fn has_ours(root: &Map<String, Value>) -> bool {
    root.get("hooks")
        .and_then(Value::as_object)
        .is_some_and(|hooks| hooks.keys().any(|e| ours_in(root, e).next().is_some()))
}

/// Takes our handlers out, then the groups, lists and sections they leave empty, except
/// empty ones that `before` shows the user already had.
fn remove_ours(
    root: &Map<String, Value>,
    before: Option<&Map<String, Value>>,
) -> Map<String, Value> {
    let mut root = root.clone();
    let had = |event: Option<&str>| {
        let hooks = before.and_then(|b| b.get("hooks"));
        match event {
            None => hooks.is_some(),
            Some(event) => hooks.and_then(|h| h.get(event)).is_some(),
        }
    };
    let Some(hooks) = root.get_mut("hooks").and_then(Value::as_object_mut) else {
        return root;
    };
    let mut emptied = false;
    hooks.retain(|event, list| {
        let Some(list) = list.as_array_mut() else {
            return true;
        };
        let mut removed = false;
        list.retain_mut(|item| {
            if is_ours(item) {
                removed = true;
                return false;
            }
            let Some(handlers) = item.get_mut("hooks").and_then(Value::as_array_mut) else {
                return true;
            };
            let count = handlers.len();
            handlers.retain(|h| !is_ours(h));
            let touched = handlers.len() != count;
            removed |= touched;
            !(touched && handlers.is_empty())
        });
        let drop = removed && list.is_empty() && !had(Some(event));
        emptied |= drop;
        !drop
    });
    if emptied && hooks.is_empty() && !had(None) {
        root.shift_remove("hooks");
    }
    root
}

fn preview(agent: AgentKind, config: &Config, after: Option<String>) -> SetupPreview {
    SetupPreview {
        agent,
        config_path: config.path.to_string_lossy().into_owned(),
        before: config.text.clone().unwrap_or_default(),
        after: after.unwrap_or_default(),
        preview_hash: hash(config),
    }
}

fn hash(config: &Config) -> String {
    match &config.text {
        Some(text) => stable_hash(text.as_bytes()),
        None => "no-file".into(),
    }
}

fn check_hash(config: &Config, expected: &str) -> Result<(), UiError> {
    if hash(config) == expected {
        Ok(())
    } else {
        Err(changed())
    }
}

fn changed() -> UiError {
    error(
        ErrorCode::ConfigChanged,
        "The settings file changed in the meantime. Review the change again.",
    )
}

fn invalid(path: &Path, problem: &str) -> UiError {
    error(
        ErrorCode::ConfigInvalid,
        format!("{} {problem}, so it was left alone.", path.display()),
    )
}

fn io_error(path: &Path, e: &io::Error) -> UiError {
    error(ErrorCode::Io, format!("{}: {e}", path.display()))
}

fn read_text(path: &Path) -> Result<Option<String>, UiError> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) if e.kind() == io::ErrorKind::InvalidData => Err(invalid(path, "is not text")),
        Err(e) => Err(io_error(path, &e)),
    }
}

/// An empty file means the same as `{}`, and Windows editors may add a byte order mark.
fn parse(text: &str) -> serde_json::Result<Map<String, Value>> {
    match text.trim_start_matches('\u{feff}') {
        t if t.trim().is_empty() => Ok(Map::new()),
        t => serde_json::from_str(t),
    }
}

/// What would get lost by reading and writing this valid JSON, if anything.
fn lossy(text: &str, root: &Map<String, Value>) -> Option<&'static str> {
    let (mut keys, mut quoted, mut escaped) = (0, false, false);
    let mut numbers = vec![];
    let mut number = String::new();
    for c in text.chars() {
        if quoted {
            quoted = escaped || c != '"';
            escaped = !escaped && c == '\\';
        } else if c.is_ascii_digit()
            || c == '-'
            || (!number.is_empty() && matches!(c, '.' | 'e' | 'E' | '+'))
        {
            number.push(c);
        } else {
            if !number.is_empty() {
                numbers.push(std::mem::take(&mut number));
            }
            quoted = c == '"';
            // Outside of text, a colon always follows a key.
            keys += usize::from(c == ':');
        }
    }
    if keys != count_keys(root.values()) + root.len() {
        return Some("has the same key twice in one place");
    }
    let is_kept = |n: &String| {
        let parsed: serde_json::Result<serde_json::Number> = serde_json::from_str(n);
        parsed.is_ok_and(|parsed| decimal(&parsed.to_string()) == decimal(n))
    };
    (!numbers.iter().all(is_kept)).then_some("has a number with more digits than we can keep")
}

fn count_keys<'a>(values: impl Iterator<Item = &'a Value>) -> usize {
    values
        .map(|v| match v {
            Value::Object(map) => map.len() + count_keys(map.values()),
            Value::Array(list) => count_keys(list.iter()),
            _ => 0,
        })
        .sum()
}

/// (negative, digits without outer zeros, exponent), so `1e2` equals `100.0`.
fn decimal(number: &str) -> (bool, String, i64) {
    let (mantissa, exponent) = number.split_once(['e', 'E']).unwrap_or((number, "0"));
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let digits = format!("{}{fraction}", whole.trim_start_matches('-'));
    let digits = digits.trim_start_matches('0');
    let short = digits.trim_end_matches('0');
    if short.is_empty() {
        return (false, String::new(), 0);
    }
    let exponent: i64 = exponent.parse().unwrap_or(i64::MAX / 2);
    let shift = (digits.len() - short.len()) as i64 - fraction.len() as i64;
    (mantissa.starts_with('-'), short.into(), exponent + shift)
}

fn backup_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_owned();
    name.push(BACKUP_SUFFIX);
    path.with_file_name(name)
}

fn back_up(config: &Config) -> Result<(), UiError> {
    let backup = backup_path(&config.path);
    let Some(text) = &config.text else {
        // An old copy would be mistaken for the state before this change. It may be the user's
        // last copy though, so move it instead of deleting it.
        let mut old = backup.clone().into_os_string();
        old.push(".old");
        return match fs::rename(&backup, old) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(io_error(&backup, &e)),
            _ => Ok(()),
        };
    };
    // Settings can hold keys, so the copy must be as private as the original.
    fs::metadata(&config.path)
        .and_then(|m| write_atomic_as(&backup, text.as_bytes(), Some(m.permissions())))
        .map_err(|e| io_error(&backup, &e))
}

/// Writes JSON with the indentation and final line break of the original.
fn format_like(original: Option<&str>, root: &Map<String, Value>) -> String {
    let original = original.unwrap_or("\n");
    let indent: String = original
        .lines()
        .find(|l| l.starts_with([' ', '\t']) && !l.trim().is_empty())
        .map(|l| l.chars().take_while(|c| matches!(c, ' ' | '\t')).collect())
        .unwrap_or_else(|| "  ".to_owned());
    let mut out = vec![];
    let formatter = serde_json::ser::PrettyFormatter::with_indent(indent.as_bytes());
    root.serialize(&mut serde_json::Serializer::with_formatter(
        &mut out, formatter,
    ))
    .expect("writing JSON to memory cannot fail");
    if original.ends_with('\n') || original.trim().is_empty() {
        out.push(b'\n');
    }
    String::from_utf8(out).expect("serde_json writes UTF-8")
}

#[cfg(test)]
#[path = "installer_tests.rs"]
mod tests;
