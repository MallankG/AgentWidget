use super::*;
use serde_json::json;
use AgentKind::*;

const T0: u64 = 1_800_000_000_000;
const HOLD_MS: u64 = 540_000;
const CODEX_HOLD_MS: u64 = 60_000;

/// A store with a hand-driven clock.
struct World {
    now: u64,
    store: Store,
}

type Answered = oneshot::Receiver<Option<Value>>;

impl World {
    fn new() -> Self {
        Self {
            now: T0,
            store: Store::new(T0, HoldTimes::default()),
        }
    }

    fn after(&mut self, ms: u64) -> &mut Self {
        self.now += ms;
        self.store.tick(self.now);
        self
    }

    fn hook(&mut self, agent: AgentKind, event: Value, reply: Option<Reply>) -> Option<String> {
        let origin = Origin {
            agent_pid: Some(42),
            agent_started_at: Some(1),
            ..Origin::default()
        };
        let hook = Hook::read(agent, &event, origin, self.now, false, true).unwrap();
        self.store.hook(self.now, hook, reply)
    }

    fn event(&mut self, name: &str, extra: Value) {
        let mut event =
            json!({ "session_id": "s", "cwd": "/code/wayfare", "hook_event_name": name });
        for (k, v) in extra.as_object().unwrap() {
            event[k] = v.clone();
        }
        self.hook(ClaudeCode, event, None);
    }

    fn ask_with(&mut self, agent: AgentKind, event: Value) -> (Option<String>, Answered) {
        let (tx, rx) = oneshot::channel();
        (self.hook(agent, event, Some(tx)), rx)
    }

    fn ask(&mut self, command: &str) -> (String, Answered) {
        let (id, rx) = self.ask_with(ClaudeCode, permission("s", command));
        (id.expect("request is shown"), rx)
    }

    fn view(&self) -> Snapshot {
        self.store.view(self.now)
    }

    fn session(&self) -> Session {
        self.view().sessions[0].clone()
    }

    fn state(&self) -> SessionState {
        self.session().state
    }

    fn answer(&mut self, id: &str, answer: Answer) -> Result<(), ErrorCode> {
        self.store.answer(self.now, id, &answer).map_err(|e| e.code)
    }
}

fn permission(session: &str, command: &str) -> Value {
    json!({ "session_id": session, "cwd": "/code/wayfare", "hook_event_name": "PermissionRequest",
            "tool_name": "Bash", "tool_input": { "command": command } })
}

fn bash(command: &str) -> Value {
    json!({ "tool_name": "Bash", "tool_input": { "command": command }, "tool_use_id": "t1" })
}

/// The helper was told to print nothing.
fn let_go(mut rx: Answered) -> bool {
    rx.try_recv() == Ok(None)
}

fn still_waiting(rx: &mut Answered) -> bool {
    rx.try_recv() == Err(oneshot::error::TryRecvError::Empty)
}

#[test]
fn a_normal_turn() {
    let mut w = World::new();
    w.event("SessionStart", json!({ "source": "startup" }));
    assert_eq!(w.state(), SessionState::Idle);
    assert_eq!(w.session().title, "wayfare");
    assert_eq!(w.session().id, "claude-code:s");
    w.after(10).event("UserPromptSubmit", json!({}));
    assert_eq!(w.state(), SessionState::Working);
    assert_eq!(w.session().turn_started_at, Some(T0 + 10));
    w.after(10).event("PreToolUse", bash("npm test"));
    assert_eq!(w.session().step.as_deref(), Some("Running npm test"));
    assert_eq!(w.session().turn_started_at, Some(T0 + 10));
    w.after(10).event("PostToolUse", bash("npm test"));
    w.after(10).event("Stop", json!({}));
    assert_eq!(w.state(), SessionState::Done);
    assert_eq!(
        (w.session().step, w.session().turn_started_at),
        (None, None)
    );
    w.after(DONE_MS - 1);
    assert_eq!(w.state(), SessionState::Done);
    w.after(1);
    assert_eq!(w.state(), SessionState::Idle);
    w.event("SessionEnd", json!({ "reason": "other" }));
    assert_eq!(w.view().sessions, []);
}

#[test]
fn mark_seen_ends_done_and_error() {
    let mut w = World::new();
    w.event("Stop", json!({}));
    w.store.mark_seen("claude-code:s");
    assert_eq!(w.state(), SessionState::Idle);
    w.after(1)
        .event("StopFailure", json!({ "error": "server_error" }));
    assert_eq!(w.state(), SessionState::Error);
    assert_eq!(w.session().step.as_deref(), Some("Server error"));
    w.store.mark_seen("claude-code:s");
    assert_eq!(w.state(), SessionState::Idle);
    w.after(1).event("UserPromptSubmit", json!({}));
    w.store.mark_seen("claude-code:s");
    w.store.mark_seen("nope");
    assert_eq!(w.state(), SessionState::Working);
}

#[test]
fn silence_becomes_unknown_and_recovers() {
    let mut w = World::new();
    w.event("UserPromptSubmit", json!({}));
    w.after(SILENT_MS - 1);
    assert_eq!(w.state(), SessionState::Working);
    w.after(1);
    assert_eq!(w.state(), SessionState::Unknown);
    w.event("SomethingNew", json!({}));
    assert_eq!(w.state(), SessionState::Working);
}

#[test]
fn compaction_does_not_end_the_turn() {
    let mut w = World::new();
    w.event("UserPromptSubmit", json!({}));
    w.after(1)
        .event("SessionStart", json!({ "source": "compact" }));
    assert_eq!(w.state(), SessionState::Working);
}

#[test]
fn allow_reaches_the_agent_once() {
    let mut w = World::new();
    let (id, mut rx) = w.ask("rm -rf x");
    let snapshot = w.view();
    assert_eq!(w.state(), SessionState::NeedsYou);
    assert_eq!(w.session().step.as_deref(), Some("Waiting for approval"));
    assert_eq!(snapshot.requests[0].risks, [aw_protocol::RiskFlag::Deletes]);
    assert!(snapshot.requests[0].capabilities.open);
    assert_eq!(w.answer(&id, Answer::AllowOnce), Ok(()));
    let out = rx.try_recv().unwrap().unwrap();
    assert_eq!(out["hookSpecificOutput"]["decision"]["behavior"], "allow");
    assert_eq!(w.view().requests, []);
    assert_eq!(w.state(), SessionState::Working);
    assert_eq!(
        w.answer(&id, Answer::AllowOnce),
        Err(ErrorCode::RequestGone)
    );
}

#[test]
fn unsupported_answers_leave_the_request_open() {
    let mut w = World::new();
    let (id, mut rx) = w.ask("ls");
    let wrong = Answer::Questions { answers: vec![] };
    assert_eq!(w.answer(&id, wrong), Err(ErrorCode::NotSupported));
    assert!(still_waiting(&mut rx));
    assert_eq!(w.answer(&id, Answer::Deny { note: None }), Ok(()));
}

#[test]
fn answering_after_the_helper_went_away_fails() {
    let mut w = World::new();
    let (id, rx) = w.ask("ls");
    drop(rx);
    assert_eq!(
        w.answer(&id, Answer::AllowOnce),
        Err(ErrorCode::RequestGone)
    );
    assert_eq!(w.view().requests, []);
}

fn call(command: &str, id: &str) -> Value {
    json!({ "tool_name": "Bash", "tool_input": { "command": command }, "tool_use_id": id })
}

#[test]
fn helper_gone_withdraws_only_its_own_request() {
    let mut w = World::new();
    w.event("PreToolUse", call("ls", "t1"));
    let (first, _rx1) = w.ask("ls");
    w.event("PreToolUse", call("ls", "t2"));
    let (second, mut rx2) = w.ask("ls");
    assert_ne!(first, second);
    w.store.helper_gone(&first);
    assert_eq!(w.view().requests.len(), 1);
    // The first was allowed in the terminal and ran. The second is still a real question.
    w.after(5).event("PostToolUse", call("ls", "t1"));
    assert_eq!(w.view().requests[0].id, second);
    assert!(still_waiting(&mut rx2));
}

#[test]
fn identical_calls_are_told_apart_by_id() {
    let mut w = World::new();
    // Approved by a rule, so it never asked.
    w.event("PreToolUse", call("pwd", "t0"));
    w.event("PreToolUse", call("ls", "t1"));
    w.event("PreToolUse", call("ls", "t2"));
    let (_, mut rx1) = w.ask("ls");
    let (_, rx2) = w.ask("ls");
    w.after(1).event("PostToolUse", call("pwd", "t0"));
    w.after(1).event("PostToolUse", call("ls", "t2"));
    assert!(let_go(rx2));
    assert!(still_waiting(&mut rx1));
    w.after(1).event("PostToolUse", call("ls", "t1"));
    assert!(let_go(rx1));
}

#[test]
fn requests_are_oldest_first() {
    let mut w = World::new();
    let (a, _ra) = w.ask("a");
    let (b, _rb) = w.after(1).ask("b");
    let (c, _rc) = w.after(1).ask("c");
    let ids: Vec<_> = w.view().requests.into_iter().map(|r| r.id).collect();
    assert_eq!(ids, [a, b, c]);
}

#[test]
fn a_call_that_went_ahead_withdraws_its_request() {
    for event in ["PostToolUse", "PostToolUseFailure"] {
        let mut w = World::new();
        let (id, rx) = w.ask("ls");
        let (_other, mut rx_other) = w.ask("pwd");
        w.after(1).event(event, bash("ls"));
        assert!(let_go(rx));
        assert!(still_waiting(&mut rx_other));
        assert_eq!(
            w.answer(&id, Answer::AllowOnce),
            Err(ErrorCode::RequestGone)
        );
        assert_eq!(w.view().requests.len(), 1);
    }
}

#[test]
fn an_answered_twin_does_not_withdraw_the_other() {
    let mut w = World::new();
    w.event("PreToolUse", call("ls", "t1"));
    w.event("PreToolUse", call("ls", "t2"));
    let (first, _rx) = w.ask("ls");
    let (_second, mut rx2) = w.ask("ls");
    w.answer(&first, Answer::AllowOnce).unwrap();
    w.after(1).event("PostToolUse", call("ls", "t1"));
    assert!(still_waiting(&mut rx2));
}

#[test]
fn end_of_turn_prompt_and_session_withdraw() {
    for event in [
        "UserPromptSubmit",
        "Stop",
        "StopFailure",
        "Interrupt",
        "SessionEnd",
    ] {
        let mut w = World::new();
        let (_, rx) = w.ask("ls");
        let (_, mut other) = w.ask_with(ClaudeCode, permission("other", "ls"));
        w.after(1).event(event, json!({}));
        assert!(let_go(rx), "{event}");
        assert!(still_waiting(&mut other), "{event} touched another session");
    }
}

#[test]
fn subagents_do_not_end_or_complete_the_parent() {
    let mut w = World::new();
    w.event("UserPromptSubmit", json!({}));
    let sub = |extra: Value| {
        let mut e = json!({ "agent_id": "a1", "agent_type": "Explore" });
        for (k, v) in extra.as_object().unwrap() {
            e[k] = v.clone();
        }
        e
    };
    for event in [
        "SubagentStart",
        "PreToolUse",
        "PostToolUse",
        "Stop",
        "SessionEnd",
        "SubagentStop",
    ] {
        w.after(1).event(event, sub(bash("ls")));
        assert_eq!(w.state(), SessionState::Working, "{event}");
    }
    // Internal agents finish after the turn; that is not new work.
    w.after(1).event("Stop", json!({}));
    w.after(1)
        .event("SubagentStop", json!({ "agent_id": "x", "agent_type": "" }));
    assert_eq!(w.state(), SessionState::Done);
}

#[test]
fn subagent_requests_have_their_own_life() {
    let mut w = World::new();
    let mut event = permission("s", "ls");
    event["agent_id"] = json!("a1");
    let (_, mut rx) = w.ask_with(ClaudeCode, event);
    w.after(1).event("PostToolUse", bash("ls")); // the main agent's own call
    w.after(1).event("Stop", json!({}));
    assert!(still_waiting(&mut rx));
    assert_eq!(w.state(), SessionState::NeedsYou);
    w.after(1)
        .event("SubagentStop", json!({ "agent_id": "a1" }));
    assert!(let_go(rx));
}

#[test]
fn hold_time_gives_the_request_back() {
    let mut w = World::new();
    let (id, mut rx) = w.ask("ls");
    w.after(HOLD_MS - 1);
    assert!(still_waiting(&mut rx));
    w.after(1);
    assert!(let_go(rx));
    assert_eq!(w.view().requests, []);
    // Still blocked, just not answerable here.
    assert_eq!(w.state(), SessionState::NeedsYou);
    assert_eq!(
        w.answer(&id, Answer::AllowOnce),
        Err(ErrorCode::RequestGone)
    );
    w.event("PostToolUse", bash("ls"));
    assert_eq!(w.state(), SessionState::Working);
}

#[test]
fn codex_gets_its_prompt_back_after_a_minute() {
    let event = |name: &str| {
        json!({ "session_id": "c", "cwd": "/w", "hook_event_name": name, "tool_name": "Bash",
            "tool_input": { "command": "cargo publish", "description": "needs network" }, "turn_id": "t" })
    };
    let mut w = World::new();
    let (_, mut rx) = w.ask_with(Codex, event("PermissionRequest"));
    w.after(CODEX_HOLD_MS - 1);
    assert!(still_waiting(&mut rx));
    w.after(1);
    assert!(let_go(rx));
    let requests = w.view().requests;
    assert_eq!(requests.len(), 1);
    assert_eq!(
        requests[0].body,
        RequestBody::Notice {
            message: "Waiting for your answer in Codex".into()
        }
    );
    assert!(!requests[0].capabilities.approve && requests[0].capabilities.open);
    assert_eq!(w.state(), SessionState::NeedsYou);
    w.after(1).hook(Codex, event("PostToolUse"), None);
    assert_eq!(w.view().requests, []);
    assert_eq!(w.state(), SessionState::Working);
}

#[test]
fn a_released_codex_notice_can_be_dismissed() {
    let mut w = World::new();
    let (_, _rx) = w.ask_with(Codex, permission("c", "ls"));
    w.after(CODEX_HOLD_MS);
    let id = w.view().requests[0].id.clone();
    assert_eq!(w.answer(&id, Answer::AnswerInApp), Ok(()));
    w.after(CODEX_HOLD_MS);
    assert_eq!(w.view().requests, []);
}

#[test]
fn quiet_modes_release_and_hold_back() {
    type Switch = fn(&mut Store, bool);
    let switches: [Switch; 3] = [
        |s, on| s.set_quiet(on, vec![]),
        |s, on| s.set_quiet(false, if on { vec![ClaudeCode] } else { vec![] }),
        |s, on| s.set_paused(on),
    ];
    for switch in switches {
        let mut w = World::new();
        let (_, rx) = w.ask("ls");
        switch(&mut w.store, true);
        assert!(let_go(rx));
        let (id, rx) = w.ask_with(ClaudeCode, permission("s", "ls"));
        assert_eq!(id, None);
        assert!(let_go(rx));
        w.event(
            "Notification",
            json!({ "notification_type": "permission_prompt", "message": "m" }),
        );
        assert_eq!(w.view().requests, []);
        assert_eq!(w.state(), SessionState::NeedsYou);
        switch(&mut w.store, false);
        w.ask("ls");
    }
}

#[test]
fn muting_one_agent_leaves_others() {
    let mut w = World::new();
    let (_, mut claude) = w.ask("ls");
    let (_, codex) = w.ask_with(Codex, permission("s", "ls"));
    w.store.set_quiet(false, vec![Codex]);
    assert!(let_go(codex));
    assert!(still_waiting(&mut claude));
}

#[test]
fn notice_only_without_a_matching_request() {
    let notify = json!({ "notification_type": "permission_prompt", "message": "Claude needs your permission" });
    let mut w = World::new();
    let (id, _rx) = w.ask("ls");
    w.after(6000).event("Notification", notify.clone());
    assert_eq!(w.view().requests.len(), 1);

    // Answer in app: the same prompt must not come back as a notice.
    w.answer(&id, Answer::AnswerInApp).unwrap();
    assert_eq!(w.state(), SessionState::NeedsYou);
    w.after(1).event("Notification", notify.clone());
    assert_eq!(w.view().requests, []);

    // Later, a sandbox network prompt that has no request of its own.
    w.after(1).event("PostToolUse", bash("ls"));
    w.after(1).event("Notification", notify.clone());
    w.after(1).event("Notification", notify);
    let requests = w.view().requests;
    assert_eq!(requests.len(), 1);
    let RequestBody::Notice { message } = &requests[0].body else {
        panic!()
    };
    assert_eq!(message, "Claude needs your permission");
    let can = &requests[0].capabilities;
    assert!(can.open && !can.approve && !can.deny && !can.answer_questions);
    let id = requests[0].id.clone();
    assert_eq!(
        w.answer(&id, Answer::AllowOnce),
        Err(ErrorCode::NotSupported)
    );
    w.after(HOLD_MS * 2);
    assert_eq!(w.view().requests.len(), 1);
    w.event("PostToolUse", bash("curl x"));
    assert_eq!(w.view().requests, []);
    assert_eq!(w.state(), SessionState::Working);
}

#[test]
fn notices_can_be_dismissed() {
    let mut w = World::new();
    let event = json!({ "session_id": "g", "cwd": "/w", "hook_event_name": "Notification",
        "notification_type": "ToolPermission", "message": "Allow?" });
    w.hook(GeminiCli, event, None);
    let id = w.view().requests[0].id.clone();
    assert_eq!(w.answer(&id, Answer::AnswerInApp), Ok(()));
    assert_eq!(w.view().requests, []);
}

#[test]
fn late_and_out_of_order_events() {
    let mut w = World::new();
    w.event("UserPromptSubmit", json!({}));
    w.after(100).event("Stop", json!({}));
    // Sent before Stop, delivered after it.
    let event = json!({ "session_id": "s", "hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_input": {} });
    let hook = Hook::read(ClaudeCode, &event, Origin::default(), T0 + 50, false, false);
    w.store.hook(w.now, hook.unwrap(), None);
    assert_eq!(w.state(), SessionState::Done);
    w.after(1).event("PostToolUse", bash("ls"));
    assert_eq!(w.state(), SessionState::Done);

    w.after(1).event("SessionEnd", json!({}));
    w.after(1).event("PostToolUse", bash("ls"));
    assert_eq!(w.view().sessions, [], "an ended session must not come back");
    w.after(1)
        .event("SessionStart", json!({ "source": "resume" }));
    assert_eq!(w.view().sessions.len(), 1);
}

#[test]
fn a_time_from_the_future_does_not_freeze_a_session() {
    let mut w = World::new();
    let event = json!({ "session_id": "s", "hook_event_name": "UserPromptSubmit" });
    let hook = Hook::read(
        ClaudeCode,
        &event,
        Origin::default(),
        u64::MAX,
        false,
        false,
    );
    w.store.hook(w.now, hook.unwrap(), None);
    w.after(1).event("Stop", json!({}));
    assert_eq!(w.state(), SessionState::Done);
}

#[test]
fn joining_a_session_midway() {
    let mut w = World::new();
    w.event("PostToolUse", bash("ls"));
    assert_eq!(w.state(), SessionState::Working);
}

#[test]
fn two_sessions_in_one_folder_and_sorting() {
    let mut w = World::new();
    for (session, event) in [
        ("a", "SessionStart"),
        ("b", "UserPromptSubmit"),
        ("c", "Stop"),
    ] {
        let event = json!({ "session_id": session, "cwd": "/code/x", "hook_event_name": event });
        w.after(1).hook(ClaudeCode, event, None);
    }
    let (_, _rx) = w.ask_with(ClaudeCode, permission("a", "ls"));
    let event =
        json!({ "session_id": "d", "cwd": "/code/x", "hook_event_name": "UserPromptSubmit" });
    w.after(1).hook(ClaudeCode, event, None);
    let ids: Vec<_> = w.view().sessions.into_iter().map(|s| s.id).collect();
    assert_eq!(
        ids,
        [
            "claude-code:a",
            "claude-code:c",
            "claude-code:d",
            "claude-code:b"
        ]
    );
}

#[test]
fn dead_processes_end_their_sessions() {
    let mut w = World::new();
    let (_, rx) = w.ask("ls");
    assert_eq!(
        w.store.processes(),
        [("claude-code:s".to_owned(), 42, Some(1))]
    );
    w.store.process_died(w.now, "claude-code:s", 7); // replaced meanwhile
    assert_eq!(w.view().sessions.len(), 1);
    w.store.process_died(w.now, "claude-code:s", 42);
    assert_eq!(w.view().sessions, []);
    assert!(let_go(rx));
}

#[test]
fn shared_codex_sessions_end_after_two_misses() {
    let shared = || {
        let mut w = World::new();
        let (tx, rx) = oneshot::channel();
        let ask = permission("c", "ls");
        let hook = Hook::read(Codex, &ask, Origin::default(), T0, false, true).unwrap();
        w.store.hook(T0, hook, Some(tx));
        (w, rx)
    };
    let check = |w: &mut World, presence| {
        w.store.codex_checked(w.now, "codex:c", presence);
        w.view().sessions.len()
    };
    use Presence::*;

    let (mut w, mut rx) = shared();
    let expected = ("codex:c".to_owned(), Some("/code/wayfare".to_owned()));
    assert_eq!(w.store.shared_codex_sessions(), [expected]);
    for presence in [Here, Elsewhere, Here, Nowhere, Somewhere, Elsewhere] {
        assert_eq!(check(&mut w, presence), 1);
    }
    assert!(still_waiting(&mut rx));
    assert_eq!(check(&mut w, Elsewhere), 0);
    assert!(let_go(rx));

    // Never seen in its folder, so other terminals may be the one. No terminal cannot.
    let (mut w, mut rx) = shared();
    for _ in 0..5 {
        assert_eq!(check(&mut w, Elsewhere), 1);
    }
    assert!(still_waiting(&mut rx));
    assert_eq!(check(&mut w, Nowhere), 1);
    assert_eq!(check(&mut w, Nowhere), 0);
    assert!(let_go(rx));

    // Sessions with a process of their own are not affected.
    let mut w = World::new();
    w.hook(Codex, permission("c", "ls"), None);
    assert_eq!(w.store.shared_codex_sessions(), []);
}

#[test]
fn requests_carry_the_folder_they_were_made_in() {
    let mut w = World::new();
    w.event("SessionStart", json!({ "cwd": "/u/scratch" }));
    let mut event = permission("s", "rm -rf data");
    event["cwd"] = json!("/u/prod\u{200B}uction");
    let (_, _rx) = w.ask_with(ClaudeCode, event.clone());
    let shown = Some("/u/prod⟦U+200B⟧uction".to_owned());
    assert_eq!(w.view().requests[0].cwd, shown);
    assert_eq!(
        (w.session().cwd, w.session().title),
        (shown, "scratch".into())
    );
    // A subagent can work elsewhere without moving the session.
    event["cwd"] = json!("/u/worktree");
    event["agent_id"] = json!("a1");
    let (_, _rx2) = w.after(1).ask_with(ClaudeCode, event);
    assert_eq!(w.view().requests[1].cwd.as_deref(), Some("/u/worktree"));
    assert_ne!(w.session().cwd.as_deref(), Some("/u/worktree"));
    let notice = json!({ "cwd": "/u/other", "notification_type": "permission_prompt" });
    let mut w = World::new();
    w.event("Notification", notice);
    assert_eq!(w.view().requests[0].cwd.as_deref(), Some("/u/other"));
}

#[test]
fn codex_is_looked_for_where_it_was_started() {
    let mut w = World::new();
    let send = |w: &mut World, name: &str, cwd: &str| {
        let event = json!({ "session_id": "c", "hook_event_name": name, "cwd": cwd });
        let hook = Hook::read(Codex, &event, Origin::default(), w.now, false, true).unwrap();
        w.store.hook(w.now, hook, None);
        w.store.shared_codex_sessions()[0].1.clone().unwrap()
    };
    assert_eq!(send(&mut w, "SessionStart", "/u/start"), "/u/start");
    w.store.codex_checked(w.now, "codex:c", Presence::Here);
    assert_eq!(send(&mut w, "UserPromptSubmit", "/u/start/sub"), "/u/start");
    assert_eq!(w.session().cwd.as_deref(), Some("/u/start/sub"));
    assert!(w.store.was_seen_here("codex:c"));
    // Resumed from a terminal in another folder.
    assert_eq!(send(&mut w, "SessionStart", "/u/new"), "/u/new");
    assert!(!w.store.was_seen_here("codex:c"));
}

#[test]
fn sessions_without_a_process_expire() {
    let mut w = World::new();
    let event = json!({ "session_id": "s", "hook_event_name": "SessionStart" });
    let hook = Hook::read(ClaudeCode, &event, Origin::default(), T0, false, false);
    w.store.hook(T0, hook.unwrap(), None);
    let notice = json!({ "session_id": "s", "hook_event_name": "Notification", "notification_type": "permission_prompt" });
    let hook = Hook::read(ClaudeCode, &notice, Origin::default(), T0, false, false);
    w.store.hook(T0, hook.unwrap(), None);
    w.after(UNTRACKED_MS - 1);
    assert_eq!(w.view().sessions.len(), 1);
    w.after(1);
    assert_eq!(w.view().requests, []);
    assert_eq!(w.view().sessions, []);
}

#[test]
fn test_requests_show_in_do_not_disturb_and_leave_nothing_behind() {
    let mut w = World::new();
    w.store.set_quiet(true, vec![ClaudeCode]);
    let read =
        |event: &Value| Hook::read(ClaudeCode, event, Origin::default(), T0, true, false).unwrap();
    let (tx, mut rx) = oneshot::channel();
    let id = w.store.hook(T0, read(&permission("t", "echo")), Some(tx));
    let request = w.view().requests[0].clone();
    assert!(request.is_test);
    // Changing unrelated settings keeps it.
    w.store.set_quiet(true, vec![]);
    w.answer(&id.unwrap(), Answer::AllowOnce).unwrap();
    assert!(rx.try_recv().unwrap().is_some());
    assert_eq!(w.view().sessions, []);
    // Other events marked as a test mean nothing.
    let stop = json!({ "session_id": "t", "hook_event_name": "Stop" });
    w.store.hook(T0, read(&stop), None);
    assert_eq!(w.view().sessions, []);
}

#[test]
fn hidden_text_is_visible_everywhere() {
    let mut w = World::new();
    let mut event = permission("s\u{202E}", "ls\u{200B}");
    event["cwd"] = json!("/a/b\u{202E}c");
    let (_, _rx) = w.ask_with(ClaudeCode, event);
    let text = serde_json::to_string(&w.view()).unwrap();
    assert!(!crate::text::has_hidden(&text));
    assert!(text.contains("⟦U+202E⟧") && text.contains("⟦U+200B⟧"));
    assert_eq!(w.view().requests[0].session_id, w.session().id);
}

fn tab(tab_id: i64, agent: AgentKind, state: WebState, since: u64) -> WebSession {
    WebSession {
        tab_id,
        agent,
        title: "Trip ideas".into(),
        state,
        since,
    }
}

#[test]
fn web_sessions_live_with_their_connection() {
    let mut w = World::new();
    assert!(!w.view().extension_connected);
    w.store.web_connected(1);
    assert!(w.view().extension_connected);
    w.store.web_sessions(
        1,
        vec![
            tab(12, ChatgptWeb, WebState::Done, T0),
            tab(13, ClaudeCode, WebState::Working, T0), // not a web agent
        ],
    );
    w.store
        .web_sessions(2, vec![tab(12, ChatgptWeb, WebState::Working, T0)]);
    let ids: Vec<_> = w.view().sessions.into_iter().map(|s| s.id).collect();
    assert_eq!(ids, ["chatgpt-web:12", "chatgpt-web:12@2"]);
    let Some(OpenTarget::Tab { connection, tab_id }) = w.store.open_target("chatgpt-web:12@2")
    else {
        panic!()
    };
    assert_eq!((connection, tab_id), (2, 12));

    w.store.mark_seen("chatgpt-web:12");
    let done = w.view().sessions;
    let done = done.iter().find(|s| s.id == "chatgpt-web:12").unwrap();
    assert_eq!(done.state, SessionState::Idle);

    w.store.web_sessions(1, vec![]);
    w.store.web_closed(2);
    assert_eq!(w.view().sessions, []);
    assert!(w.view().extension_connected);
    w.store.web_closed(1);
    assert!(!w.view().extension_connected);
}

#[test]
fn web_done_fades_to_idle() {
    let mut w = World::new();
    w.store
        .web_sessions(1, vec![tab(1, ClaudeWeb, WebState::Done, T0)]);
    assert_eq!(w.state(), SessionState::Done);
    w.after(DONE_MS);
    assert_eq!(w.state(), SessionState::Idle);
}

#[test]
fn revision_rises_only_on_change() {
    let mut w = World::new();
    let first = w.store.first_snapshot(w.now);
    assert_eq!(w.store.snapshot_if_changed(w.now + 5, &first), None);
    w.event("Stop", json!({}));
    let second = w.store.snapshot_if_changed(w.now, &first).unwrap();
    assert!(second.revision > first.revision);
    // Time alone can change the picture.
    let third = w.store.snapshot_if_changed(w.now + DONE_MS, &second);
    assert!(third.unwrap().revision > second.revision);
}
