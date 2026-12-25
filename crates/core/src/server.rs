//! The local socket. The first line decides the role: a hook, which may wait for one reply, or
//! the browser's native host. No message can carry an answer, so only the app window decides.

use crate::{
    adapters::{generic_step, Phase},
    app::Shared,
    state::{is_web, Hook},
};
use aw_protocol::{AgentKind, ClientMessage, ServerMessage, MAX_LINE_BYTES, PROTOCOL_VERSION};
use std::{io, path::Path, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    sync::{mpsc, oneshot},
    task::JoinSet,
    time::timeout,
};

const FIRST_LINE: Duration = Duration::from_secs(10);
const WRITE: Duration = Duration::from_secs(5);
/// After a reply, let the helper hang up first so no bytes are lost.
const HANG_UP: Duration = Duration::from_secs(2);

/// Accepts connections until dropped. Dropping it closes every connection, which makes each
/// waiting helper print nothing.
pub async fn serve(mut listener: Listener, shared: Arc<Shared>) {
    let mut connections = JoinSet::new();
    let mut next_id = 0;
    loop {
        tokio::select! {
            stream = listener.accept() => match stream {
                Ok(stream) => {
                    next_id += 1;
                    connections.spawn(connection(stream, shared.clone(), next_id));
                }
                // Out of file handles, or a client that left at once. Neither is fatal.
                Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
            },
            Some(_) = connections.join_next() => {}
        }
    }
}

async fn connection<S: AsyncRead + AsyncWrite>(stream: S, shared: Arc<Shared>, id: u64) {
    let (reader, writer) = tokio::io::split(stream);
    let (mut lines, mut writer) = (Lines::new(reader), writer);
    let Ok(Some(first)) = timeout(FIRST_LINE, lines.next()).await else {
        return;
    };
    match first {
        ClientMessage::Hook {
            v,
            agent,
            event,
            origin,
            sent_at,
            wants_reply,
            is_test,
        } if v == PROTOCOL_VERSION && !is_web(agent) => {
            let can_open = shared.opener.can_open(&origin);
            let hook = Hook::read(agent, &event, origin, sent_at, is_test, can_open);
            drop(event);
            hook_connection(&shared, &mut lines, &mut writer, hook, wants_reply).await;
        }
        ClientMessage::WebHello { v } if v == PROTOCOL_VERSION => {
            let web = WebConnection::open(&shared, id);
            web.run(&mut lines, &mut writer).await;
        }
        _ => {}
    }
}

async fn hook_connection(
    shared: &Shared,
    lines: &mut Lines<impl AsyncRead + Unpin>,
    writer: &mut (impl AsyncWrite + Unpin),
    hook: Option<Hook>,
    wants_reply: bool,
) {
    let test = hook
        .as_ref()
        .filter(|h| h.is_test)
        .map(|h| h.update.session.clone());
    let is_opening = hook.as_ref().is_some_and(|h| {
        h.agent == AgentKind::Codex && matches!(h.update.phase, Phase::Start | Phase::Prompt)
    });
    let (reply, mut answer) = oneshot::channel();
    let waiting = hook.and_then(|hook| {
        let reply = wants_reply.then_some(reply);
        shared.change(|store, now| store.hook(now, hook, reply))
    });
    if let Some(session) = test.filter(|_| waiting.is_some()) {
        shared.test_arrived(&session);
    }
    if is_opening {
        shared.locate_codex();
    }
    if !wants_reply {
        return;
    }
    let stdout = tokio::select! {
        biased;
        // The sender is dropped only when nobody will ever answer.
        answer = &mut answer => answer.unwrap_or(None),
        // Hung up, or sent more than a hook may. Either way the request is over.
        _ = lines.next() => {
            if let Some(id) = waiting {
                shared.change(|store, _| store.helper_gone(&id));
            }
            return;
        }
    };
    if send(writer, &ServerMessage::Reply { stdout }).await.is_ok() {
        let _ = timeout(HANG_UP, lines.next()).await;
    }
}

/// Registers a browser connection and cleans up however the connection ends.
struct WebConnection<'a> {
    shared: &'a Shared,
    id: u64,
    outgoing: mpsc::UnboundedReceiver<ServerMessage>,
}

impl<'a> WebConnection<'a> {
    fn open(shared: &'a Shared, id: u64) -> Self {
        let (sender, outgoing) = mpsc::unbounded_channel();
        shared.browsers().insert(id, sender);
        shared.change(|store, _| store.web_connected(id));
        Self {
            shared,
            id,
            outgoing,
        }
    }

    async fn run(
        mut self,
        lines: &mut Lines<impl AsyncRead + Unpin>,
        writer: &mut (impl AsyncWrite + Unpin),
    ) {
        let mut snapshots = self.shared.snapshots.subscribe();
        let mut last_sent = None;
        loop {
            let snapshot = snapshots.borrow_and_update().clone();
            let mut sessions = snapshot.sessions.clone();
            sessions.retain(|s| !is_web(s.agent));
            // The browser only needs to know who is busy, not with what.
            for session in &mut sessions {
                session.cwd = None;
                let step = session.step.as_deref().and_then(generic_step);
                session.step = step.map(Into::into);
            }
            if last_sent.as_ref() != Some(&sessions) {
                let message = ServerMessage::WebSnapshot {
                    revision: snapshot.revision,
                    sessions: sessions.clone(),
                };
                if send(writer, &message).await.is_err() {
                    return;
                }
                last_sent = Some(sessions);
            }
            tokio::select! {
                line = lines.next() => match line {
                    Some(ClientMessage::WebSessions { sessions }) => {
                        self.shared.change(|store, _| store.web_sessions(self.id, sessions));
                    }
                    Some(ClientMessage::WebHello { .. }) => {}
                    // A browser may not act as an agent.
                    Some(ClientMessage::Hook { .. }) | None => return,
                },
                Some(message) = self.outgoing.recv() => {
                    if send(writer, &message).await.is_err() {
                        return;
                    }
                }
                changed = snapshots.changed() => if changed.is_err() {
                    return;
                },
            }
        }
    }
}

impl Drop for WebConnection<'_> {
    fn drop(&mut self) {
        self.shared.browsers().remove(&self.id);
        self.shared.change(|store, _| store.web_closed(self.id));
    }
}

async fn send(writer: &mut (impl AsyncWrite + Unpin), message: &ServerMessage) -> io::Result<()> {
    let mut line = serde_json::to_vec(message)?;
    line.push(b'\n');
    timeout(WRITE, async {
        writer.write_all(&line).await?;
        writer.flush().await
    })
    .await?
}

/// Reads one message per line. `None` means the connection is over: closed, a line that is too
/// long, or not a message we know.
struct Lines<R> {
    reader: R,
    buffer: Vec<u8>,
    /// Bytes of `buffer` already searched for a line break.
    searched: usize,
}

impl<R: AsyncRead + Unpin> Lines<R> {
    fn new(reader: R) -> Self {
        Self {
            reader,
            buffer: vec![],
            searched: 0,
        }
    }

    /// Safe to cancel: what was read stays in the buffer.
    async fn next(&mut self) -> Option<ClientMessage> {
        loop {
            let found = self.buffer[self.searched..]
                .iter()
                .position(|b| *b == b'\n');
            if let Some(length) = found.map(|at| self.searched + at) {
                if length > MAX_LINE_BYTES {
                    return None;
                }
                let message = serde_json::from_slice(&self.buffer[..length]).ok();
                self.buffer.drain(..=length);
                self.searched = 0;
                return message;
            }
            self.searched = self.buffer.len();
            if self.searched > MAX_LINE_BYTES {
                return None;
            }
            self.buffer.reserve(16 * 1024);
            match self.reader.read_buf(&mut self.buffer).await {
                Ok(0) | Err(_) => return None,
                Ok(_) => {}
            }
        }
    }
}

pub use platform::Listener;

#[cfg(unix)]
mod platform {
    use super::*;
    use aw_platform::security::{current_uid, ensure_private_dir};
    use std::{
        fs::{self, File, TryLockError},
        os::unix::fs::PermissionsExt,
        path::PathBuf,
        time::Instant,
    };
    use tokio::net::{UnixListener, UnixStream};

    const CLOSING: Duration = Duration::from_secs(1);

    pub struct Listener {
        socket: UnixListener,
        path: PathBuf,
        /// Held as long as we run, so a second app cannot take the socket.
        _lock: File,
    }

    impl Listener {
        /// Fails with `AddrInUse` if another app is running for this home.
        pub async fn bind(home: &Path) -> io::Result<Self> {
            let path = PathBuf::from(aw_platform::paths::socket_path(home));
            let folder = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
            ensure_private_dir(folder)?;
            let lock = File::options()
                .write(true)
                .create(true)
                .truncate(false)
                .open(folder.join("aw.lock"))?;
            // With the lock held, a leftover file is stale unless something still answers there.
            // Without it, an app that is just closing gets a moment to finish.
            let deadline = Instant::now() + CLOSING;
            loop {
                if std::os::unix::net::UnixStream::connect(&path).is_ok() {
                    return Err(io::ErrorKind::AddrInUse.into());
                }
                match lock.try_lock() {
                    Ok(()) => break,
                    Err(TryLockError::WouldBlock) if Instant::now() < deadline => {
                        tokio::time::sleep(Duration::from_millis(20)).await;
                    }
                    Err(TryLockError::WouldBlock) => return Err(io::ErrorKind::AddrInUse.into()),
                    Err(TryLockError::Error(e)) => return Err(e),
                }
            }
            match fs::remove_file(&path) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                _ => {}
            }
            let socket = UnixListener::bind(&path)?;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
            Ok(Self {
                socket,
                path,
                _lock: lock,
            })
        }

        pub async fn accept(&mut self) -> io::Result<UnixStream> {
            let (stream, _) = self.socket.accept().await?;
            if stream.peer_cred()?.uid() != current_uid() {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            Ok(stream)
        }
    }

    impl Drop for Listener {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.path);
        }
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use aw_platform::windows_user::UserOnly;
    use std::ffi::OsString;
    use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
    use windows_sys::Win32::{
        Foundation::{ERROR_ACCESS_DENIED, ERROR_PIPE_BUSY},
        Security::SECURITY_ATTRIBUTES,
    };

    pub struct Listener {
        name: OsString,
        next: NamedPipeServer,
        access: UserOnly,
    }

    impl Listener {
        /// Fails with `AddrInUse` if another app is running for this home.
        pub async fn bind(home: &Path) -> io::Result<Self> {
            let name = aw_platform::paths::socket_path(home);
            let access = UserOnly::new()?;
            let next = create(&name, &access, true).map_err(|e| {
                match e.raw_os_error().map(|c| c as u32) {
                    Some(ERROR_ACCESS_DENIED | ERROR_PIPE_BUSY) => io::ErrorKind::AddrInUse.into(),
                    _ => e,
                }
            })?;
            Ok(Self { name, next, access })
        }

        pub async fn accept(&mut self) -> io::Result<NamedPipeServer> {
            let connected = self.next.connect().await;
            // Have the next one ready before handing this one over, so clients always find it.
            let next = create(&self.name, &self.access, false)?;
            let current = std::mem::replace(&mut self.next, next);
            connected.map(|()| current)
        }
    }

    fn create(name: &OsString, access: &UserOnly, first: bool) -> io::Result<NamedPipeServer> {
        let mut attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: access.as_ptr(),
            bInheritHandle: 0,
        };
        // SAFETY: the attributes and the descriptor they point to outlive the call.
        unsafe {
            ServerOptions::new()
                .first_pipe_instance(first)
                .reject_remote_clients(true)
                .create_with_security_attributes_raw(
                    name,
                    (&mut attributes as *mut SECURITY_ATTRIBUTES).cast(),
                )
        }
    }
}
