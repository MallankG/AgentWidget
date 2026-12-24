//! The see-through window with the pets: placement, clicks and typing.

use crate::{geometry, geometry::Screen, panel, platform, shell};
use aw_protocol::{Point, Rect, Settings};
use std::{
    sync::{mpsc, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, LogicalPosition, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

pub const LABEL: &str = "pets";
/// Nothing tells us when a screen is added or removed, so look now and then.
const CHECK_SCREENS: Duration = Duration::from_secs(5);
/// Look less often once the mouse has rested this long.
const STILL: Duration = Duration::from_secs(1);

/// Never hold the lock while calling a window: that can run `moved` at once.
pub struct Pets {
    state: Mutex<State>,
    wake: mpsc::Sender<()>,
}

struct State {
    regions: Vec<Rect>,
    typing: bool,
    dragging: bool,
    /// Clicks go to whatever is behind.
    through: bool,
    /// False until the window was told. Window managers on Linux forget it while a window is
    /// being shown, so it is told again when the page reports new regions.
    applied: bool,
    /// Where the user left the window. None means the corner.
    saved: Option<Point>,
    /// Where we last put it.
    placed: Option<Point>,
    screens: Vec<Screen>,
    screens_read: Instant,
    /// Last seen mouse position, and since when.
    mouse: (Option<Point>, Instant),
}

/// Makes the window and starts watching the mouse.
pub fn open(app: &AppHandle, settings: &Settings) -> tauri::Result<Pets> {
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html".into()))
        .title("AgentWidget pets")
        .inner_size(geometry::WIDTH, geometry::HEIGHT)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .shadow(false)
        .transparent(true)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focusable(false)
        .focused(false)
        .accept_first_mouse(true)
        .content_protected(settings.hide_from_capture)
        .visible(false)
        .on_navigation(panel::is_ours)
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .build()?;
    platform::prepare_pets(&window);

    let screens = read_screens(app);
    let placed = geometry::place(settings.position, &screens);
    if let Some(at) = placed {
        move_to(&window, at)?;
    }
    window.show()?;

    let (wake, woken) = mpsc::channel();
    let pets = Pets {
        state: Mutex::new(State {
            regions: vec![],
            typing: false,
            dragging: false,
            through: true,
            applied: false,
            saved: settings.position,
            placed,
            screens,
            screens_read: Instant::now(),
            mouse: (None, Instant::now()),
        }),
        wake,
    };
    let app = app.clone();
    std::thread::Builder::new()
        .name("mouse".into())
        .spawn(move || watch(&app, &woken))?;
    Ok(pets)
}

/// Sleeps as long as it can. Everything else happens on the main thread.
fn watch(app: &AppHandle, woken: &mpsc::Receiver<()>) {
    loop {
        let (done, result) = mpsc::channel();
        let main = app.clone();
        let sent = app.run_on_main_thread(move || {
            let next = main
                .try_state::<Pets>()
                .and_then(|pets| pets.look(&main))
                .map_or(CHECK_SCREENS, |next| next.min(CHECK_SCREENS));
            let _ = done.send(next);
        });
        let (Ok(()), Ok(next)) = (sent, result.recv()) else {
            return; // the app is closing
        };
        match woken.recv_timeout(next) {
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
            // Several calls in a row need only one look.
            _ => while woken.try_recv().is_ok() {},
        }
    }
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(LABEL)
}

/// The primary screen comes first.
fn read_screens(app: &AppHandle) -> Vec<Screen> {
    let read = |monitor: &tauri::Monitor| {
        let scale = monitor.scale_factor();
        let area = monitor.work_area();
        let units = |v: f64| platform::desktop_units(v, scale);
        Screen {
            area: Rect {
                x: units(area.position.x.into()),
                y: units(area.position.y.into()),
                width: units(area.size.width.into()),
                height: units(area.size.height.into()),
            },
            scale: units_per_pixel(scale),
        }
    };
    let mut screens: Vec<Screen> = app
        .primary_monitor()
        .ok()
        .flatten()
        .iter()
        .map(read)
        .collect();
    for monitor in app.available_monitors().unwrap_or_default() {
        let screen = read(&monitor);
        if !screens.contains(&screen) {
            screens.push(screen);
        }
    }
    screens
}

fn move_to(window: &WebviewWindow, at: Point) -> tauri::Result<()> {
    if cfg!(target_os = "macos") {
        window.set_position(LogicalPosition::new(at.x, at.y))
    } else {
        window.set_position(PhysicalPosition::new(at.x.round(), at.y.round()))
    }
}

fn position(window: &WebviewWindow) -> Option<Point> {
    let at = window.outer_position().ok()?;
    let scale = window.scale_factor().ok()?;
    Some(Point {
        x: platform::desktop_units(at.x.into(), scale),
        y: platform::desktop_units(at.y.into(), scale),
    })
}

/// Same place, give or take the rounding.
fn same(a: Point, b: Point) -> bool {
    (a.x - b.x).abs() <= 1.0 && (a.y - b.y).abs() <= 1.0
}

impl Pets {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn look_soon(&self) {
        let _ = self.wake.send(());
    }

    pub fn set_regions(&self, regions: Vec<Rect>) {
        let mut state = self.state();
        state.regions = regions;
        state.applied = false;
        drop(state);
        self.look_soon();
    }

    /// After the user reset the position.
    pub fn place(&self, app: &AppHandle, saved: Option<Point>) {
        let target = {
            let mut state = self.state();
            state.saved = saved;
            state.placed = geometry::place(saved, &state.screens);
            state.placed
        };
        if let (Some(window), Some(at)) = (window(app), target) {
            let _ = move_to(&window, at);
        }
    }

    /// The window moved: by us, by the system or by the user, who holds the mouse button then.
    pub fn moved(&self, app: &AppHandle) {
        let Some(at) = window(app).as_ref().and_then(position) else {
            return;
        };
        // Linux may only report a move after the button is up again.
        let on_window = || {
            let area = geometry::window_at(at, &self.state().screens);
            let mouse = platform::cursor(app);
            area.zip(mouse)
                .is_some_and(|(a, m)| geometry::contains(&a, m))
        };
        let by_user = platform::button_down() || (cfg!(target_os = "linux") && on_window());
        let mut state = self.state();
        if by_user && !state.dragging && !state.placed.is_some_and(|p| same(p, at)) {
            state.dragging = true;
            drop(state);
            self.look_soon();
        }
    }

    /// Once per moment that matters, on the main thread. Returns when to come back.
    fn look(&self, app: &AppHandle) -> Option<Duration> {
        let window = window(app)?;
        let button_down = platform::button_down();
        self.check_screens(app, &window);
        if self.state().dragging && !button_down {
            self.dropped(app, &window);
        }

        let origin = window.inner_position().ok();
        let scale = window.scale_factor().unwrap_or(0.0);
        let cursor = platform::cursor(app);
        let (through, applied, next) = {
            let mut state = self.state();
            if state.mouse.0 != cursor {
                state.mouse = (cursor, Instant::now());
            }
            let moment = geometry::Moment {
                cursor: cursor.filter(|_| origin.is_some()),
                origin: origin.map_or(Point { x: 0.0, y: 0.0 }, |o| Point {
                    x: platform::desktop_units(o.x.into(), scale),
                    y: platform::desktop_units(o.y.into(), scale),
                }),
                scale: units_per_pixel(scale),
                regions: &state.regions,
                button_down,
                typing: state.typing,
                dragging: state.dragging,
                through: state.through,
                still: state.mouse.1.elapsed() > STILL,
            };
            let through = moment.click_through();
            let applied = state.applied && through == state.through;
            (through, applied, moment.next_look())
        };
        if !applied && window.set_ignore_cursor_events(through).is_ok() {
            let mut state = self.state();
            state.through = through;
            state.applied = true;
        }
        next
    }

    fn check_screens(&self, app: &AppHandle, window: &WebviewWindow) {
        if self.state().screens_read.elapsed() < CHECK_SCREENS {
            return;
        }
        let screens = read_screens(app);
        let target = {
            let mut state = self.state();
            state.screens_read = Instant::now();
            // While a computer wakes up there can be no screen at all.
            if screens.is_empty() || screens == state.screens {
                return;
            }
            // From the saved place, so the pets go home when their screen comes back.
            let target = geometry::place(state.saved, &screens);
            state.screens = screens;
            state.dragging = false;
            state.placed = target;
            target
        };
        if let Some(at) = target {
            let _ = move_to(window, at);
        }
    }

    /// The user let go: keep the whole window on a screen, and remember the place.
    fn dropped(&self, app: &AppHandle, window: &WebviewWindow) {
        let at = position(window);
        let target = {
            let mut state = self.state();
            state.dragging = false;
            let Some(target) = at.and_then(|at| geometry::place(Some(at), &state.screens)) else {
                return;
            };
            state.saved = Some(target);
            state.placed = Some(target);
            target
        };
        if !at.is_some_and(|at| same(at, target)) {
            let _ = move_to(window, target);
        }
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let patch = serde_json::json!({ "position": target });
            if let Err(e) = shell::change_settings(&app, &patch) {
                eprintln!("AgentWidget could not save the position: {}", e.message);
            }
        });
    }

    /// Lets the window take the keyboard. Returns once it can.
    pub async fn begin_text_input(&self, app: &AppHandle) {
        self.state().typing = true;
        self.look_soon();
        on_main_thread(app, platform::take_keyboard).await;
    }

    pub async fn end_text_input(&self, app: &AppHandle) {
        if !std::mem::replace(&mut self.state().typing, false) {
            return;
        }
        on_main_thread(app, platform::give_back_keyboard).await;
        self.look_soon();
    }
}

/// Desktop units per CSS pixel.
fn units_per_pixel(scale: f64) -> f64 {
    platform::desktop_units(scale, scale)
}

async fn on_main_thread(app: &AppHandle, work: impl FnOnce(&WebviewWindow) + Send + 'static) {
    let (done, finished) = tokio::sync::oneshot::channel();
    let main = app.clone();
    let sent = app.run_on_main_thread(move || {
        if let Some(window) = window(&main) {
            work(&window);
        }
        let _ = done.send(());
    });
    if sent.is_ok() {
        let _ = finished.await;
    }
}
