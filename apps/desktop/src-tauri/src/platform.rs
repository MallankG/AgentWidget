//! The few things Tauri does not offer. Everything here runs on the main thread.

use aw_protocol::Point;
use tauri::{AppHandle, WebviewWindow};

/// Turns a physical length into desktop units (see `geometry`).
pub fn desktop_units(physical: f64, scale: f64) -> f64 {
    if cfg!(target_os = "macos") {
        physical / scale
    } else {
        physical
    }
}

/// Mouse position in desktop units, or None if the system does not tell.
pub fn cursor(app: &AppHandle) -> Option<Point> {
    if !os::cursor_is_known() {
        return None;
    }
    let at = app.cursor_position().ok()?;
    // On macOS Tauri scales by the primary screen, wherever the mouse is.
    let scale = match cfg!(target_os = "macos") {
        true => app.primary_monitor().ok()??.scale_factor(),
        false => 1.0,
    };
    Some(Point {
        x: desktop_units(at.x, scale),
        y: desktop_units(at.y, scale),
    })
}

pub use os::{button_down, give_back_keyboard, prepare_pets, take_keyboard};

#[cfg(target_os = "macos")]
mod os {
    use super::WebviewWindow;
    use objc2::{
        define_class, msg_send, runtime::AnyObject, sel, ClassType, MainThreadMarker,
        MainThreadOnly,
    };
    use objc2_app_kit::{
        NSEvent, NSPanel, NSResponder, NSStatusWindowLevel, NSWindow, NSWindowCollectionBehavior,
        NSWindowStyleMask,
    };
    use objc2_foundation::NSObject;
    use std::sync::atomic::{AtomicBool, Ordering};

    static TYPING: AtomicBool = AtomicBool::new(false);

    define_class!(
        /// A panel that takes clicks while the user's own app stays active.
        #[unsafe(super(NSPanel, NSWindow, NSResponder, NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "AgentWidgetPetPanel"]
        struct PetPanel;

        impl PetPanel {
            /// Keys only come here while the user writes a note.
            #[unsafe(method(canBecomeKeyWindow))]
            fn can_become_key_window(&self) -> bool {
                TYPING.load(Ordering::Relaxed)
            }

            #[unsafe(method(canBecomeMainWindow))]
            fn can_become_main_window(&self) -> bool {
                false
            }
        }
    );

    fn ns_window(window: &WebviewWindow) -> Option<&NSWindow> {
        MainThreadMarker::new()?;
        let window: *const NSWindow = window.ns_window().ok()?.cast();
        // SAFETY: Tauri returns its live NSWindow, which stays until `window` is closed. We are
        // on the main thread.
        unsafe { window.as_ref() }
    }

    /// Turns Tauri's plain window into a non-activating panel that floats over full-screen apps.
    /// A plain NSWindow brings its app forward on every click, and there is no way to ask Tauri
    /// for a panel.
    pub fn prepare_pets(window: &WebviewWindow) {
        let Some(window) = ns_window(window) else {
            return;
        };
        let object: &AnyObject = window;
        if PetPanel::class().instance_size() > object.class().instance_size() {
            eprintln!("AgentWidget cannot use a panel on this version of macOS");
        } else {
            // SAFETY: both classes are NSWindow subclasses. PetPanel adds no storage and, as
            // checked above, fits in the memory of the object.
            unsafe { AnyObject::set_class(object, PetPanel::class()) };
            window.setStyleMask(window.styleMask() | NSWindowStyleMask::NonactivatingPanel);
            // The window server only learns about that style when a window is created. AppKit
            // itself tells it with this method, so call it if it is still there.
            let prevent = sel!(_setPreventsActivation:);
            // SAFETY: takes one BOOL and returns nothing; checked to exist.
            unsafe {
                let exists: bool = msg_send![window, respondsToSelector: prevent];
                if exists {
                    let _: () = msg_send![window, _setPreventsActivation: true];
                }
            }
        }
        window.setHidesOnDeactivate(false);
        window.setLevel(NSStatusWindowLevel);
        window.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
    }

    pub fn take_keyboard(window: &WebviewWindow) {
        TYPING.store(true, Ordering::Relaxed);
        if let Some(window) = ns_window(window) {
            window.makeKeyWindow();
        }
    }

    pub fn give_back_keyboard(window: &WebviewWindow) {
        TYPING.store(false, Ordering::Relaxed);
        if let Some(window) = ns_window(window).filter(|w| w.isKeyWindow()) {
            // The active app gets the keyboard back when the panel leaves the screen.
            window.orderOut(None);
            window.orderFrontRegardless();
        }
    }

    pub fn button_down() -> bool {
        NSEvent::pressedMouseButtons() != 0
    }

    pub fn cursor_is_known() -> bool {
        true
    }
}

#[cfg(windows)]
mod os {
    use super::WebviewWindow;
    use std::{
        ptr,
        sync::atomic::{AtomicPtr, Ordering},
    };
    use windows_sys::Win32::{
        Foundation::HWND,
        UI::{
            Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON},
            WindowsAndMessaging::{GetForegroundWindow, SetForegroundWindow},
        },
    };

    /// The window that had the keyboard before a note.
    static BEFORE: AtomicPtr<core::ffi::c_void> = AtomicPtr::new(ptr::null_mut());

    fn hwnd(window: &WebviewWindow) -> HWND {
        window.hwnd().map_or(ptr::null_mut(), |h| h.0)
    }

    /// `focusable(false)` already sets WS_EX_NOACTIVATE.
    pub fn prepare_pets(_: &WebviewWindow) {}

    pub fn take_keyboard(window: &WebviewWindow) {
        // SAFETY: no arguments, may return null.
        let before = unsafe { GetForegroundWindow() };
        if before != hwnd(window) {
            BEFORE.store(before, Ordering::Relaxed);
        }
        let _ = window.set_focusable(true);
        let _ = window.set_focus();
    }

    pub fn give_back_keyboard(window: &WebviewWindow) {
        let before = BEFORE.swap(ptr::null_mut(), Ordering::Relaxed);
        // SAFETY: a window handle that is no longer valid only makes the call fail.
        unsafe {
            if !before.is_null() && GetForegroundWindow() == hwnd(window) {
                SetForegroundWindow(before);
            }
        }
        let _ = window.set_focusable(false);
    }

    pub fn button_down() -> bool {
        // SAFETY: takes a key code. The highest bit says "down", which makes the value negative.
        [VK_LBUTTON, VK_RBUTTON]
            .iter()
            .any(|key| unsafe { GetAsyncKeyState(i32::from(*key)) } < 0)
    }

    pub fn cursor_is_known() -> bool {
        true
    }
}

/// For development only. Wayland has no global mouse position, so there the window always
/// takes clicks.
#[cfg(target_os = "linux")]
mod os {
    use super::WebviewWindow;
    use gtk::{
        gdk::{Display, ModifierType, Screen},
        prelude::*,
    };

    pub fn prepare_pets(_: &WebviewWindow) {}

    pub fn take_keyboard(window: &WebviewWindow) {
        let _ = window.set_focusable(true);
        let _ = window.set_focus();
    }

    pub fn give_back_keyboard(window: &WebviewWindow) {
        let _ = window.set_focusable(false);
    }

    pub fn button_down() -> bool {
        let state = || {
            let mouse = Display::default()?.default_seat()?.pointer()?;
            let (_, _, _, state) = Screen::default()?.root_window()?.device_position(&mouse);
            Some(state)
        };
        state()
            .is_some_and(|s| s.intersects(ModifierType::BUTTON1_MASK | ModifierType::BUTTON3_MASK))
    }

    pub fn cursor_is_known() -> bool {
        Display::default().is_some_and(|d| !d.backend().is_wayland())
    }
}

/// True while Windows says the user presents, or plays something in exclusive full screen.
#[cfg(windows)]
pub fn is_presenting() -> bool {
    use windows_sys::Win32::UI::Shell::{
        SHQueryUserNotificationState, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN,
    };
    let mut state = 0;
    // SAFETY: writes one value to `state`.
    let result = unsafe { SHQueryUserNotificationState(&mut state) };
    result >= 0 && matches!(state, QUNS_PRESENTATION_MODE | QUNS_RUNNING_D3D_FULL_SCREEN)
}
