//! The menu bar or system tray icon. It works without the pets.

use crate::{
    panel::{self, Page},
    shell::{self, Shell},
};
use aw_protocol::{Settings, UiError};
use serde_json::json;
use std::sync::Mutex;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, Wry,
};

/// Everything the icon and its menu show.
#[derive(Debug, Clone, PartialEq, Eq)]
struct View {
    waiting: usize,
    sessions: usize,
    pets_visible: bool,
    do_not_disturb: bool,
}

impl View {
    fn new(waiting: usize, sessions: usize, settings: &Settings) -> Self {
        Self {
            waiting,
            sessions,
            pets_visible: settings.pets_visible,
            do_not_disturb: settings.do_not_disturb,
        }
    }

    fn status(&self) -> String {
        match (self.waiting, self.sessions) {
            (0, 0) => "No agents running".into(),
            (0, 1) => "1 session, nothing waiting".into(),
            (0, n) => format!("{n} sessions, nothing waiting"),
            (1, _) => "1 request waiting for you".into(),
            (n, _) => format!("{n} requests waiting for you"),
        }
    }

    fn tooltip(&self) -> String {
        format!("AgentWidget: {}", self.status())
    }

    fn pets_label(&self) -> &'static str {
        if self.pets_visible {
            "Hide pets"
        } else {
            "Show pets"
        }
    }

    /// Shown beside the icon in the macOS menu bar.
    fn title(&self) -> Option<String> {
        (self.waiting > 0).then(|| self.waiting.to_string())
    }
}

pub struct Tray {
    icon: TrayIcon,
    status: MenuItem<Wry>,
    pets: MenuItem<Wry>,
    quiet: CheckMenuItem<Wry>,
    shown: Mutex<View>,
}

pub fn build(app: &AppHandle, settings: &Settings) -> tauri::Result<Tray> {
    let view = View::new(0, 0, settings);
    let item = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    let status = MenuItem::with_id(app, "status", view.status(), false, None::<&str>)?;
    let pets = item("pets", view.pets_label())?;
    let quiet = CheckMenuItem::with_id(
        app,
        "quiet",
        "Do Not Disturb",
        true,
        view.do_not_disturb,
        None::<&str>,
    )?;
    let menu = Menu::with_items(
        app,
        &[
            &status,
            &PredefinedMenuItem::separator(app)?,
            &item("sessions", "Show sessions")?,
            &pets,
            &quiet,
            &PredefinedMenuItem::separator(app)?,
            &item("settings", "Settings")?,
            &item("quit", "Quit AgentWidget")?,
        ],
    )?;
    let mac = cfg!(target_os = "macos");
    let picture = if mac {
        tauri::include_image!("icons/tray-template.png")
    } else {
        tauri::include_image!("icons/tray.png")
    };
    let builder = TrayIconBuilder::with_id("main");
    let icon = if mac {
        builder.icon_templated(picture)
    } else {
        builder.icon(picture)
    };
    let icon = icon
        .tooltip(view.tooltip())
        .menu(&menu)
        // On a Mac a click opens the menu. On Windows that is the right button's job.
        .show_menu_on_left_click(mac)
        .on_menu_event(|app, event| chosen(app, event.id().as_ref()))
        .on_tray_icon_event(move |tray, event| {
            let left_click = matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            );
            if left_click && !mac {
                panel::open_soon(tray.app_handle(), Page::Sessions);
            }
        })
        .build(app)?;
    Ok(Tray {
        icon,
        status,
        pets,
        quiet,
        shown: Mutex::new(view),
    })
}

fn chosen(app: &AppHandle, id: &str) {
    match id {
        "sessions" => panel::open_soon(app, Page::Sessions),
        "settings" => panel::open_soon(app, Page::Settings),
        "pets" => switch(app, |s| json!({ "petsVisible": !s.pets_visible })),
        "quiet" => switch(app, |s| json!({ "doNotDisturb": !s.do_not_disturb })),
        "quit" => app.exit(0),
        _ => {}
    }
}

fn switch(app: &AppHandle, patch: impl FnOnce(&Settings) -> serde_json::Value + Send + 'static) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let current = app.state::<Shell>().core.get_settings();
        let result: Result<_, UiError> = shell::change_settings(&app, &patch(&current));
        if let Err(e) = result {
            eprintln!("AgentWidget could not save settings: {}", e.message);
            // The system has already flipped the check mark.
            if let Some(tray) = app.try_state::<Tray>() {
                let _ = tray.quiet.set_checked(current.do_not_disturb);
            }
        }
    });
}

/// Brings icon and menu in line with the app. Cheap when nothing changed.
pub fn update(app: &AppHandle) {
    let Some(tray) = app.try_state::<Tray>() else {
        return;
    };
    let core = &app.state::<Shell>().core;
    // Read under the lock, so an older view can never win.
    let mut shown = tray.shown.lock().unwrap_or_else(|e| e.into_inner());
    let snapshot = core.get_snapshot();
    let view = View::new(
        snapshot.requests.len(),
        snapshot.sessions.len(),
        &core.get_settings(),
    );
    if view == *shown {
        return;
    }
    let _ = tray.status.set_text(view.status());
    let _ = tray.pets.set_text(view.pets_label());
    let _ = tray.quiet.set_checked(view.do_not_disturb);
    let _ = tray.icon.set_tooltip(Some(view.tooltip()));
    if cfg!(target_os = "macos") {
        let _ = tray.icon.set_title(view.title());
    }
    *shown = view;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_what_is_going_on() {
        let view = |waiting, sessions| View::new(waiting, sessions, &Settings::default());
        assert_eq!(view(0, 0).status(), "No agents running");
        assert_eq!(view(0, 1).status(), "1 session, nothing waiting");
        assert_eq!(view(0, 3).status(), "3 sessions, nothing waiting");
        assert_eq!(
            view(1, 3).tooltip(),
            "AgentWidget: 1 request waiting for you"
        );
        assert_eq!(view(2, 3).status(), "2 requests waiting for you");
        assert_eq!(view(0, 3).title(), None);
        assert_eq!(view(2, 3).title().as_deref(), Some("2"));
    }

    #[test]
    fn follows_the_settings() {
        let hidden = Settings {
            pets_visible: false,
            do_not_disturb: true,
            ..Settings::default()
        };
        let view = View::new(0, 0, &hidden);
        assert_eq!(view.pets_label(), "Show pets");
        assert!(view.do_not_disturb);
        assert_eq!(
            View::new(0, 0, &Settings::default()).pets_label(),
            "Hide pets"
        );
    }
}
