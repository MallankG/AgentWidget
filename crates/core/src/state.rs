//! Sessions, the request queue and their timers. No I/O and no clock of its own: every call
//! that depends on time takes `now`.

use crate::{
    adapters::{self, Answerable, Phase, ToolCall, Update},
    error,
    text::{file_name, one_line, reveal},
};
use aw_protocol::{
    AgentKind, Answer, Capabilities, ErrorCode, Origin, Request, RequestBody, Session,
    SessionState, Snapshot, UiError, WebSession, WebState,
};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use tokio::sync::oneshot;

/// How long a request may wait for the user, in ms. Each is below the hook timeout set by the
/// installer, so we always let go before the agent gives up on the helper.
#[derive(Debug, Clone, Copy)]
pub struct HoldTimes {
    /// Claude Code keeps its own prompt usable while we wait.
    pub claude_code: u64,
    /// Codex shows no prompt at all while our hook runs, so give it back soon.
    pub codex: u64,
}

impl Default for HoldTimes {
    fn default() -> Self {
        Self {
            claude_code: 540_000,
            codex: 60_000,
        }
    }
}

impl HoldTimes {
    fn of(&self, agent: AgentKind) -> u64 {
        match agent {
            AgentKind::Codex => self.codex,
            _ => self.claude_code,
        }
    }
}

pub const DONE_MS: u64 = 60_000;
pub const SILENT_MS: u64 = 600_000;
/// Sessions whose process we never learned cannot be checked, so they expire.
pub const UNTRACKED_MS: u64 = 1_800_000;
/// Hooks run side by side, so one can arrive just after the session ended.
const ENDED_MS: u64 = 60_000;
const MAX_CALLS: usize = 64;
const MAX_WEB_SESSIONS: usize = 200;
const TITLE_CHARS: usize = 80;

/// Carries the hook's stdout back to its connection. `None` prints nothing.
pub type Reply = oneshot::Sender<Option<Value>>;

/// One hook message, read and checked before the store is locked.
pub struct Hook {
    pub agent: AgentKind,
    pub update: Update,
    pub answerable: Option<Answerable>,
    pub origin: Origin,
    pub sent_at: u64,
    pub is_test: bool,
    /// The platform can bring this session's app forward.
    pub can_open: bool,
}

impl Hook {
    pub fn read(
        agent: AgentKind,
        event: &Value,
        origin: Origin,
        sent_at: u64,
        is_test: bool,
        can_open: bool,
    ) -> Option<Self> {
        let update = adapters::read_event(agent, event)?;
        let answerable = match (&update.phase, &update.tool) {
            (Phase::Ask, Some(tool)) => Some(Answerable::new(agent, tool.clone())),
            _ => None,
        };
        Some(Self {
            agent,
            update,
            answerable,
            origin,
            sent_at,
            is_test,
            can_open,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Base {
    Idle,
    Working,
    Done { at: u64 },
    Error,
}

/// The agent shows its own prompt and we cannot see the answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Native {
    /// The user chose the app, so do not nag with a notice about the same prompt.
    Chosen,
    /// Held back by Do Not Disturb, mute or pause, or we ran out of time.
    LetGo,
}

/// What the running programs say about a session whose own process is unknown.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Presence {
    /// The agent runs in the session's folder.
    Here,
    /// The agent runs, but only in other folders.
    Elsewhere,
    /// The agent runs, in a folder we cannot compare.
    Somewhere,
    Nowhere,
}

struct Local {
    agent: AgentKind,
    title: String,
    /// Where the main agent is now, for display.
    cwd: Option<String>,
    /// Where it was started, exactly as the agent wrote it.
    folder: Option<String>,
    base: Base,
    step: Option<String>,
    started_at: u64,
    turn_started_at: Option<u64>,
    last_activity_at: u64,
    last_sent_at: u64,
    origin: Origin,
    /// The agent was once seen running in the session's folder.
    seen_here: bool,
    /// Checks in a row that found no agent for this session.
    missed: u8,
    can_open: bool,
    native: Option<Native>,
    /// Started and not yet finished tool calls, oldest first. Permission requests carry no call
    /// id, so this is where they get one.
    calls: Vec<Call>,
    is_test: bool,
}

struct Call {
    tool: ToolCall,
    subagent: Option<String>,
    /// A permission request was matched to this call.
    claimed: bool,
}

struct Pending {
    request: Request,
    subagent: Option<String>,
    call_id: Option<String>,
    /// None for notices.
    answer: Option<(Answerable, Reply)>,
}

#[derive(Default)]
pub struct Store {
    sessions: BTreeMap<String, Local>,
    /// Oldest first.
    requests: Vec<Pending>,
    /// Browser connections and their tabs.
    web: BTreeMap<u64, Vec<WebSession>>,
    web_seen: HashSet<(u64, i64, u64)>,
    ended: HashMap<String, u64>,
    do_not_disturb: bool,
    paused: bool,
    muted: Vec<AgentKind>,
    hold: HoldTimes,
    revision: u64,
}

pub enum OpenTarget {
    Tab { connection: u64, tab_id: i64 },
    App(Origin),
}

fn gone() -> UiError {
    error(
        ErrorCode::RequestGone,
        "This request was already answered or withdrawn.",
    )
}

pub fn is_web(agent: AgentKind) -> bool {
    matches!(
        agent,
        AgentKind::ChatgptWeb | AgentKind::ClaudeWeb | AgentKind::GeminiWeb
    )
}

fn agent_key(agent: AgentKind) -> &'static str {
    match agent {
        AgentKind::ClaudeCode => "claude-code",
        AgentKind::Codex => "codex",
        AgentKind::GeminiCli => "gemini-cli",
        AgentKind::CopilotCli => "copilot-cli",
        AgentKind::Cursor => "cursor",
        AgentKind::ChatgptWeb => "chatgpt-web",
        AgentKind::ClaudeWeb => "claude-web",
        AgentKind::GeminiWeb => "gemini-web",
    }
}

impl Store {
    /// `now` also seeds the revision, so it keeps rising across restarts of the app.
    pub fn new(now: u64, hold: HoldTimes) -> Self {
        Self {
            revision: now,
            hold,
            ..Self::default()
        }
    }

    // ---- hooks -----------------------------------------------------------

    /// Applies one event. Returns the id of a request that now waits for the user; otherwise
    /// `reply` has been answered with "print nothing".
    pub fn hook(&mut self, now: u64, hook: Hook, reply: Option<Reply>) -> Option<String> {
        if hook.is_test && hook.answerable.is_none() {
            return None;
        }
        let id = reveal(&hook.update.session);
        let id = format!("{}:{id}", agent_key(hook.agent));
        let is_opening = matches!(hook.update.phase, Phase::Start | Phase::Prompt);
        if hook.update.phase == Phase::End && hook.update.subagent.is_none() {
            self.end_session(now, &id);
            return None;
        }
        if is_opening {
            self.ended.remove(&id);
        } else if self.ended.contains_key(&id) && hook.answerable.is_none() {
            return None;
        }

        let is_new = !self.sessions.contains_key(&id);
        // Never trust a time from the future: it would freeze the session.
        let sent_at = hook.sent_at.min(now);
        let session = self
            .sessions
            .entry(id.clone())
            .or_insert_with(|| Local::new(now, &hook));
        let is_late = sent_at < session.last_sent_at;
        session.last_sent_at = session.last_sent_at.max(sent_at);
        session.last_activity_at = now;
        if hook.origin.agent_pid.is_some() || session.origin.agent_pid.is_none() {
            session.origin = hook.origin.clone();
            session.can_open = hook.can_open;
        }
        let update = hook.update;
        if let Some(cwd) = &update.cwd {
            session.moved_to(cwd, &update, is_late);
        }
        let cwd = update.cwd.as_deref().map(|c| reveal(c).into_owned());
        if update.phase == Phase::ToolEnd {
            if let Some(tool) = &update.tool {
                self.tool_went_ahead(&id, &update.subagent, tool);
            }
            self.native_prompt_over(&id);
        }
        if let (Phase::ToolStart, Some(tool)) = (&update.phase, &update.tool) {
            self.local(&id).start_call(tool, &update.subagent);
        }
        if !is_late || is_new {
            match &update.subagent {
                None => self.main_event(now, &id, &update, is_new),
                Some(subagent) => {
                    if update.phase == Phase::SubagentEnd {
                        self.withdraw(|p| {
                            p.request.session_id == id && p.subagent.as_ref() == Some(subagent)
                        });
                    }
                    if is_new {
                        self.local(&id).base = Base::Working;
                    }
                }
            }
        }

        if let Phase::Attention(message) = &update.phase {
            self.attention(now, &id, hook.agent, cwd.clone(), message);
        }
        match (hook.answerable, reply) {
            (Some(ask), Some(reply)) => {
                self.ask(now, &id, (update.subagent, cwd), ask, reply, hook.is_test)
            }
            _ => None,
        }
    }

    fn local(&mut self, id: &str) -> &mut Local {
        self.sessions
            .get_mut(id)
            .expect("callers create the session first")
    }

    fn main_event(&mut self, now: u64, id: &str, update: &Update, is_new: bool) {
        if matches!(
            update.phase,
            Phase::Start | Phase::Prompt | Phase::Done | Phase::Failed | Phase::Interrupted
        ) {
            // The turn moved on, so anything the main agent asked is moot. Background
            // subagents may still be waiting.
            self.withdraw(|p| {
                p.request.session_id == id && p.subagent.is_none() && !p.request.is_test
            });
            self.local(id).calls.retain(|c| c.subagent.is_some());
        }
        let is_over = matches!(
            update.phase,
            Phase::Start
                | Phase::Prompt
                | Phase::ToolStart
                | Phase::AttentionOver
                | Phase::Done
                | Phase::Failed
                | Phase::Interrupted
        );
        if is_over {
            self.native_prompt_over(id);
        }

        let session = self.local(id);
        match update.phase {
            Phase::Start | Phase::Interrupted => session.rest(Base::Idle),
            Phase::Prompt => {
                session.base = Base::Working;
                session.turn_started_at = Some(now);
            }
            Phase::ToolStart | Phase::Ask | Phase::Attention(_) => {
                session.base = Base::Working;
                session.turn_started_at.get_or_insert(now);
            }
            // A tool can finish just after the turn was stopped.
            Phase::ToolEnd if is_new => {
                session.base = Base::Working;
                session.turn_started_at = Some(now);
            }
            Phase::Done => session.rest(Base::Done { at: now }),
            Phase::Failed => session.rest(Base::Error),
            _ => {}
        }
        if let Some(step) = &update.step {
            session.step = Some(step.clone());
        }
    }

    fn native_prompt_over(&mut self, id: &str) {
        self.local(id).native = None;
        self.requests
            .retain(|p| p.request.session_id != id || p.answer.is_some());
    }

    /// The call ran, so its request was answered elsewhere.
    fn tool_went_ahead(&mut self, id: &str, subagent: &Option<String>, tool: &ToolCall) {
        self.local(id)
            .calls
            .retain(|c| c.tool.id.is_none() || c.tool.id != tool.id);
        let same = |p: &Pending| {
            p.request.session_id == id
                && p.subagent == *subagent
                && match (&p.call_id, &tool.id) {
                    (Some(a), Some(b)) => a == b,
                    // We missed the start of the call, so compare what it does.
                    _ => p
                        .answer
                        .as_ref()
                        .is_some_and(|(a, _)| a.tool.same_call(tool)),
                }
        };
        if let Some(at) = self.requests.iter().position(same) {
            self.requests.remove(at).let_go();
        }
    }

    fn is_quiet(&self, agent: AgentKind) -> bool {
        self.do_not_disturb || self.paused || self.muted.contains(&agent)
    }

    fn attention(
        &mut self,
        now: u64,
        id: &str,
        agent: AgentKind,
        cwd: Option<String>,
        message: &str,
    ) {
        let already = self.requests.iter().any(|p| p.request.session_id == id);
        let native = self.local(id).native;
        if already || native == Some(Native::Chosen) {
            return;
        }
        if self.is_quiet(agent) {
            self.local(id).native = Some(Native::LetGo);
            return;
        }
        self.notice(now, id, cwd, message);
    }

    /// Points the user to the agent's own app.
    fn notice(&mut self, now: u64, id: &str, cwd: Option<String>, message: &str) {
        let session = self.local(id);
        let (agent, open) = (session.agent, session.can_open);
        let body = RequestBody::Notice {
            message: message.to_owned(),
        };
        self.requests.push(Pending {
            request: Request {
                id: new_id(),
                session_id: id.to_owned(),
                agent,
                cwd,
                created_at: now,
                risks: crate::risk::assess(&body, &Value::Null),
                body: adapters::shown(&body),
                capabilities: Capabilities {
                    open,
                    ..Capabilities::default()
                },
                is_test: false,
            },
            subagent: None,
            call_id: None,
            answer: None,
        });
    }

    fn ask(
        &mut self,
        now: u64,
        id: &str,
        (subagent, cwd): (Option<String>, Option<String>),
        ask: Answerable,
        reply: Reply,
        is_test: bool,
    ) -> Option<String> {
        // A test is the user's own click, so it shows even in Do Not Disturb.
        if self.is_quiet(ask.agent) && !is_test {
            self.local(id).native = Some(Native::LetGo);
            let _ = reply.send(None);
            return None;
        }
        // A real request replaces a vague notice about the same session.
        self.requests
            .retain(|p| p.request.session_id != id || p.answer.is_some());
        let session = self.local(id);
        session.native = None;
        let call_id = session.claim_call(&ask.tool, &subagent);
        let request = Request {
            id: new_id(),
            session_id: id.to_owned(),
            agent: ask.agent,
            cwd,
            created_at: now,
            body: ask.shown.clone(),
            risks: ask.risks.clone(),
            capabilities: Capabilities {
                open: session.can_open,
                ..ask.capabilities()
            },
            is_test,
        };
        let request_id = request.id.clone();
        self.requests.push(Pending {
            request,
            subagent,
            call_id,
            answer: Some((ask, reply)),
        });
        Some(request_id)
    }

    // ---- the user --------------------------------------------------------

    pub fn answer(&mut self, now: u64, id: &str, answer: &Answer) -> Result<(), UiError> {
        let at = self
            .requests
            .iter()
            .position(|p| p.request.id == id)
            .ok_or_else(gone)?;
        let stdout = match &self.requests[at].answer {
            Some((ask, _)) => ask
                .stdout(answer)
                .map_err(|m| error(ErrorCode::NotSupported, m))?,
            None if *answer == Answer::AnswerInApp => None,
            None => {
                return Err(error(
                    ErrorCode::NotSupported,
                    "This can only be answered in the agent's own app.",
                ))
            }
        };
        // From here on the id is used up, whatever happens.
        let pending = self.requests.remove(at);
        let session_id = pending.request.session_id.clone();
        let is_test = pending.request.is_test;
        let mut delivered = true;
        if let Some((_, reply)) = pending.answer {
            delivered = reply.send(stdout).is_ok();
        }
        if let Some(session) = self.sessions.get_mut(&session_id) {
            session.last_activity_at = now;
            if *answer == Answer::AnswerInApp && delivered {
                session.native = Some(Native::Chosen);
            }
        }
        if is_test {
            self.drop_finished_tests();
        }
        delivered.then_some(()).ok_or_else(gone)
    }

    pub fn mark_seen(&mut self, id: &str) {
        if let Some(session) = self.sessions.get_mut(id) {
            if matches!(session.base, Base::Done { .. } | Base::Error) {
                session.rest(Base::Idle);
            }
        } else if let Some((connection, tab)) = self.find_tab(id) {
            self.web_seen.insert((connection, tab.tab_id, tab.since));
        }
    }

    pub fn open_target(&self, id: &str) -> Option<OpenTarget> {
        if let Some(session) = self.sessions.get(id) {
            return Some(OpenTarget::App(session.origin.clone()));
        }
        self.find_tab(id).map(|(connection, tab)| OpenTarget::Tab {
            connection,
            tab_id: tab.tab_id,
        })
    }

    /// Going quiet hands every waiting request back to the agent's own prompt.
    pub fn set_quiet(&mut self, do_not_disturb: bool, muted: Vec<AgentKind>) {
        self.do_not_disturb = do_not_disturb;
        self.muted = muted;
        self.release_quiet();
    }

    pub fn set_paused(&mut self, paused: bool) {
        self.paused = paused;
        self.release_quiet();
    }

    fn release_quiet(&mut self) {
        let agents: Vec<_> = self.requests.iter().map(|p| p.request.agent).collect();
        let quiet: Vec<_> = agents.into_iter().filter(|a| self.is_quiet(*a)).collect();
        self.release(|p| !p.request.is_test && quiet.contains(&p.request.agent));
    }

    // ---- withdrawing -----------------------------------------------------

    /// The helper's connection closed. The agent no longer waits for this answer.
    pub fn helper_gone(&mut self, request_id: &str) {
        self.requests.retain(|p| p.request.id != request_id);
        self.drop_finished_tests();
    }

    /// Request is moot.
    fn withdraw(&mut self, matches: impl Fn(&Pending) -> bool) {
        for pending in self.requests.extract_if(.., |p| matches(p)) {
            pending.let_go();
        }
        self.drop_finished_tests();
    }

    /// Request is still open, but the user has to answer it in the agent's app.
    fn release(&mut self, matches: impl Fn(&Pending) -> bool) {
        for pending in self.requests.extract_if(.., |p| matches(p)) {
            if let Some(session) = self.sessions.get_mut(&pending.request.session_id) {
                session.native = Some(Native::LetGo);
            }
            pending.let_go();
        }
        self.drop_finished_tests();
    }

    fn drop_finished_tests(&mut self) {
        let requests = &self.requests;
        self.sessions
            .retain(|id, s| !s.is_test || requests.iter().any(|p| p.request.session_id == *id));
    }

    pub fn end_session(&mut self, now: u64, id: &str) {
        self.withdraw(|p| p.request.session_id == id);
        if self.sessions.remove(id).is_some() {
            self.ended.insert(id.to_owned(), now);
        }
    }

    // ---- time and processes ----------------------------------------------

    pub fn tick(&mut self, now: u64) {
        let hold = self.hold;
        let expired = |p: &Pending| {
            p.answer.is_some() && now >= p.request.created_at + hold.of(p.request.agent)
        };
        let codex: Vec<String> = self
            .requests
            .iter()
            .filter(|p| expired(p) && p.request.agent == AgentKind::Codex && !p.request.is_test)
            .map(|p| p.request.session_id.clone())
            .collect();
        self.release(expired);
        for id in codex {
            // Its prompt only appears now, so tell the user where to go. One notice is enough,
            // and other requests of the session are still answerable here.
            if !self.requests.iter().any(|p| p.request.session_id == id) {
                let cwd = self.local(&id).cwd.clone();
                self.notice(now, &id, cwd, "Waiting for your answer in Codex");
            }
        }

        let silent =
            |s: &Local| s.origin.agent_pid.is_none() && now >= s.last_activity_at + UNTRACKED_MS;
        let silent: Vec<String> = self
            .sessions
            .iter()
            .filter(|(_, s)| silent(s))
            .map(|(id, _)| id.clone())
            .collect();
        for id in silent {
            self.end_session(now, &id);
        }
        self.ended.retain(|_, at| now < *at + ENDED_MS);
    }

    /// (session, pid, start time) of every agent process to check.
    pub fn processes(&self) -> Vec<(String, u32, Option<u64>)> {
        self.sessions
            .iter()
            .filter(|(_, s)| !s.is_test)
            .filter_map(|(id, s)| {
                Some((id.clone(), s.origin.agent_pid?, s.origin.agent_started_at))
            })
            .collect()
    }

    /// Ends the session, unless a newer process took it over since `processes()`.
    pub fn process_died(&mut self, now: u64, id: &str, pid: u32) {
        let same = |s: &Local| s.origin.agent_pid == Some(pid);
        if self.sessions.get(id).is_some_and(same) {
            self.end_session(now, id);
        }
    }

    pub fn was_seen_here(&self, id: &str) -> bool {
        self.sessions.get(id).is_some_and(|s| s.seen_here)
    }

    /// (session, folder) of Codex sessions behind the shared server, where only the folder can
    /// tell which terminal they belong to.
    pub fn shared_codex_sessions(&self) -> Vec<(String, Option<String>)> {
        self.sessions
            .iter()
            .filter(|(_, s)| {
                s.agent == AgentKind::Codex && s.origin.agent_pid.is_none() && !s.is_test
            })
            .map(|(id, s)| (id.clone(), s.folder.clone()))
            .collect()
    }

    /// Ends the session after two checks in a row without an agent. A terminal can also work in
    /// another folder than its own (`codex --cd`), so an empty folder only counts if the agent
    /// was there before.
    pub fn codex_checked(&mut self, now: u64, id: &str, presence: Presence) {
        let Some(session) = self.sessions.get_mut(id) else {
            return;
        };
        session.seen_here |= presence == Presence::Here;
        let is_missing = match presence {
            Presence::Here | Presence::Somewhere => false,
            Presence::Elsewhere => session.seen_here,
            Presence::Nowhere => true,
        };
        session.missed = if is_missing { session.missed + 1 } else { 0 };
        if session.missed >= 2 && session.origin.agent_pid.is_none() {
            self.end_session(now, id);
        }
    }

    // ---- browser ---------------------------------------------------------

    pub fn web_connected(&mut self, connection: u64) {
        self.web.entry(connection).or_default();
    }

    /// Replaces the full list of this connection. Tabs that claim to be a local agent are dropped.
    pub fn web_sessions(&mut self, connection: u64, mut tabs: Vec<WebSession>) {
        let mut ids = HashSet::new();
        tabs.retain(|t| is_web(t.agent) && ids.insert(t.tab_id));
        tabs.truncate(MAX_WEB_SESSIONS);
        self.web_seen.retain(|(c, tab, since)| {
            *c != connection || tabs.iter().any(|t| t.tab_id == *tab && t.since == *since)
        });
        self.web.insert(connection, tabs);
    }

    pub fn web_closed(&mut self, connection: u64) {
        self.web.remove(&connection);
        self.web_seen.retain(|(c, ..)| *c != connection);
    }

    /// Two browsers can use the same tab number, so later ones get a suffix.
    fn tabs(&self) -> impl Iterator<Item = (String, u64, &WebSession)> {
        let mut used = HashSet::new();
        self.web
            .iter()
            .flat_map(|(connection, tabs)| tabs.iter().map(move |t| (*connection, t)))
            .map(move |(connection, tab)| {
                let mut id = format!("{}:{}", agent_key(tab.agent), tab.tab_id);
                if !used.insert(id.clone()) {
                    id = format!("{id}@{connection}");
                }
                (id, connection, tab)
            })
    }

    fn find_tab(&self, id: &str) -> Option<(u64, &WebSession)> {
        self.tabs()
            .find(|(found, ..)| found == id)
            .map(|(_, connection, tab)| (connection, tab))
    }

    // ---- output ----------------------------------------------------------

    /// Everything the UI needs. `revision` is 0 here; see `publish`.
    fn view(&self, now: u64) -> Snapshot {
        let local = self.sessions.iter().map(|(id, s)| {
            let asks = self.requests.iter().any(|p| p.request.session_id == *id);
            s.view(id, now, asks)
        });
        let web = self.tabs().map(|(id, connection, tab)| {
            let seen = self.web_seen.contains(&(connection, tab.tab_id, tab.since));
            web_view(id, tab, now, seen)
        });
        let mut sessions: Vec<Session> = local.chain(web).collect();
        sessions.sort_by(|a, b| {
            (priority(a.state), b.last_activity_at, &a.id).cmp(&(
                priority(b.state),
                a.last_activity_at,
                &b.id,
            ))
        });
        Snapshot {
            revision: 0,
            now,
            sessions,
            requests: self.requests.iter().map(|p| p.request.clone()).collect(),
            extension_connected: !self.web.is_empty(),
        }
    }

    pub fn first_snapshot(&mut self, now: u64) -> Snapshot {
        self.revision += 1;
        Snapshot {
            revision: self.revision,
            ..self.view(now)
        }
    }

    /// A new snapshot if anything visible changed since `last`.
    pub fn snapshot_if_changed(&mut self, now: u64, last: &Snapshot) -> Option<Snapshot> {
        let view = self.view(now);
        let same = view.sessions == last.sessions
            && view.requests == last.requests
            && view.extension_connected == last.extension_connected;
        if same {
            return None;
        }
        self.revision += 1;
        Some(Snapshot {
            revision: self.revision,
            ..view
        })
    }
}

impl Local {
    fn new(now: u64, hook: &Hook) -> Self {
        Self {
            agent: hook.agent,
            title: if hook.is_test {
                "Test request".into()
            } else {
                "Session".into()
            },
            cwd: None,
            folder: None,
            base: Base::Idle,
            step: None,
            started_at: now,
            turn_started_at: None,
            last_activity_at: now,
            last_sent_at: 0,
            origin: hook.origin.clone(),
            seen_here: false,
            missed: 0,
            can_open: hook.can_open,
            native: None,
            calls: vec![],
            is_test: hook.is_test,
        }
    }

    fn moved_to(&mut self, cwd: &str, update: &Update, is_late: bool) {
        let is_start = update.phase == Phase::Start;
        if self.folder.is_none() || (is_start && self.folder.as_deref() != Some(cwd)) {
            if self.folder.is_none() && !self.is_test {
                self.title = title_from(cwd);
            }
            self.folder = Some(cwd.to_owned());
            self.seen_here = false;
            self.missed = 0;
        }
        // Subagents can work in folders of their own.
        if self.cwd.is_none() || (update.subagent.is_none() && !is_late) {
            self.cwd = Some(reveal(cwd).into_owned());
        }
    }

    /// The turn is over.
    fn rest(&mut self, base: Base) {
        self.base = base;
        self.step = None;
        self.turn_started_at = None;
    }

    fn start_call(&mut self, tool: &ToolCall, subagent: &Option<String>) {
        if tool.id.is_none() {
            return;
        }
        if self.calls.len() == MAX_CALLS {
            self.calls.remove(0);
        }
        self.calls.push(Call {
            tool: tool.clone(),
            subagent: subagent.clone(),
            claimed: false,
        });
    }

    /// The id of the call this request is about: the oldest matching one without a request.
    fn claim_call(&mut self, tool: &ToolCall, subagent: &Option<String>) -> Option<String> {
        let call = self
            .calls
            .iter_mut()
            .find(|c| !c.claimed && c.subagent == *subagent && c.tool.same_call(tool))?;
        call.claimed = true;
        call.tool.id.clone()
    }

    fn view(&self, id: &str, now: u64, asks: bool) -> Session {
        let state = match self.base {
            _ if asks || self.native.is_some() => SessionState::NeedsYou,
            Base::Working if now >= self.last_activity_at + SILENT_MS => SessionState::Unknown,
            Base::Working => SessionState::Working,
            Base::Done { at } if now < at + DONE_MS => SessionState::Done,
            Base::Done { .. } | Base::Idle => SessionState::Idle,
            Base::Error => SessionState::Error,
        };
        let step = match state {
            SessionState::NeedsYou if self.native.is_some() => Some("Waiting in its app".into()),
            SessionState::NeedsYou => Some("Waiting for approval".into()),
            _ => self.step.clone(),
        };
        Session {
            id: id.to_owned(),
            agent: self.agent,
            title: self.title.clone(),
            cwd: self.cwd.clone(),
            state,
            step,
            started_at: self.started_at,
            turn_started_at: self.turn_started_at,
            last_activity_at: self.last_activity_at,
            capabilities: Capabilities {
                open: self.can_open,
                ..adapters::session_capabilities(self.agent)
            },
        }
    }
}

impl Pending {
    /// Tells the helper to print nothing. It may already be gone, which is fine.
    fn let_go(self) {
        if let Some((_, reply)) = self.answer {
            let _ = reply.send(None);
        }
    }
}

fn web_view(id: String, tab: &WebSession, now: u64, seen: bool) -> Session {
    let state = match tab.state {
        WebState::Working => SessionState::Working,
        WebState::Done if !seen && now < tab.since.saturating_add(DONE_MS) => SessionState::Done,
        WebState::Done | WebState::Idle => SessionState::Idle,
        WebState::Unknown => SessionState::Unknown,
    };
    let title = one_line(&tab.title, TITLE_CHARS);
    Session {
        id,
        agent: tab.agent,
        title: if title.is_empty() {
            "Chat".into()
        } else {
            title
        },
        cwd: None,
        state,
        step: None,
        started_at: tab.since,
        turn_started_at: (state == SessionState::Working).then_some(tab.since),
        last_activity_at: tab.since,
        capabilities: Capabilities {
            open: true,
            ..Capabilities::default()
        },
    }
}

fn priority(state: SessionState) -> u8 {
    match state {
        SessionState::NeedsYou => 0,
        SessionState::Error => 1,
        SessionState::Done => 2,
        SessionState::Working => 3,
        SessionState::Idle => 4,
        SessionState::Unknown => 5,
    }
}

fn title_from(cwd: &str) -> String {
    let name = file_name(cwd);
    one_line(if name.is_empty() { cwd } else { name }, TITLE_CHARS)
}

/// 128 random bits. Unguessable, so an answer can never hit another request by accident.
fn new_id() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("the OS provides random numbers");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
#[path = "state_tests.rs"]
mod tests;
