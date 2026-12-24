//! The one object the desktop shell talks to. Methods match the Tauri commands in
//! docs/ARCHITECTURE.md.

use crate::{
    clock::{Clock, SystemClock},
    error,
    installer::{Environment, Installer},
    native_host,
    opener::{Opener, SystemOpener},
    server::{serve, Listener},
    settings::SettingsStore,
    state::{HoldTimes, OpenTarget, Presence, Store},
};
use aw_protocol::{
    AgentKind, AgentSetup, Answer, ErrorCode, ServerMessage, Settings, SetupPreview, Snapshot,
    UiError,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fmt, io,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};
use tokio::{
    io::AsyncWriteExt,
    process::Command,
    sync::{mpsc, oneshot, watch},
    task::JoinHandle,
    time::{interval, timeout, MissedTickBehavior},
};

/// How often timers run, and every how many of those the agent processes are checked.
const TICK: Duration = Duration::from_secs(1);
const TICKS_PER_PROCESS_CHECK: u32 = 5;
const TEST_ARRIVES: Duration = Duration::from_secs(5);

pub struct Config {
    /// AgentWidget's own folder.
    pub home: PathBuf,
    /// Full path of the `agentwidget-hook` program.
    pub helper: PathBuf,
    /// Where the agents keep their settings.
    pub environment: Environment,
    pub clock: Arc<dyn Clock>,
    pub opener: Arc<dyn Opener>,
    pub hold: HoldTimes,
}

impl Config {
    /// The real thing. None if the user has no home folder.
    pub fn system(helper: PathBuf) -> Option<Self> {
        Some(Self {
            home: aw_platform::paths::app_home()?,
            helper,
            environment: Environment::from_system()?,
            clock: Arc::new(SystemClock),
            opener: Arc::new(SystemOpener),
            hold: HoldTimes::default(),
        })
    }
}

#[derive(Debug)]
pub enum StartError {
    /// Another AgentWidget owns the socket. This one should quit.
    AlreadyRunning,
    Io(io::Error),
}

impl fmt::Display for StartError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::AlreadyRunning => f.write_str("AgentWidget is already running"),
            Self::Io(e) => write!(f, "AgentWidget could not open its local socket: {e}"),
        }
    }
}

impl std::error::Error for StartError {}

type Browsers = HashMap<u64, mpsc::UnboundedSender<ServerMessage>>;

/// State shared with the connections.
pub(crate) struct Shared {
    store: Mutex<Store>,
    clock: Arc<dyn Clock>,
    pub opener: Arc<dyn Opener>,
    pub snapshots: watch::Sender<Arc<Snapshot>>,
    browsers: Mutex<Browsers>,
    /// Test sessions we started and still expect on the socket.
    tests: Mutex<HashMap<String, oneshot::Sender<()>>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl Shared {
    /// Every change goes through here, so the UI always hears about it, in order.
    pub fn change<T>(&self, change: impl FnOnce(&mut Store, u64) -> T) -> T {
        let mut store = lock(&self.store);
        let now = self.clock.now();
        let result = change(&mut store, now);
        let next = store.snapshot_if_changed(now, &self.snapshots.borrow());
        if let Some(next) = next {
            self.snapshots.send_replace(Arc::new(next));
        }
        result
    }

    pub fn browsers(&self) -> MutexGuard<'_, Browsers> {
        lock(&self.browsers)
    }

    pub fn test_arrived(&self, session: &str) {
        if let Some(waiting) = lock(&self.tests).remove(session) {
            let _ = waiting.send(());
        }
    }

    fn check_processes(&self) {
        let processes = lock(&self.store).processes();
        for (session, pid, started_at) in processes {
            if !aw_platform::process::is_alive(pid, started_at) {
                self.change(|store, now| store.process_died(now, &session, pid));
            }
        }
        let sessions = lock(&self.store).shared_codex_sessions();
        if sessions.is_empty() {
            return;
        }
        let running = aw_platform::process::codex_folders();
        for (session, folder) in sessions {
            let found = presence(folder.as_deref(), &running);
            self.change(|store, now| store.codex_checked(now, &session, found));
        }
    }

    /// A prompt was just sent, so its terminal is open right now. Finding it at once lets us
    /// notice later when it closes, however soon that is.
    pub fn locate_codex(&self) {
        let mut sessions = lock(&self.store).shared_codex_sessions();
        sessions.retain(|(id, _)| !lock(&self.store).was_seen_here(id));
        if sessions.is_empty() {
            return;
        }
        let running = aw_platform::process::codex_folders();
        for (session, folder) in sessions {
            if presence(folder.as_deref(), &running) == Presence::Here {
                self.change(|store, now| store.codex_checked(now, &session, Presence::Here));
            }
        }
    }
}

/// `running` has the folder of each running agent, None if unknown.
fn presence(session: Option<&str>, running: &[Option<PathBuf>]) -> Presence {
    if running.is_empty() {
        return Presence::Nowhere;
    }
    // The agent may name its folder through a link, the OS never does.
    let Some(folder) = session.and_then(|f| Path::new(f).canonicalize().ok()) else {
        return Presence::Somewhere;
    };
    if running.iter().flatten().any(|f| *f == folder) {
        Presence::Here
    } else if running.contains(&None) {
        Presence::Somewhere
    } else {
        Presence::Elsewhere
    }
}

pub struct App {
    shared: Arc<Shared>,
    settings: Mutex<SettingsStore>,
    installer: Installer,
    home: PathBuf,
    user_home: PathBuf,
    helper: PathBuf,
    tasks: Vec<JoinHandle<()>>,
}

impl App {
    /// Opens the socket and starts the timers. Must be called inside a Tokio runtime.
    pub async fn start(config: Config) -> Result<Self, StartError> {
        let _ = aw_platform::security::ensure_private_dir(&config.home);
        let listener = Listener::bind(&config.home)
            .await
            .map_err(|e| match e.kind() {
                io::ErrorKind::AddrInUse => StartError::AlreadyRunning,
                _ => StartError::Io(e),
            })?;
        let settings = SettingsStore::load(config.home.join("settings.json"));
        let now = config.clock.now();
        let mut store = Store::new(now, config.hold);
        let current = settings.get();
        store.set_quiet(current.do_not_disturb, current.muted_agents.clone());
        let first = Arc::new(store.first_snapshot(now));
        let shared = Arc::new(Shared {
            store: Mutex::new(store),
            clock: config.clock,
            opener: config.opener,
            snapshots: watch::Sender::new(first),
            browsers: Mutex::default(),
            tests: Mutex::default(),
        });
        let tasks = vec![
            tokio::spawn(serve(listener, shared.clone())),
            tokio::spawn(run_timers(shared.clone())),
        ];
        Ok(Self {
            shared,
            settings: Mutex::new(settings),
            user_home: config.environment.home.clone(),
            installer: Installer::new(config.environment, config.helper.clone()),
            home: config.home,
            helper: config.helper,
            tasks,
        })
    }

    // ---- sessions and requests -------------------------------------------

    /// Holds the newest snapshot; `changed()` wakes on every new one.
    pub fn subscribe(&self) -> watch::Receiver<Arc<Snapshot>> {
        self.shared.snapshots.subscribe()
    }

    /// Like the latest published one, with the current time.
    pub fn get_snapshot(&self) -> Snapshot {
        let mut snapshot = Snapshot::clone(&self.shared.snapshots.borrow());
        snapshot.now = self.shared.clock.now();
        snapshot
    }

    pub fn answer_request(&self, request_id: &str, answer: &Answer) -> Result<(), UiError> {
        self.shared
            .change(|store, now| store.answer(now, request_id, answer))
    }

    pub fn mark_seen(&self, session_id: &str) {
        self.shared.change(|store, _| store.mark_seen(session_id));
    }

    /// Brings the agent's app, or the chat's browser tab, to the front.
    pub async fn open_session(&self, session_id: &str) -> Result<(), UiError> {
        let gone = || error(ErrorCode::RequestGone, "This session has ended.");
        let target = lock(&self.shared.store)
            .open_target(session_id)
            .ok_or_else(gone)?;
        match target {
            OpenTarget::Tab { connection, tab_id } => {
                let browsers = self.shared.browsers();
                let browser = browsers.get(&connection).ok_or_else(gone)?;
                browser
                    .send(ServerMessage::FocusTab { tab_id })
                    .map_err(|_| gone())?;
            }
            OpenTarget::App(origin) => {
                let opener = self.shared.opener.clone();
                tokio::task::spawn_blocking(move || opener.open(&origin))
                    .await
                    .map_err(|e| error(ErrorCode::Internal, e.to_string()))??;
            }
        }
        self.mark_seen(session_id);
        Ok(())
    }

    /// Runs the timers now. They also run by themselves every second.
    pub fn tick(&self) {
        self.shared.change(|store, now| store.tick(now));
    }

    // ---- settings --------------------------------------------------------

    pub fn get_settings(&self) -> Settings {
        lock(&self.settings).get().clone()
    }

    /// `patch` is a partial `Settings` object.
    pub fn update_settings(&self, patch: &Value) -> Result<Settings, UiError> {
        let mut settings = lock(&self.settings);
        let updated = settings.update(patch)?;
        self.shared.change(|store, _| {
            store.set_quiet(updated.do_not_disturb, updated.muted_agents.clone());
        });
        Ok(updated)
    }

    /// Like Do Not Disturb, but until the app restarts. For the tray menu.
    pub fn set_paused(&self, paused: bool) {
        self.shared.change(|store, _| store.set_paused(paused));
    }

    // ---- setup -----------------------------------------------------------

    pub fn detect_agents(&self) -> Vec<AgentSetup> {
        self.installer.detect()
    }

    pub fn preview_connect(&self, agent: AgentKind) -> Result<SetupPreview, UiError> {
        self.installer.preview_connect(agent)
    }

    pub fn preview_disconnect(&self, agent: AgentKind) -> Result<SetupPreview, UiError> {
        self.installer.preview_disconnect(agent)
    }

    pub fn connect_agent(
        &self,
        agent: AgentKind,
        preview_hash: &str,
    ) -> Result<AgentSetup, UiError> {
        self.installer.connect(agent, preview_hash)
    }

    pub fn disconnect_agent(
        &self,
        agent: AgentKind,
        preview_hash: &str,
    ) -> Result<AgentSetup, UiError> {
        self.installer.disconnect(agent, preview_hash)
    }

    /// Lets these browser extensions talk to the app. Safe to call on every start.
    pub fn install_browser_host(&self, extension_ids: &[String]) -> Result<Vec<PathBuf>, UiError> {
        native_host::install(&self.user_home, &self.home, &self.helper, extension_ids)
    }

    pub fn uninstall_browser_host(&self) -> Result<(), UiError> {
        native_host::uninstall(&self.user_home, &self.home)
    }

    /// Sends a harmless request through the real helper and socket. Returns once it shows up.
    pub async fn send_test_request(&self) -> Result<(), UiError> {
        let failed = |m: String| error(ErrorCode::Io, format!("The test did not arrive: {m}"));
        let mut random = [0u8; 8];
        getrandom::fill(&mut random).map_err(|e| failed(e.to_string()))?;
        let session = format!("agentwidget-test-{:016x}", u64::from_le_bytes(random));
        let event = json!({
            "session_id": session,
            "hook_event_name": "PermissionRequest",
            "tool_name": "Bash",
            "tool_input": {
                "command": "echo \"Hello from AgentWidget\"",
                "description": "This is only a test. Nothing will run.",
            },
        });
        let (arrived, arrival) = oneshot::channel();
        lock(&self.shared.tests).insert(session.clone(), arrived);

        let result = async {
            let mut command = Command::new(&self.helper);
            #[cfg(windows)]
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
            let mut helper = command
                .args(["hook", "--agent", "claude-code", "--test"])
                .env("AGENTWIDGET_HOME", &self.home)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| failed(format!("{}: {e}", self.helper.display())))?;
            if let Some(mut stdin) = helper.stdin.take() {
                stdin
                    .write_all(event.to_string().as_bytes())
                    .await
                    .map_err(|e| failed(e.to_string()))?;
            }
            // The helper ends when the request does. Collect it so no zombie is left.
            tokio::spawn(async move { helper.wait().await });
            timeout(TEST_ARRIVES, arrival)
                .await
                .map_err(|_| failed("the helper did not reach the app".into()))?
                .map_err(|e| failed(e.to_string()))
        }
        .await;
        lock(&self.shared.tests).remove(&session);
        result
    }
}

impl App {
    /// Closes the socket and waits until it is free again.
    pub async fn stop(mut self) {
        for task in std::mem::take(&mut self.tasks) {
            task.abort();
            let _ = task.await;
        }
    }
}

impl Drop for App {
    /// Closes the socket. Every waiting agent falls back to its own prompt.
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}

async fn run_timers(shared: Arc<Shared>) {
    let mut ticks = interval(TICK);
    // After the computer slept, one tick is enough to catch up.
    ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut count: u32 = 0;
    loop {
        ticks.tick().await;
        shared.change(|store, now| store.tick(now));
        count = count.wrapping_add(1);
        if count.is_multiple_of(TICKS_PER_PROCESS_CHECK) {
            shared.check_processes();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presence_never_guesses_that_an_agent_is_gone() {
        let tmp = tempfile::tempdir().unwrap();
        let real = tmp.path().canonicalize().unwrap();
        let (here, other) = (Some(real.clone()), Some(real.join("other")));
        let path = real.to_str();
        assert_eq!(presence(path, &[]), Presence::Nowhere);
        assert_eq!(presence(path, &[None, here.clone()]), Presence::Here);
        assert_eq!(
            presence(path, std::slice::from_ref(&other)),
            Presence::Elsewhere
        );
        assert_eq!(presence(path, &[other.clone(), None]), Presence::Somewhere);
        assert_eq!(
            presence(None, std::slice::from_ref(&other)),
            Presence::Somewhere
        );
        let deleted = real.join("deleted");
        assert_eq!(presence(deleted.to_str(), &[other]), Presence::Somewhere);
        #[cfg(unix)]
        {
            let link = real.join("link");
            std::os::unix::fs::symlink(&real, &link).unwrap();
            assert_eq!(presence(link.to_str(), &[here]), Presence::Here);
        }
    }
}
