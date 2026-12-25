//! Folder and socket locations. See "Files and socket" in docs/ARCHITECTURE.md.

use std::{
    ffi::OsString,
    path::{Path, PathBuf},
};

/// Longest socket path we use directly. macOS allows 104 bytes including the final NUL.
pub const MAX_SOCKET_PATH: usize = 100;

pub fn user_home() -> Option<PathBuf> {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(var)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/// `AGENTWIDGET_HOME`, else `~/.agentwidget`.
pub fn app_home() -> Option<PathBuf> {
    match std::env::var_os("AGENTWIDGET_HOME").filter(|v| !v.is_empty()) {
        Some(home) => Some(PathBuf::from(home)),
        None => user_home().map(|h| h.join(".agentwidget")),
    }
}

/// Unix socket path, or the Windows pipe name.
#[cfg(unix)]
pub fn socket_path(home: &Path) -> OsString {
    use std::os::unix::ffi::OsStrExt;
    let direct = home.join("run").join("aw.sock");
    if direct.as_os_str().len() <= MAX_SOCKET_PATH {
        return direct.into();
    }
    let hash = crate::stable_hash(home.as_os_str().as_bytes());
    PathBuf::from(format!("/tmp/aw-{}-{hash}", crate::security::current_uid()))
        .join("aw.sock")
        .into()
}

#[cfg(windows)]
pub fn socket_path(home: &Path) -> OsString {
    let user = std::env::var("USERNAME").unwrap_or_default();
    // Windows paths ignore case and accept both slashes.
    let home = home.to_string_lossy().replace('/', "\\").to_lowercase();
    let key = format!("{}\n{}", home.trim_end_matches('\\'), user.to_lowercase());
    format!(
        r"\\.\pipe\agentwidget-{}",
        crate::stable_hash(key.as_bytes())
    )
    .into()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn short_home_uses_run_folder() {
        assert_eq!(
            socket_path(Path::new("/home/me/.agentwidget")),
            "/home/me/.agentwidget/run/aw.sock"
        );
    }

    #[test]
    fn long_home_falls_back_to_a_short_private_path() {
        let a = Path::new("/").join("x".repeat(120));
        let b = Path::new("/").join("y".repeat(120));
        let path = socket_path(&a);
        assert!(path.to_str().unwrap().starts_with("/tmp/aw-"));
        assert!(path.len() <= MAX_SOCKET_PATH);
        assert_eq!(path, socket_path(&a));
        assert_ne!(path, socket_path(&b));
    }
}
