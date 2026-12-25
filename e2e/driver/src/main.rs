//! The real AgentWidget core, driven by the end-to-end tests instead of by a UI.
//!
//! Start: `aw-e2e-driver <path of agentwidget-hook> [codex hold in ms]`
//! In:  {"id":1,"cmd":"connect","agent":"codex"} and so on, one JSON object per line.
//! Out: {"id":1,"ok":...} or {"id":1,"error":...} for each command, {"snapshot":...} on every
//!      change, and {"opened":...} when a session's app would be brought forward.

use aw_core::{opener::Opener, App, Config};
use aw_protocol::{AgentKind, Answer, Origin, UiError};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc};
use tokio::io::{AsyncBufReadExt, BufReader};

/// `println!` locks stdout, so lines never mix.
fn say(value: &Value) {
    println!("{value}");
}

/// Tests must not touch real windows.
struct Recorder;

impl Opener for Recorder {
    fn can_open(&self, _: &Origin) -> bool {
        true
    }
    fn open(&self, origin: &Origin) -> Result<(), UiError> {
        say(&json!({ "opened": origin }));
        Ok(())
    }
}

fn field<T: serde::de::DeserializeOwned>(line: &Value, name: &str) -> Result<T, String> {
    serde_json::from_value(line[name].clone()).map_err(|e| format!("{name}: {e}"))
}

async fn run(app: &App, line: &Value) -> Result<Value, String> {
    let ui = |e: UiError| json!(e).to_string();
    let to = |v: Value| Ok::<_, String>(v);
    match line["cmd"].as_str().unwrap_or_default() {
        "detect" => to(json!(app.detect_agents())),
        "connect" => {
            let agent: AgentKind = field(line, "agent")?;
            let preview = app.preview_connect(agent).map_err(ui)?;
            to(json!(app.connect_agent(agent, &preview.preview_hash).map_err(ui)?))
        }
        "disconnect" => {
            let agent: AgentKind = field(line, "agent")?;
            let preview = app.preview_disconnect(agent).map_err(ui)?;
            to(json!(app.disconnect_agent(agent, &preview.preview_hash).map_err(ui)?))
        }
        "snapshot" => to(json!(app.get_snapshot())),
        "answer" => {
            let (request, answer): (String, Answer) = (field(line, "request")?, field(line, "answer")?);
            app.answer_request(&request, &answer).map_err(ui)?;
            to(Value::Null)
        }
        "settings" => to(json!(app.update_settings(&line["patch"]).map_err(ui)?)),
        "open" => {
            app.open_session(&field::<String>(line, "session")?).await.map_err(ui)?;
            to(Value::Null)
        }
        "seen" => {
            app.mark_seen(&field::<String>(line, "session")?);
            to(Value::Null)
        }
        "test_request" => {
            app.send_test_request().await.map_err(ui)?;
            to(Value::Null)
        }
        other => Err(format!("unknown command {other}")),
    }
}

#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1);
    let helper = PathBuf::from(args.next().expect("path of agentwidget-hook"));
    let mut config = Config::system(helper).expect("a home folder");
    config.opener = Arc::new(Recorder);
    if let Some(ms) = args.next() {
        config.hold.codex = ms.parse().expect("codex hold in ms");
    }
    let app = match App::start(config).await {
        Ok(app) => app,
        Err(e) => return say(&json!({ "fatal": e.to_string() })),
    };
    let mut snapshots = app.subscribe();
    say(&json!({ "ready": true }));
    tokio::spawn(async move {
        loop {
            let snapshot = snapshots.borrow_and_update().clone();
            say(&json!({ "snapshot": *snapshot }));
            if snapshots.changed().await.is_err() {
                return;
            }
        }
    });
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let line: Value = serde_json::from_str(&line).expect("JSON");
        say(&match run(&app, &line).await {
            Ok(ok) => json!({ "id": line["id"], "ok": ok }),
            Err(e) => json!({ "id": line["id"], "error": e }),
        });
    }
    app.stop().await;
}
