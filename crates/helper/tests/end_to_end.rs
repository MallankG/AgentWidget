//! The real helper program against the real app, over the real socket.

use aw_core::{
    clock::{Clock, ManualClock},
    installer::Environment,
    opener::Opener,
    state::HoldTimes,
    App, Config, StartError,
};
use aw_protocol::{
    AgentKind, Answer, ErrorCode, Origin, QuestionAnswer, Request, RequestBody, SessionState,
    Snapshot, UiError,
};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::{Output, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};

const HELPER: &str = env!("CARGO_BIN_EXE_agentwidget-hook");
/// Only a guard against hanging tests. Nothing waits this long when things work.
const LONG: Duration = Duration::from_secs(30);

#[derive(Default)]
struct FakeOpener(Mutex<Vec<Origin>>);

impl Opener for FakeOpener {
    fn can_open(&self, _: &Origin) -> bool {
        true
    }

    fn open(&self, origin: &Origin) -> Result<(), UiError> {
        self.0.lock().unwrap().push(origin.clone());
        Ok(())
    }
}

struct World {
    tmp: tempfile::TempDir,
    clock: Arc<ManualClock>,
    opener: Arc<FakeOpener>,
    app: App,
}

fn config(tmp: &Path, helper: &str, clock: Arc<dyn Clock>, opener: Arc<dyn Opener>) -> Config {
    Config {
        home: tmp.join("aw"),
        helper: PathBuf::from(helper),
        environment: Environment {
            home: tmp.to_owned(),
            path: vec![],
            claude_config_dir: None,
            codex_home: None,
            copilot_home: None,
            windows: cfg!(windows),
        },
        clock,
        opener,
        hold: HoldTimes::default(),
    }
}

impl World {
    async fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let clock = Arc::new(ManualClock::new(1_800_000_000_000));
        let opener = Arc::new(FakeOpener::default());
        let app = App::start(config(tmp.path(), HELPER, clock.clone(), opener.clone()))
            .await
            .unwrap();
        Self {
            tmp,
            clock,
            opener,
            app,
        }
    }

    fn home(&self) -> PathBuf {
        self.tmp.path().join("aw")
    }

    async fn hook(&self, agent: &str, event: &Value) -> Helper {
        Helper::hook(&self.home(), agent, event.to_string().as_bytes()).await
    }

    async fn until(&self, condition: impl Fn(&Snapshot) -> bool) -> Snapshot {
        until(&self.app, condition).await
    }

    async fn requests(&self, count: usize) -> Vec<Request> {
        self.until(|s| s.requests.len() == count).await.requests
    }
}

async fn until(app: &App, condition: impl Fn(&Snapshot) -> bool) -> Snapshot {
    let mut snapshots = app.subscribe();
    let found = timeout(LONG, snapshots.wait_for(|s| condition(s))).await;
    let found = found.expect("the snapshot never came").unwrap().clone();
    Snapshot::clone(&found)
}

struct Helper(Child);

fn command(home: &Path, args: &[&str]) -> Command {
    let mut command = Command::new(HELPER);
    command
        .args(args)
        .env("AGENTWIDGET_HOME", home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    command
}

impl Helper {
    async fn hook(home: &Path, agent: &str, input: &[u8]) -> Self {
        let mut child = command(home, &["hook", "--agent", agent]).spawn().unwrap();
        let mut stdin = child.stdin.take().unwrap();
        // The helper may stop reading early when the input is too long.
        let _ = stdin.write_all(input).await;
        Self(child)
    }

    async fn output(self) -> Output {
        timeout(LONG, self.0.wait_with_output())
            .await
            .expect("the helper hangs")
            .unwrap()
    }

    /// What the agent reads. Checks the exit code and that nothing else was printed.
    async fn answer(self) -> Value {
        let output = self.output().await;
        assert!(output.status.success());
        assert_eq!(output.stderr, b"");
        serde_json::from_slice(&output.stdout).unwrap()
    }

    /// The agent must show its own prompt.
    async fn says_nothing(self) {
        let output = self.output().await;
        assert!(output.status.success());
        assert_eq!((output.stdout, output.stderr), (vec![], vec![]));
    }
}

fn permission(session: &str, tool: &str, input: Value) -> Value {
    json!({
        "session_id": session,
        "cwd": "/work/shop",
        "hook_event_name": "PermissionRequest",
        "tool_name": tool,
        "tool_input": input,
    })
}

fn bash(session: &str, command: &str) -> Value {
    permission(session, "Bash", json!({ "command": command }))
}

fn decision(answer: &Value) -> &Value {
    assert_eq!(
        answer["hookSpecificOutput"]["hookEventName"],
        "PermissionRequest"
    );
    &answer["hookSpecificOutput"]["decision"]
}

// ---- answers -------------------------------------------------------------

#[tokio::test(flavor = "multi_thread")]
async fn allow_reaches_the_agent() {
    let w = World::new().await;
    for agent in ["claude-code", "codex"] {
        let helper = w.hook(agent, &bash("s", "npm publish")).await;
        let request = w.requests(1).await.remove(0);
        assert!(!request.is_test);
        assert!(
            matches!(&request.body, RequestBody::Command { command, .. } if command == "npm publish")
        );
        w.app
            .answer_request(&request.id, &Answer::AllowOnce)
            .unwrap();
        assert_eq!(
            decision(&helper.answer().await),
            &json!({ "behavior": "allow" })
        );
        w.requests(0).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn deny_carries_the_note() {
    let w = World::new().await;
    let helper = w.hook("claude-code", &bash("s", "rm -rf /")).await;
    let id = w.requests(1).await[0].id.clone();
    let answer = Answer::Deny {
        note: Some("use the \"trash\"\nplease".into()),
    };
    w.app.answer_request(&id, &answer).unwrap();
    let output = helper.answer().await;
    assert_eq!(decision(&output)["behavior"], "deny");
    assert_eq!(decision(&output)["message"], "use the \"trash\"\nplease");
}

#[tokio::test(flavor = "multi_thread")]
async fn question_answers_reach_the_agent() {
    let w = World::new().await;
    let input = json!({ "questions": [{
        "question": "Which database?", "header": "DB", "multiSelect": false,
        "options": [
            { "label": "Postgres", "description": "" },
            { "label": "SQLite", "description": "" },
        ],
    }]});
    let event = permission("s", "AskUserQuestion", input.clone());
    let helper = w.hook("claude-code", &event).await;
    let id = w.requests(1).await[0].id.clone();
    let answers = vec![QuestionAnswer {
        question: "Which database?".into(),
        answers: vec!["SQLite".into()],
    }];
    w.app
        .answer_request(&id, &Answer::Questions { answers })
        .unwrap();
    let output = helper.answer().await;
    let updated = &decision(&output)["updatedInput"];
    assert_eq!(updated["questions"], input["questions"]);
    assert_eq!(updated["answers"], json!({ "Which database?": "SQLite" }));
}

#[tokio::test(flavor = "multi_thread")]
async fn answer_in_app_gives_the_prompt_back() {
    let w = World::new().await;
    let helper = w.hook("codex", &bash("s", "ls")).await;
    let id = w.requests(1).await[0].id.clone();
    w.app.answer_request(&id, &Answer::AnswerInApp).unwrap();
    helper.says_nothing().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn identical_requests_go_to_the_right_helper() {
    let w = World::new().await;
    let first = w.hook("claude-code", &bash("s", "make")).await;
    let first_id = w.requests(1).await[0].id.clone();
    let second = w.hook("claude-code", &bash("s", "make")).await;
    let requests = w.requests(2).await;
    let second_id = requests.iter().find(|r| r.id != first_id).unwrap();
    w.app
        .answer_request(&second_id.id, &Answer::Deny { note: None })
        .unwrap();
    assert_eq!(decision(&second.answer().await)["behavior"], "deny");
    assert_eq!(w.requests(1).await[0].id, first_id);
    w.app.answer_request(&first_id, &Answer::AllowOnce).unwrap();
    assert_eq!(decision(&first.answer().await)["behavior"], "allow");
}

#[tokio::test(flavor = "multi_thread")]
async fn many_at_once_are_not_mixed_up() {
    let w = World::new().await;
    let mut helpers = vec![];
    for i in 0..20 {
        let event = bash(&format!("s{}", i % 4), &format!("echo {i}"));
        helpers.push((i, w.hook("claude-code", &event).await));
    }
    for request in w.requests(20).await {
        let RequestBody::Command { command, .. } = &request.body else {
            panic!()
        };
        let note = Some(command.clone());
        w.app
            .answer_request(&request.id, &Answer::Deny { note })
            .unwrap();
    }
    for (i, helper) in helpers {
        let output = helper.answer().await;
        assert_eq!(decision(&output)["message"], format!("echo {i}"));
    }
}

// ---- things go wrong -----------------------------------------------------

#[tokio::test(flavor = "multi_thread")]
async fn without_the_app_nothing_is_printed_or_delayed() {
    let tmp = tempfile::tempdir().unwrap();
    let started = Instant::now();
    let helper = Helper::hook(
        &tmp.path().join("aw"),
        "claude-code",
        bash("s", "ls").to_string().as_bytes(),
    )
    .await;
    helper.says_nothing().await;
    assert!(started.elapsed() < Duration::from_secs(2));
    assert!(!tmp.path().join("aw").exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_closing_app_gives_the_prompt_back() {
    let w = World::new().await;
    let helper = w.hook("claude-code", &bash("s", "ls")).await;
    w.requests(1).await;
    drop(w.app);
    helper.says_nothing().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_killed_helper_withdraws_its_request() {
    let w = World::new().await;
    let mut helper = w.hook("claude-code", &bash("s", "ls")).await;
    let id = w.requests(1).await[0].id.clone();
    helper.0.kill().await.unwrap();
    w.requests(0).await;
    let late = w.app.answer_request(&id, &Answer::AllowOnce).unwrap_err();
    assert_eq!(late.code, ErrorCode::RequestGone);
}

#[tokio::test(flavor = "multi_thread")]
async fn answering_twice_is_refused() {
    let w = World::new().await;
    let helper = w.hook("claude-code", &bash("s", "ls")).await;
    let id = w.requests(1).await[0].id.clone();
    w.app
        .answer_request(&id, &Answer::Deny { note: None })
        .unwrap();
    let late = w.app.answer_request(&id, &Answer::AllowOnce).unwrap_err();
    assert_eq!(late.code, ErrorCode::RequestGone);
    assert_eq!(decision(&helper.answer().await)["behavior"], "deny");
}

#[tokio::test(flavor = "multi_thread")]
async fn hold_times_differ_per_agent() {
    let w = World::new().await;
    let claude = w.hook("claude-code", &bash("a", "ls")).await;
    w.requests(1).await;
    let codex = w.hook("codex", &bash("b", "ls")).await;
    w.requests(2).await;

    w.clock.advance(60_000);
    w.app.tick();
    codex.says_nothing().await;
    let requests = w.requests(2).await;
    let notice = requests.iter().find(|r| r.agent == AgentKind::Codex);
    assert_eq!(
        notice.unwrap().body,
        RequestBody::Notice {
            message: "Waiting for your answer in Codex".into()
        }
    );

    w.clock.advance(480_000);
    w.app.tick();
    claude.says_nothing().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn bad_input_is_ignored() {
    let w = World::new().await;
    let too_long = format!("{{\"a\":\"{}\"}}", "x".repeat(4 * 1024 * 1024));
    let inputs: [&[u8]; 7] = [
        b"",
        b"not json",
        b"[1]",
        b"\xff\xfe\x00",
        b"{}",
        b"{\"hook_event_name\":\"PermissionRequest\"}",
        too_long.as_bytes(),
    ];
    for input in inputs {
        Helper::hook(&w.home(), "claude-code", input)
            .await
            .says_nothing()
            .await;
    }
    for args in [
        &["hook"][..],
        &["hook", "--agent"],
        &["hook", "--agent", "nope"],
    ] {
        let mut child = command(&w.home(), args).spawn().unwrap();
        drop(child.stdin.take());
        Helper(child).says_nothing().await;
    }
    assert_eq!(w.app.get_snapshot().sessions, []);
    // Still in good health.
    let _helper = w.hook("claude-code", &bash("s", "ls")).await;
    w.requests(1).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_stdin_that_never_closes_does_not_hang() {
    let w = World::new().await;
    let mut child = command(&w.home(), &["hook", "--agent", "claude-code"])
        .spawn()
        .unwrap();
    let _open = child.stdin.take().unwrap();
    Helper(child).says_nothing().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn large_requests_arrive_whole() {
    let w = World::new().await;
    let command = format!("echo {}", "\u{e9}x".repeat(500_000));
    let _helper = w.hook("claude-code", &bash("s", &command)).await;
    let request = w.requests(1).await.remove(0);
    assert!(matches!(request.body, RequestBody::Command { command: c, .. } if c == command));
}

// ---- status, app functions -------------------------------------------------

#[tokio::test(flavor = "multi_thread")]
async fn status_events_never_wait() {
    let w = World::new().await;
    let event = json!({ "session_id": "s", "cwd": "/work/shop",
        "hook_event_name": "UserPromptSubmit", "prompt": "secret prompt" });
    w.hook("claude-code", &event).await.says_nothing().await;
    let snapshot = w
        .until(|s| {
            s.sessions
                .first()
                .is_some_and(|s| s.state == SessionState::Working)
        })
        .await;
    assert!(!serde_json::to_string(&snapshot)
        .unwrap()
        .contains("secret prompt"));

    // Gemini cannot be answered, so its helper must not wait either.
    let event = json!({ "session_id": "g", "hook_event_name": "Notification",
        "notification_type": "ToolPermission", "message": "Run ls?" });
    w.hook("gemini-cli", &event).await.says_nothing().await;
    let requests = w.requests(1).await;
    assert!(!requests[0].capabilities.approve);

    let id = &requests[0].session_id;
    w.app.open_session(id).await.unwrap();
    let opened = w.opener.0.lock().unwrap().clone();
    assert!(opened[0].ancestors.contains(&std::process::id()));
    let gone = w.app.open_session("nope").await.unwrap_err();
    assert_eq!(gone.code, ErrorCode::RequestGone);
}

#[tokio::test(flavor = "multi_thread")]
async fn do_not_disturb_and_pause_give_prompts_back() {
    let w = World::new().await;
    let helper = w.hook("claude-code", &bash("s", "ls")).await;
    w.requests(1).await;
    let settings = w
        .app
        .update_settings(&json!({ "doNotDisturb": true }))
        .unwrap();
    assert!(settings.do_not_disturb);
    helper.says_nothing().await;
    // New ones too.
    let helper = w.hook("claude-code", &bash("s", "ls")).await;
    helper.says_nothing().await;

    w.app
        .update_settings(&json!({ "doNotDisturb": false }))
        .unwrap();
    let helper = w.hook("claude-code", &bash("s", "pwd")).await;
    w.until(|s| s.requests.iter().any(|r| r.capabilities.approve))
        .await;
    w.app.set_paused(true);
    helper.says_nothing().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_test_request_takes_the_real_way() {
    let w = World::new().await;
    timeout(LONG, w.app.send_test_request())
        .await
        .unwrap()
        .unwrap();
    let requests = w.app.get_snapshot().requests;
    assert_eq!(requests.len(), 1);
    assert!(requests[0].is_test);
    w.app
        .answer_request(&requests[0].id, &Answer::AllowOnce)
        .unwrap();
    let after = w.requests(0).await;
    assert_eq!(after, []);
    assert_eq!(w.app.get_snapshot().sessions, []);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_missing_helper_fails_the_test_request() {
    let tmp = tempfile::tempdir().unwrap();
    let clock = Arc::new(ManualClock::new(1));
    let opener = Arc::new(FakeOpener::default());
    let app = App::start(config(tmp.path(), "/nowhere/helper", clock, opener))
        .await
        .unwrap();
    let e = app.send_test_request().await.unwrap_err();
    assert_eq!(e.code, ErrorCode::Io);
}

#[tokio::test(flavor = "multi_thread")]
async fn only_one_app_runs_and_a_restart_works() {
    let w = World::new().await;
    let again = || config(w.tmp.path(), HELPER, w.clock.clone(), w.opener.clone());
    assert!(matches!(
        App::start(again()).await,
        Err(StartError::AlreadyRunning)
    ));
    // The refused start did not break the first one.
    let helper = w.hook("claude-code", &bash("s", "ls")).await;
    w.requests(1).await;
    let revision = w.app.get_snapshot().revision;
    let next = again();
    w.app.stop().await;
    helper.says_nothing().await;
    w.clock.advance(1000);
    let app = App::start(next).await.unwrap();
    assert!(app.get_snapshot().revision > revision);
}

#[tokio::test(flavor = "multi_thread")]
async fn version() {
    let output = Command::new(HELPER)
        .arg("--version")
        .output()
        .await
        .unwrap();
    let text = String::from_utf8(output.stdout).unwrap();
    assert_eq!(
        text.trim(),
        format!("agentwidget-hook {}", env!("CARGO_PKG_VERSION"))
    );
}

// ---- browser ---------------------------------------------------------------

/// Plays the browser: speaks native messaging with the helper.
struct Browser {
    child: Child,
    stdin: ChildStdin,
    stdout: ChildStdout,
}

impl Browser {
    fn start(home: &Path, args: &[&str]) -> Self {
        let mut child = command(home, args).spawn().unwrap();
        Self {
            stdin: child.stdin.take().unwrap(),
            stdout: child.stdout.take().unwrap(),
            child,
        }
    }

    async fn send(&mut self, message: &Value) {
        let body = message.to_string();
        let length = (body.len() as u32).to_le_bytes();
        self.stdin.write_all(&length).await.unwrap();
        self.stdin.write_all(body.as_bytes()).await.unwrap();
    }

    async fn receive(&mut self) -> Value {
        let read = async {
            let length = self.stdout.read_u32_le().await.unwrap();
            let mut body = vec![0; length as usize];
            self.stdout.read_exact(&mut body).await.unwrap();
            serde_json::from_slice(&body).unwrap()
        };
        timeout(LONG, read).await.expect("no message")
    }

    async fn receive_until(&mut self, condition: impl Fn(&Value) -> bool) -> Value {
        loop {
            let message = self.receive().await;
            if condition(&message) {
                return message;
            }
        }
    }
}

fn tabs(title: &str) -> Value {
    json!({ "kind": "web_sessions", "sessions": [
        { "tabId": 7, "agent": "chatgpt-web", "title": title, "state": "working", "since": 5 }
    ]})
}

const EXTENSION: &str = "chrome-extension://abcdefghijklmnopabcdefghijklmnop/";

#[tokio::test(flavor = "multi_thread")]
async fn browser_tabs_and_local_sessions_are_exchanged() {
    let w = World::new().await;
    let mut browser = Browser::start(&w.home(), &[EXTENSION, "--parent-window=0"]);
    let first = browser.receive().await;
    assert_eq!(
        (first["kind"].as_str(), &first["sessions"]),
        (Some("web_snapshot"), &json!([]))
    );
    browser.send(&json!({ "kind": "web_hello", "v": 1 })).await;
    browser.send(&tabs("Trip")).await;
    let snapshot = w.until(|s| s.sessions.len() == 1).await;
    assert!(snapshot.extension_connected);
    assert_eq!(snapshot.sessions[0].agent, AgentKind::ChatgptWeb);

    w.app.open_session(&snapshot.sessions[0].id).await.unwrap();
    let focus = browser.receive_until(|m| m["kind"] != "web_snapshot").await;
    assert_eq!(focus, json!({ "kind": "focus_tab", "tabId": 7 }));

    // The browser hears about local agents, but never what they ask.
    let _helper = w.hook("claude-code", &bash("s", "cat top-secret")).await;
    let message = browser
        .receive_until(|m| m["sessions"][0]["state"] == "needs_you")
        .await;
    assert_eq!(message["sessions"].as_array().unwrap().len(), 1);
    assert!(!message.to_string().contains("top-secret"), "{message}");
    let event = json!({ "session_id": "t", "cwd": "/work/shop", "hook_event_name": "PreToolUse",
        "tool_name": "Bash", "tool_input": { "command": "cat top-secret" } });
    w.hook("claude-code", &event).await.says_nothing().await;
    let message = browser
        .receive_until(|m| m["sessions"][1]["step"] == "Running a command")
        .await;
    assert_eq!(message["sessions"][1]["title"], "shop");
    for text in ["top-secret", "/work"] {
        assert!(!message.to_string().contains(text), "{message}");
    }

    // Closing the browser ends the helper and removes its chats.
    drop(browser.stdin);
    let status = timeout(LONG, browser.child.wait()).await.unwrap().unwrap();
    assert!(status.success());
    let snapshot = w.until(|s| !s.extension_connected).await;
    assert_eq!(snapshot.sessions.len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_browser_host_survives_app_restarts() {
    let tmp = tempfile::tempdir().unwrap();
    let clock = Arc::new(ManualClock::new(1_000));
    let opener = Arc::new(FakeOpener::default());
    let start = || App::start(config(tmp.path(), HELPER, clock.clone(), opener.clone()));

    let closed = json!({ "kind": "desktop_closed" });

    // The app is not running yet.
    let mut browser = Browser::start(&tmp.path().join("aw"), &["native-host"]);
    assert_eq!(browser.receive().await, closed);
    browser.send(&tabs("Early")).await;
    // Time for two more failed tries, which must stay silent.
    tokio::time::sleep(Duration::from_millis(2500)).await;
    let app = start().await.unwrap();
    until(&app, |s| s.sessions.len() == 1).await;
    let event = json!({ "session_id": "s", "hook_event_name": "UserPromptSubmit" });
    Helper::hook(
        &tmp.path().join("aw"),
        "claude-code",
        event.to_string().as_bytes(),
    )
    .await
    .says_nothing()
    .await;
    let next = browser.receive().await;
    assert_eq!(next["kind"], "web_snapshot");
    browser
        .receive_until(|m| m["sessions"].as_array().is_some_and(|s| s.len() == 1))
        .await;

    app.stop().await;
    assert_eq!(browser.receive().await, closed);

    // Tabs are told again without the browser doing anything.
    let app = start().await.unwrap();
    let snapshot = until(&app, |s| s.sessions.len() == 1).await;
    assert!(snapshot.extension_connected);
    assert_eq!(browser.receive().await["kind"], "web_snapshot");
    app.stop().await;
    assert_eq!(browser.receive().await, closed);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_browser_host_only_relays_browser_messages() {
    let w = World::new().await;
    let mut browser = Browser::start(&w.home(), &["native-host"]);
    let hook = json!({ "kind": "hook", "v": 1, "agent": "claude-code", "event": bash("s", "ls"),
        "origin": {}, "sentAt": 1, "wantsReply": true, "isTest": false });
    browser.send(&hook).await;
    browser.send(&json!({ "kind": "answer", "id": "x" })).await;
    browser.send(&json!("junk")).await;
    browser.send(&tabs("After")).await;
    let snapshot = w.until(|s| !s.sessions.is_empty()).await;
    assert_eq!(snapshot.sessions.len(), 1);
    assert_eq!(snapshot.sessions[0].agent, AgentKind::ChatgptWeb);
    assert_eq!(snapshot.requests, []);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_huge_browser_frame_ends_the_host() {
    let w = World::new().await;
    let mut browser = Browser::start(&w.home(), &["native-host"]);
    browser
        .stdin
        .write_all(&u32::MAX.to_le_bytes())
        .await
        .unwrap();
    let status = timeout(LONG, browser.child.wait()).await.unwrap().unwrap();
    assert!(status.success());
}

// ---- raw socket ------------------------------------------------------------

#[cfg(unix)]
mod raw_socket {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use tokio::{
        io::{AsyncBufReadExt, BufReader},
        net::UnixStream,
    };

    fn socket(w: &World) -> PathBuf {
        aw_platform::paths::socket_path(&w.home()).into()
    }

    async fn connect(w: &World) -> UnixStream {
        UnixStream::connect(socket(w)).await.unwrap()
    }

    fn hook_line(agent: &str, event: &Value) -> String {
        let hook = json!({ "kind": "hook", "v": 1, "agent": agent, "event": event,
            "origin": {}, "sentAt": 1, "wantsReply": true, "isTest": false });
        format!("{hook}\n")
    }

    /// Everything the app sends until it hangs up.
    async fn rest(mut stream: UnixStream) -> String {
        let mut text = vec![];
        // Hanging up on unread input can show as a reset. Either way it is over.
        let _ = timeout(LONG, stream.read_to_end(&mut text))
            .await
            .expect("still connected");
        String::from_utf8(text).unwrap()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn files_are_private() {
        let w = World::new().await;
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&socket(&w)), 0o600);
        assert_eq!(mode(socket(&w).parent().unwrap()), 0o700);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn wrong_first_messages_are_refused() {
        let w = World::new().await;
        let _helper = w.hook("claude-code", &bash("s", "ls")).await;
        let id = w.requests(1).await[0].id.clone();
        let answer =
            json!({ "kind": "answer", "requestId": id, "answer": { "type": "allow_once" } });
        let old = hook_line("claude-code", &bash("x", "ls")).replace("\"v\":1", "\"v\":99");
        for line in [
            format!("{answer}\n"),
            "garbage\n".into(),
            "\n".into(),
            format!("{}\n", tabs("no hello")),
            "{\"kind\":\"web_hello\",\"v\":99}\n".into(),
            old,
            hook_line("chatgpt-web", &bash("x", "ls")),
            "x".repeat(4 * 1024 * 1024 + 2),
        ] {
            let mut stream = connect(&w).await;
            let _ = stream.write_all(line.as_bytes()).await;
            assert_eq!(rest(stream).await, "");
        }
        let snapshot = w.app.get_snapshot();
        assert_eq!(snapshot.sessions.len(), 1);
        assert_eq!(snapshot.requests[0].id, id);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_browser_cannot_send_hooks() {
        let w = World::new().await;
        let mut stream = connect(&w).await;
        let hello = "{\"kind\":\"web_hello\",\"v\":1}\n";
        stream.write_all(hello.as_bytes()).await.unwrap();
        w.until(|s| s.extension_connected).await;
        let line = hook_line("claude-code", &bash("x", "ls"));
        stream.write_all(line.as_bytes()).await.unwrap();
        assert!(!rest(stream).await.contains("reply"));
        let snapshot = w.until(|s| !s.extension_connected).await;
        assert_eq!((snapshot.sessions, snapshot.requests), (vec![], vec![]));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_hook_gets_one_message_only() {
        let w = World::new().await;
        let mut stream = connect(&w).await;
        let line = hook_line("claude-code", &bash("s", "ls"));
        stream.write_all(line.as_bytes()).await.unwrap();
        let id = w.requests(1).await[0].id.clone();
        let answer =
            json!({ "kind": "answer", "requestId": id, "answer": { "type": "allow_once" } });
        stream
            .write_all(format!("{answer}\n").as_bytes())
            .await
            .unwrap();
        assert_eq!(rest(stream).await, "");
        w.requests(0).await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_leftover_socket_file_is_replaced() {
        let tmp = tempfile::tempdir().unwrap();
        let path = PathBuf::from(aw_platform::paths::socket_path(&tmp.path().join("aw")));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        drop(std::os::unix::net::UnixListener::bind(&path).unwrap());
        assert!(path.exists());
        let clock = Arc::new(ManualClock::new(1));
        let opener = Arc::new(FakeOpener::default());
        let app = App::start(config(tmp.path(), HELPER, clock, opener))
            .await
            .unwrap();
        UnixStream::connect(&path).await.unwrap();
        app.stop().await;
        assert!(!path.exists());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_browser_host_decides_itself_that_the_app_is_closed() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("aw");
        let path = PathBuf::from(aw_platform::paths::socket_path(&home));
        aw_platform::security::ensure_private_dir(&home).unwrap();
        aw_platform::security::ensure_private_dir(path.parent().unwrap()).unwrap();
        let listener = tokio::net::UnixListener::bind(&path).unwrap();
        let mut browser = Browser::start(&home, &["native-host"]);
        let (mut app, _) = timeout(LONG, listener.accept()).await.unwrap().unwrap();
        let lines = concat!(
            r#"{"kind":"desktop_closed"}"#,
            "\n",
            r#"{"kind":"focus_tab","tabId":1}"#,
            "\n"
        );
        app.write_all(lines.as_bytes()).await.unwrap();
        assert_eq!(browser.receive().await["kind"], "focus_tab");
        drop(app);
        assert_eq!(browser.receive().await["kind"], "desktop_closed");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_silent_app_does_not_make_status_events_wait() {
        // A listener that never accepts, like an app that hangs.
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("aw");
        let path = PathBuf::from(aw_platform::paths::socket_path(&home));
        aw_platform::security::ensure_private_dir(&home).unwrap();
        aw_platform::security::ensure_private_dir(path.parent().unwrap()).unwrap();
        let _listener = std::os::unix::net::UnixListener::bind(&path).unwrap();
        let event = json!({ "session_id": "s", "hook_event_name": "Stop",
            "last_assistant_message": "y".repeat(1_000_000) });
        let started = Instant::now();
        Helper::hook(&home, "claude-code", event.to_string().as_bytes())
            .await
            .says_nothing()
            .await;
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    /// macOS cannot say who sent a message once the sender hung up, so the app hangs up first.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_status_event_stays_until_the_app_took_it() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("aw");
        let path = PathBuf::from(aw_platform::paths::socket_path(&home));
        aw_platform::security::ensure_private_dir(&home).unwrap();
        aw_platform::security::ensure_private_dir(path.parent().unwrap()).unwrap();
        let listener = tokio::net::UnixListener::bind(&path).unwrap();
        let event = json!({ "session_id": "s", "hook_event_name": "Stop" });
        let helper = Helper::hook(&home, "claude-code", event.to_string().as_bytes()).await;
        let (app, _) = timeout(LONG, listener.accept()).await.unwrap().unwrap();
        let mut lines = BufReader::new(app).lines();
        assert!(lines.next_line().await.unwrap().unwrap().contains("Stop"));
        let hung_up = timeout(Duration::from_millis(100), lines.next_line()).await;
        assert!(hung_up.is_err(), "the helper left first");
        drop(lines);
        helper.says_nothing().await;
    }

    /// kill -9 on the agent leaves the helper behind. The app notices and lets it go.
    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_killed_agent_takes_its_request_along() {
        let w = World::new().await;
        // A shell under another name counts as an agent.
        let agent = w.tmp.path().join("fakeagent");
        std::os::unix::fs::symlink("/bin/bash", &agent).unwrap();
        let event = w.tmp.path().join("event.json");
        std::fs::write(&event, bash("s", "ls").to_string()).unwrap();
        let mut agent = Command::new(agent)
            .arg("-c")
            .arg("\"$HELPER\" hook --agent claude-code < \"$EVENT\"; echo over")
            .env("HELPER", HELPER)
            .env("EVENT", &event)
            .env("AGENTWIDGET_HOME", w.home())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        w.requests(1).await;
        agent.kill().await.unwrap();
        w.requests(0).await;
        // The orphan holds the other end of the pipe, so this also proves that it ended.
        let mut left = String::new();
        let mut stdout = agent.stdout.take().unwrap();
        timeout(LONG, stdout.read_to_string(&mut left))
            .await
            .expect("the helper lives on")
            .unwrap();
        assert_eq!(left, "");
    }
}
