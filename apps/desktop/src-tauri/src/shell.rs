//! Puts the parts together: starts core, the windows and the tray, and passes changes on.

use crate::{commands, effects, helper, panel, pets, pets::Pets, tray};
use aw_core::{App as Core, Config, StartError};
use aw_protocol::{ErrorCode, Settings, UiError};
use serde_json::Value;
use std::{
    error::Error,
    sync::{Arc, Mutex},
};
use tauri::{
    async_runtime::{block_on, spawn, spawn_blocking},
    AppHandle, Emitter, Manager, RunEvent, WindowEvent,
};
use tauri_plugin_autostart::ManagerExt;

/// The id Chrome and Edge give our extension.
const EXTENSION_ID: &str = include_str!("../../../extension/EXTENSION_ID");

pub struct Shell {
    pub core: Arc<Core>,
    /// One settings change at a time, so events arrive in the order of the changes.
    changing: Mutex<()>,
}

pub fn run() {
    tauri::Builder::default()
        // First, so a second start stops before it does anything.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            panel::open_soon(app, panel::Page::Sessions);
        }))
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            commands::get_snapshot,
            commands::answer_request,
            commands::mark_seen,
            commands::open_session,
            commands::get_settings,
            commands::update_settings,
            commands::detect_agents,
            commands::preview_connect,
            commands::preview_disconnect,
            commands::connect_agent,
            commands::disconnect_agent,
            commands::send_test_request,
            commands::set_hit_regions,
            commands::begin_text_input,
            commands::end_text_input,
            commands::open_panel,
        ])
        .setup(|app| start(app.handle()))
        .on_window_event(|window, event| {
            if window.label() != pets::LABEL {
                return;
            }
            match event {
                WindowEvent::Moved(_) => {
                    if let Some(pets) = window.try_state::<Pets>() {
                        pets.moved(window.app_handle());
                    }
                }
                // The pets' window lives as long as the app. "Quit" is in the tray.
                WindowEvent::CloseRequested { api, .. } => api.prevent_close(),
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("AgentWidget could not start")
        .run(|_, event| {
            // `code` is only set when we quit ourselves.
            if let RunEvent::ExitRequested {
                code: None, api, ..
            } = event
            {
                api.prevent_exit();
            }
        });
}

fn start(app: &AppHandle) -> Result<(), Box<dyn Error>> {
    #[cfg(target_os = "macos")]
    app.set_activation_policy(tauri::ActivationPolicy::Accessory)?;

    let home = aw_platform::paths::app_home().ok_or("this user has no home folder")?;
    let helper = helper::install_bundled(&home).unwrap_or_else(|e| {
        // An older copy still works. Without any, setup says so when it is tried.
        eprintln!("AgentWidget could not copy its helper: {e}");
        helper::stable_path(&home)
    });
    let config = Config::system(helper).ok_or("this user has no home folder")?;
    let core = match block_on(Core::start(config)) {
        Ok(core) => Arc::new(core),
        Err(StartError::AlreadyRunning) => {
            // The single instance plugin normally catches this earlier.
            eprintln!("{}", StartError::AlreadyRunning);
            std::process::exit(0);
        }
        Err(e) => return Err(e.into()),
    };
    let settings = core.get_settings();
    app.manage(Shell {
        core: core.clone(),
        changing: Mutex::new(()),
    });

    app.manage(pets::open(app, &settings)?);
    match tray::build(app, &settings) {
        Ok(tray) => {
            app.manage(tray);
        }
        // Some Linux desktops have no tray. The pets still work.
        Err(e) => eprintln!("AgentWidget has no tray icon: {e}"),
    }
    forward_snapshots(app, &core);

    let handle = app.clone();
    let at_start = settings.clone();
    spawn_blocking(move || {
        effects::at_start(&at_start, &System(&handle));
        let id = EXTENSION_ID.trim().to_owned();
        if let Err(e) = core.install_browser_host(&[id]) {
            eprintln!(
                "AgentWidget could not register with the browser: {}",
                e.message
            );
        }
    });
    #[cfg(windows)]
    watch_presentations(app);

    if !settings.setup_done {
        panel::open_soon(app, panel::Page::Setup);
    }
    Ok(())
}

fn forward_snapshots(app: &AppHandle, core: &Core) {
    let app = app.clone();
    let mut snapshots = core.subscribe();
    spawn(async move {
        while snapshots.changed().await.is_ok() {
            let snapshot = snapshots.borrow_and_update().clone();
            let _ = app.emit("snapshot", &*snapshot);
            tray::update(&app);
        }
    });
}

/// Holds bubbles back while the user presents. macOS has no reliable way to ask, so there it is
/// up to Do Not Disturb.
#[cfg(windows)]
fn watch_presentations(app: &AppHandle) {
    use std::time::Duration;
    let core = app.state::<Shell>().core.clone();
    spawn(async move {
        let mut paused = false;
        loop {
            let presenting = crate::platform::is_presenting();
            if presenting != paused {
                paused = presenting;
                core.set_paused(paused);
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    });
}

/// The only way settings change, whoever asks. Writes files: not for the main thread.
pub fn change_settings(app: &AppHandle, patch: &Value) -> Result<Settings, UiError> {
    let shell = app.state::<Shell>();
    let _one_at_a_time = shell.changing.lock().unwrap_or_else(|e| e.into_inner());
    let system = System(app);
    let old = shell.core.get_settings();
    // Core checks the patch properly and reports what is wrong with it.
    let wanted = merged(&old, patch).unwrap_or_else(|| old.clone());
    effects::before_save(&old, &wanted, &system).map_err(|message| UiError {
        code: ErrorCode::Io,
        message,
    })?;
    let new = shell.core.update_settings(patch).inspect_err(|_| {
        let _ = effects::before_save(&wanted, &old, &system);
    })?;
    effects::after_save(&old, &new, &system);
    let _ = app.emit("settings", &new);
    tray::update(app);
    Ok(new)
}

fn merged(old: &Settings, patch: &Value) -> Option<Settings> {
    let mut all = serde_json::to_value(old).ok()?;
    all.as_object_mut()?.extend(patch.as_object()?.clone());
    serde_json::from_value(all).ok()
}

struct System<'a>(&'a AppHandle);

impl effects::System for System<'_> {
    fn launch_at_login(&self, on: bool) -> Result<(), String> {
        let login = self.0.autolaunch();
        if on {
            login.enable().map_err(|e| e.to_string())
        } else if login.is_enabled().unwrap_or(true) {
            login.disable().map_err(|e| e.to_string())
        } else {
            Ok(()) // the user already removed it in the system's settings
        }
    }

    fn hide_from_capture(&self, on: bool) {
        if let Some(window) = self.0.get_webview_window(pets::LABEL) {
            let _ = window.set_content_protected(on);
        }
    }

    fn place_pets(&self, settings: &Settings) {
        self.0.state::<Pets>().place(self.0, settings.position);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn patches_merge_and_bad_ones_do_not() {
        let old = Settings::default();
        let new = merged(&old, &json!({ "launchAtLogin": true })).unwrap();
        assert!(new.launch_at_login && new.pets_visible);
        assert!(merged(&old, &json!({ "launchAtLogin": "yes" })).is_none());
        assert!(merged(&old, &json!([])).is_none());
    }
}
