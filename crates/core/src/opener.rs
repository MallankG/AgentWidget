//! Brings the terminal or app that runs an agent to the front.

use crate::error;
use aw_protocol::{ErrorCode, Origin, UiError};

pub trait Opener: Send + Sync {
    /// Decides whether the UI shows an "Open app" button. Called on every hook, so it must be fast.
    fn can_open(&self, origin: &Origin) -> bool;
    fn open(&self, origin: &Origin) -> Result<(), UiError>;
}

pub struct SystemOpener;

fn cannot_open() -> UiError {
    error(
        ErrorCode::NotSupported,
        "AgentWidget cannot find the window of this agent.",
    )
}

/// Bundle id of the app that hosts the agent, if it is safe to pass on.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn bundle_id(origin: &Origin) -> Option<&str> {
    let from_program = || match origin.term_program.as_deref()? {
        "Apple_Terminal" => Some("com.apple.Terminal"),
        "iTerm.app" => Some("com.googlecode.iterm2"),
        "vscode" => Some("com.microsoft.VSCode"),
        "WezTerm" => Some("com.github.wez.wezterm"),
        "ghostty" => Some("com.mitchellh.ghostty"),
        _ => None,
    };
    let is_valid = |id: &&str| {
        id.contains('.')
            && id.len() <= 255
            && !id.starts_with(['-', '.'])
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
    };
    origin
        .bundle_id
        .as_deref()
        .filter(is_valid)
        .or_else(from_program)
}

#[cfg(target_os = "macos")]
impl Opener for SystemOpener {
    fn can_open(&self, origin: &Origin) -> bool {
        bundle_id(origin).is_some()
    }

    fn open(&self, origin: &Origin) -> Result<(), UiError> {
        let id = bundle_id(origin).ok_or_else(cannot_open)?;
        let status = std::process::Command::new("/usr/bin/open")
            .args(["-b", id])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map_err(|e| error(ErrorCode::Io, e.to_string()))?;
        status.success().then_some(()).ok_or_else(cannot_open)
    }
}

#[cfg(windows)]
impl Opener for SystemOpener {
    fn can_open(&self, origin: &Origin) -> bool {
        windows::find_window(&origin.ancestors).is_some()
    }

    fn open(&self, origin: &Origin) -> Result<(), UiError> {
        let window = windows::find_window(&origin.ancestors).ok_or_else(cannot_open)?;
        windows::bring_forward(window).then_some(()).ok_or_else(|| {
            error(
                ErrorCode::NotSupported,
                "Windows did not allow the switch. Look for the flashing taskbar button.",
            )
        })
    }
}

/// Linux has no way that works on every desktop, so the button is not offered.
#[cfg(not(any(target_os = "macos", windows)))]
impl Opener for SystemOpener {
    fn can_open(&self, _: &Origin) -> bool {
        false
    }

    fn open(&self, _: &Origin) -> Result<(), UiError> {
        Err(cannot_open())
    }
}

#[cfg(windows)]
mod windows {
    use windows_sys::Win32::{
        Foundation::{HWND, LPARAM},
        UI::WindowsAndMessaging::{
            EnumWindows, GetClassNameW, GetWindow, GetWindowTextLengthW, GetWindowThreadProcessId,
            IsIconic, IsWindowVisible, SetForegroundWindow, ShowWindow, GW_OWNER, SW_RESTORE,
        },
    };

    struct Search {
        /// (window, process)
        windows: Vec<(HWND, u32)>,
    }

    /// The main window of the nearest ancestor that has one.
    pub fn find_window(ancestors: &[u32]) -> Option<HWND> {
        let mut search = Search { windows: vec![] };
        // SAFETY: the callback only runs during this call, while `search` is alive.
        unsafe { EnumWindows(Some(collect), &mut search as *mut Search as LPARAM) };
        ancestors.iter().find_map(|pid| {
            let found = search.windows.iter().find(|(_, owner)| owner == pid);
            found.map(|(window, _)| *window)
        })
    }

    unsafe extern "system" fn collect(window: HWND, search: LPARAM) -> i32 {
        let search = &mut *(search as *mut Search);
        let is_main = IsWindowVisible(window) != 0
            && GetWindow(window, GW_OWNER).is_null()
            && GetWindowTextLengthW(window) > 0;
        if is_main && !is_desktop(window) {
            let mut pid = 0;
            GetWindowThreadProcessId(window, &mut pid);
            search.windows.push((window, pid));
        }
        1
    }

    /// Explorer started most programs. Its desktop, taskbar and folders are never the answer.
    unsafe fn is_desktop(window: HWND) -> bool {
        let mut class = [0u16; 64];
        let length = GetClassNameW(window, class.as_mut_ptr(), class.len() as i32);
        let class = String::from_utf16_lossy(&class[..usize::try_from(length).unwrap_or(0)]);
        matches!(class.as_str(), "Progman" | "WorkerW" | "CabinetWClass")
            || class.starts_with("Shell_")
    }

    pub fn bring_forward(window: HWND) -> bool {
        // SAFETY: stale window handles are allowed and only make these calls fail.
        unsafe {
            if IsIconic(window) != 0 {
                ShowWindow(window, SW_RESTORE);
            }
            SetForegroundWindow(window) != 0
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn origin(bundle: Option<&str>, program: Option<&str>) -> Origin {
        Origin {
            bundle_id: bundle.map(Into::into),
            term_program: program.map(Into::into),
            ..Origin::default()
        }
    }

    #[test]
    fn bundle_ids_are_checked() {
        let id = |b, p| bundle_id(&origin(b, p)).map(str::to_owned);
        assert_eq!(
            id(Some("com.googlecode.iterm2"), None).as_deref(),
            Some("com.googlecode.iterm2")
        );
        for bad in ["-a.b", "a b.c", "a.b;rm", "../x.y", "plain", ""] {
            assert_eq!(id(Some(bad), None), None, "{bad}");
        }
        assert_eq!(
            id(None, Some("Apple_Terminal")).as_deref(),
            Some("com.apple.Terminal")
        );
        assert_eq!(id(None, Some("x")), None);
    }

    #[test]
    fn nothing_to_open_is_an_error() {
        assert!(!SystemOpener.can_open(&Origin::default()));
        let e = SystemOpener.open(&Origin::default()).unwrap_err();
        assert_eq!(e.code, ErrorCode::NotSupported);
    }
}
