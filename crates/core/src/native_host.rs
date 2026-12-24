//! Registers the helper as the browser extension's native messaging host.

use crate::{error, files::write_atomic};
use aw_protocol::{ErrorCode, UiError};
use serde_json::json;
use std::path::{Path, PathBuf};

pub const HOST_NAME: &str = "com.agentwidget.host";

/// One browser's place for host manifests.
#[derive(Debug, PartialEq)]
struct Browser {
    /// Folder that exists once the browser has been used.
    profile: PathBuf,
    /// Windows finds the manifest through this key under HKEY_CURRENT_USER.
    registry: Option<&'static str>,
}

fn browsers(home: &Path) -> Vec<Browser> {
    let list: &[(&str, Option<&'static str>)] = if cfg!(target_os = "macos") {
        &[
            ("Library/Application Support/Google/Chrome", None),
            ("Library/Application Support/Microsoft Edge", None),
        ]
    } else if cfg!(windows) {
        &[
            (
                "AppData/Local/Google/Chrome",
                Some(r"Software\Google\Chrome"),
            ),
            (
                "AppData/Local/Microsoft/Edge",
                Some(r"Software\Microsoft\Edge"),
            ),
        ]
    } else {
        &[
            (".config/google-chrome", None),
            (".config/chromium", None),
            (".config/microsoft-edge", None),
        ]
    };
    list.iter()
        .map(|(profile, registry)| Browser {
            profile: home.join(profile),
            registry: *registry,
        })
        .collect()
}

/// Chrome extension ids are 32 letters from a to p.
fn is_extension_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| (b'a'..=b'p').contains(&b))
}

fn manifest(helper: &Path, extension_ids: &[String]) -> String {
    let origins: Vec<_> = extension_ids
        .iter()
        .map(|id| format!("chrome-extension://{id}/"))
        .collect();
    // `path` cannot carry arguments. The helper sees that a browser started it.
    let manifest = json!({
        "name": HOST_NAME,
        "description": "Shows browser chats in AgentWidget",
        "path": helper,
        "type": "stdio",
        "allowed_origins": origins,
    });
    serde_json::to_string_pretty(&manifest).expect("JSON values always serialise") + "\n"
}

/// Registers with every browser found. Returns the manifests written. Safe to repeat.
///
/// `home` is the user's home, `app_home` is AgentWidget's own folder.
pub fn install(
    home: &Path,
    app_home: &Path,
    helper: &Path,
    extension_ids: &[String],
) -> Result<Vec<PathBuf>, UiError> {
    if extension_ids.is_empty() || !extension_ids.iter().all(|id| is_extension_id(id)) {
        return Err(error(
            ErrorCode::NotSupported,
            "The browser extension id is missing or not valid.",
        ));
    }
    let text = manifest(helper, extension_ids);
    let mut written = vec![];
    for browser in browsers(home).iter().filter(|b| b.profile.is_dir()) {
        let path = manifest_path(browser, app_home);
        write_atomic(&path, text.as_bytes())
            .and_then(|()| register(browser, &path))
            .map_err(|e| error(ErrorCode::Io, format!("{}: {e}", path.display())))?;
        written.push(path);
    }
    Ok(written)
}

/// Removes everything `install` made.
pub fn uninstall(home: &Path, app_home: &Path) -> Result<(), UiError> {
    for browser in browsers(home) {
        let path = manifest_path(&browser, app_home);
        let removed = match std::fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => unregister(&browser),
        };
        removed.map_err(|e| error(ErrorCode::Io, format!("{}: {e}", path.display())))?;
    }
    Ok(())
}

fn manifest_path(browser: &Browser, app_home: &Path) -> PathBuf {
    let folder = match browser.registry {
        Some(_) => app_home.join("native-host"),
        None => browser.profile.join("NativeMessagingHosts"),
    };
    folder.join(format!("{HOST_NAME}.json"))
}

#[cfg(not(windows))]
fn register(_: &Browser, _: &Path) -> std::io::Result<()> {
    Ok(())
}

#[cfg(not(windows))]
fn unregister(_: &Browser) -> std::io::Result<()> {
    Ok(())
}

#[cfg(windows)]
use registry::{register, unregister};

#[cfg(windows)]
mod registry {
    use super::{Browser, HOST_NAME};
    use std::{io, os::windows::ffi::OsStrExt, path::Path, ptr};
    use windows_sys::Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS},
        System::Registry::{RegDeleteKeyW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ},
    };

    fn key(browser: &Browser) -> Option<Vec<u16>> {
        let root = browser.registry?;
        let key = format!(r"{root}\NativeMessagingHosts\{HOST_NAME}");
        Some(key.encode_utf16().chain([0]).collect())
    }

    /// The key's default value is the manifest path.
    pub fn register(browser: &Browser, manifest: &Path) -> io::Result<()> {
        let Some(key) = key(browser) else {
            return Ok(());
        };
        let value: Vec<u16> = manifest.as_os_str().encode_wide().chain([0]).collect();
        // SAFETY: both strings end with NUL and the size counts bytes including it.
        let status = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                ptr::null(),
                REG_SZ,
                value.as_ptr().cast(),
                (value.len() * 2) as u32,
            )
        };
        check(status)
    }

    pub fn unregister(browser: &Browser) -> io::Result<()> {
        let Some(key) = key(browser) else {
            return Ok(());
        };
        // SAFETY: the string ends with NUL.
        match unsafe { RegDeleteKeyW(HKEY_CURRENT_USER, key.as_ptr()) } {
            ERROR_FILE_NOT_FOUND => Ok(()),
            status => check(status),
        }
    }

    fn check(status: u32) -> io::Result<()> {
        match status {
            ERROR_SUCCESS => Ok(()),
            code => Err(io::Error::from_raw_os_error(code as i32)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::fs;

    const ID: &str = "abcdefghijklmnopabcdefghijklmnop";

    #[test]
    fn installs_for_browsers_in_use_and_uninstalls() {
        let tmp = tempfile::tempdir().unwrap();
        let (home, app) = (tmp.path(), tmp.path().join(".agentwidget"));
        let helper = home.join("Agent Widget").join("agentwidget-hook");
        let first = &browsers(home)[0];
        fs::create_dir_all(&first.profile).unwrap();

        let written = install(home, &app, &helper, &[ID.into()]).unwrap();
        assert_eq!(written, [manifest_path(first, &app)]);
        let json: Value = serde_json::from_str(&fs::read_to_string(&written[0]).unwrap()).unwrap();
        assert_eq!(json["name"], HOST_NAME);
        assert_eq!(json["type"], "stdio");
        assert_eq!(json["path"], helper.to_str().unwrap());
        assert_eq!(
            json["allowed_origins"],
            json!([format!("chrome-extension://{ID}/")])
        );
        assert_eq!(install(home, &app, &helper, &[ID.into()]).unwrap(), written);

        uninstall(home, &app).unwrap();
        assert!(!written[0].exists());
        uninstall(home, &app).unwrap();
    }

    #[test]
    fn refuses_bad_extension_ids() {
        let tmp = tempfile::tempdir().unwrap();
        for ids in [vec![], vec!["*".to_owned()], vec![ID.to_uppercase()]] {
            let e = install(tmp.path(), tmp.path(), Path::new("/h"), &ids).unwrap_err();
            assert_eq!(e.code, ErrorCode::NotSupported);
        }
    }
}
