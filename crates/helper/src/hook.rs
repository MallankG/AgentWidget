//! One agent event: read it, pass it on, and for permission requests print the answer.

use crate::{block_on, ipc};
use aw_platform::{paths::app_home, process};
use aw_protocol::{AgentKind, ClientMessage, ServerMessage, MAX_LINE_BYTES, PROTOCOL_VERSION};
use serde_json::Value;
use std::{
    io::{Read, Write},
    sync::mpsc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    time::timeout,
};

const READ_STDIN: Duration = Duration::from_secs(3);
const WRITE: Duration = Duration::from_secs(1);
/// How long the app gets to take a message that needs no answer. It hangs up right after.
const TAKEN: Duration = Duration::from_millis(500);
/// Last resort if the app hangs. Normally it lets go much earlier, also when the agent dies.
const LONGEST_WAIT: Duration = Duration::from_secs(590);

pub fn run(agent: AgentKind, is_test: bool) {
    if let Some(stdout) = ask(agent, is_test) {
        // One write, so the agent never sees half an answer.
        let mut line = stdout.to_string();
        line.push('\n');
        let mut out = std::io::stdout().lock();
        let _ = out.write_all(line.as_bytes()).and_then(|()| out.flush());
    }
}

/// None for every kind of failure.
fn ask(agent: AgentKind, is_test: bool) -> Option<Value> {
    let input = read_stdin()?;
    let input = input.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&input);
    let event: Value = serde_json::from_slice(input).ok()?;
    if !event.is_object() {
        return None;
    }
    let wants_reply = matches!(agent, AgentKind::ClaudeCode | AgentKind::Codex)
        && event.get("hook_event_name").and_then(Value::as_str) == Some("PermissionRequest");
    let message = ClientMessage::Hook {
        v: PROTOCOL_VERSION,
        agent,
        event,
        origin: process::origin(agent),
        sent_at: now(),
        wants_reply,
        is_test,
    };
    let mut line = serde_json::to_vec(&message).ok()?;
    if line.len() > MAX_LINE_BYTES {
        return None;
    }
    line.push(b'\n');
    block_on(exchange(line, wants_reply))?
}

async fn exchange(line: Vec<u8>, wants_reply: bool) -> Option<Value> {
    let mut stream = ipc::connect(&app_home()?).await.ok()?;
    timeout(WRITE, async {
        stream.write_all(&line).await?;
        stream.flush().await
    })
    .await
    .ok()?
    .ok()?;
    if !wants_reply {
        // macOS cannot tell the app who we are once we have hung up, and the app then refuses
        // the message. So let the app hang up first.
        if cfg!(unix) {
            let _ = timeout(TAKEN, stream.read(&mut [0])).await;
        }
        return None;
    }
    let mut lines = BufReader::new(stream).lines();
    let reply = tokio::select! {
        reply = lines.next_line() => reply.ok()??,
        () = tokio::time::sleep(LONGEST_WAIT) => return None,
    };
    match serde_json::from_str(&reply).ok()? {
        ServerMessage::Reply { stdout } => stdout,
        _ => None,
    }
}

/// On a thread of its own, because the agent may never close our stdin.
fn read_stdin() -> Option<Vec<u8>> {
    let (done, input) = mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = vec![];
        let read = std::io::stdin()
            .lock()
            .take(MAX_LINE_BYTES as u64 + 1)
            .read_to_end(&mut bytes);
        let _ = done.send(read.ok().map(|_| bytes));
    });
    input
        .recv_timeout(READ_STDIN)
        .ok()?
        .filter(|bytes| bytes.len() <= MAX_LINE_BYTES)
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}
