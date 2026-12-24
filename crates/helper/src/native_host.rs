//! Relay between the browser extension and the app. It passes on `web_*` messages only.
//!
//! The browser starts us with the extension and closes stdin when it is done. The app may start
//! later or restart, so we keep trying and repeat the last known tab list each time.

use crate::{
    block_on,
    ipc::{self, Stream},
};
use aw_platform::paths::app_home;
use aw_protocol::{ClientMessage, ServerMessage, WebSession, MAX_LINE_BYTES, PROTOCOL_VERSION};
use std::{
    io::{Read, Write},
    path::Path,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    sync::mpsc,
    time::{sleep, timeout},
};

/// Chrome closes the connection if a host sends more than this at once.
const MAX_TO_BROWSER: usize = 1024 * 1024;
const RETRY: Duration = Duration::from_secs(1);
const WRITE: Duration = Duration::from_secs(5);

type Tabs = Vec<WebSession>;

pub fn run() {
    let Some(home) = app_home() else { return };
    let (sender, tabs) = mpsc::unbounded_channel();
    std::thread::spawn(move || {
        while let Some(frame) = read_frame() {
            if let Ok(ClientMessage::WebSessions { sessions }) = serde_json::from_slice(&frame) {
                let _ = sender.send(sessions);
            }
        }
        // The browser is gone, and so is our reason to run.
        std::process::exit(0);
    });
    block_on(relay(&home, tabs));
}

async fn relay(home: &Path, mut tabs: mpsc::UnboundedReceiver<Tabs>) {
    let mut last_tabs: Option<Tabs> = None;
    loop {
        if let Ok(stream) = ipc::connect(home).await {
            let revision = talk(stream, &mut tabs, &mut last_tabs).await;
            // The app closed, so its agents are no longer known.
            if let Some(revision) = revision {
                to_browser(&ServerMessage::WebSnapshot {
                    revision: revision + 1,
                    sessions: vec![],
                });
            }
        }
        let wait = sleep(RETRY);
        tokio::pin!(wait);
        loop {
            tokio::select! {
                () = &mut wait => break,
                Some(update) = tabs.recv() => last_tabs = Some(update),
            }
        }
    }
}

/// Runs until the app hangs up. Returns the last revision it sent, if any.
async fn talk(
    stream: Stream,
    tabs: &mut mpsc::UnboundedReceiver<Tabs>,
    last_tabs: &mut Option<Tabs>,
) -> Option<u64> {
    let (reader, mut writer) = tokio::io::split(stream);
    let mut lines = BufReader::new(reader).lines();
    let mut last_revision = None;

    let hello = ClientMessage::WebHello {
        v: PROTOCOL_VERSION,
    };
    to_app(&mut writer, &hello).await?;
    if let Some(sessions) = last_tabs.clone() {
        to_app(&mut writer, &ClientMessage::WebSessions { sessions }).await?;
    }
    loop {
        tokio::select! {
            line = lines.next_line() => {
                let Ok(Some(line)) = line else { return last_revision };
                match serde_json::from_str(&line) {
                    Ok(message @ ServerMessage::WebSnapshot { revision, .. }) => {
                        last_revision = Some(revision);
                        to_browser(&message);
                    }
                    Ok(message @ ServerMessage::FocusTab { .. }) => to_browser(&message),
                    _ => {}
                }
            }
            Some(sessions) = tabs.recv() => {
                *last_tabs = Some(sessions.clone());
                let message = ClientMessage::WebSessions { sessions };
                if to_app(&mut writer, &message).await.is_none() {
                    return last_revision;
                }
            }
        }
    }
}

async fn to_app(writer: &mut (impl AsyncWrite + Unpin), message: &ClientMessage) -> Option<()> {
    let mut line = serde_json::to_vec(message).ok()?;
    if line.len() > MAX_LINE_BYTES {
        return Some(());
    }
    line.push(b'\n');
    timeout(WRITE, async {
        writer.write_all(&line).await?;
        writer.flush().await
    })
    .await
    .ok()?
    .ok()
}

/// Native messaging frame: length as 4 bytes, then JSON. Too large messages are skipped.
fn to_browser(message: &ServerMessage) {
    let Ok(body) = serde_json::to_vec(message) else {
        return;
    };
    if body.len() > MAX_TO_BROWSER {
        return;
    }
    let mut frame = (body.len() as u32).to_ne_bytes().to_vec();
    frame.extend(body);
    let mut out = std::io::stdout().lock();
    if out.write_all(&frame).and_then(|()| out.flush()).is_err() {
        std::process::exit(0);
    }
}

fn read_frame() -> Option<Vec<u8>> {
    let mut input = std::io::stdin().lock();
    let mut length = [0; 4];
    input.read_exact(&mut length).ok()?;
    let length = u32::from_ne_bytes(length) as usize;
    if length > MAX_LINE_BYTES {
        return None;
    }
    let mut body = vec![0; length];
    input.read_exact(&mut body).ok()?;
    Some(body)
}
