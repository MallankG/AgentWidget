//! The normal window with sessions, settings and setup. Made when first needed.

use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder};

pub const LABEL: &str = "panel";

/// The only pages that can be opened. Nothing else ever reaches the address or a script.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Page {
    Sessions,
    Settings,
    Setup,
}

impl Page {
    pub fn parse(name: &str) -> Option<Self> {
        [Self::Sessions, Self::Settings, Self::Setup]
            .into_iter()
            .find(|p| p.name() == name)
    }

    fn name(self) -> &'static str {
        match self {
            Self::Sessions => "sessions",
            Self::Settings => "settings",
            Self::Setup => "setup",
        }
    }
}

/// Opens the panel, or brings it forward and changes the page. Not on the main thread:
/// Windows would hang while the window is made.
pub fn open(app: &AppHandle, page: Page) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(LABEL) {
        window.eval(format!("location.hash = '{}'", page.name()))?;
        window.unminimize()?;
        window.show()?;
        return window.set_focus();
    }
    let url = WebviewUrl::App(format!("panel.html#{}", page.name()).into());
    let window = WebviewWindowBuilder::new(app, LABEL, url)
        .title("AgentWidget")
        .inner_size(860.0, 700.0)
        .min_inner_size(480.0, 480.0)
        .center()
        .on_navigation(is_ours)
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .build()?;
    window.set_focus()
}

pub fn open_soon(app: &AppHandle, page: Page) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(e) = open(&app, page) {
            eprintln!("AgentWidget could not open its window: {e}");
        }
    });
}

/// Our windows only ever show our own files.
pub fn is_ours(url: &Url) -> bool {
    is_local(url) || (tauri::is_dev() && is_dev_server(url))
}

fn is_local(url: &Url) -> bool {
    // Windows cannot use own schemes in WebView2, so Tauri serves from this host there.
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => url.host_str() == Some("tauri.localhost") && url.port().is_none(),
        _ => false,
    }
}

fn is_dev_server(url: &Url) -> bool {
    url.scheme() == "http" && url.host_str() == Some("localhost") && url.port() == Some(1420)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_pages() {
        for page in [Page::Sessions, Page::Settings, Page::Setup] {
            assert_eq!(Page::parse(page.name()), Some(page));
        }
        for bad in [
            "",
            "Setup",
            "setup'",
            "setup\"; alert(1)",
            "../index",
            "about",
        ] {
            assert_eq!(Page::parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn only_our_own_files() {
        let local = |url: &str| is_local(&url.parse().unwrap());
        assert!(local("tauri://localhost/index.html"));
        assert!(local("tauri://localhost/panel.html#setup"));
        assert!(local("http://tauri.localhost/panel.html"));
        for bad in [
            "https://example.com/",
            "http://localhost:1420/",
            "http://tauri.localhost.example.com/",
            "http://tauri.localhost:8080/",
            "tauri://example.com/",
            "file:///etc/passwd",
            "data:text/html,hi",
            "javascript:alert(1)",
            "about:blank",
        ] {
            assert!(!local(bad), "{bad}");
        }
    }

    /// The compiler cannot check these files, so a test does.
    #[test]
    fn windows_get_only_the_rights_they_need() {
        for (file, label) in [
            (include_str!("../capabilities/pets.json"), "pets"),
            (include_str!("../capabilities/panel.json"), "panel"),
        ] {
            let capability: serde_json::Value = serde_json::from_str(file).unwrap();
            assert_eq!(capability["windows"], serde_json::json!([label]));
            assert_eq!(capability["local"], true);
            assert!(capability.get("remote").is_none());
            let rights = capability["permissions"].as_array().unwrap();
            for right in rights.iter().map(|r| r.as_str().unwrap()) {
                let known = right.starts_with("allow-")
                    || right.starts_with("core:event:allow-")
                    || right == "core:window:allow-start-dragging";
                assert!(known && !right.contains("emit"), "{right}");
            }
        }
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let app = &config["app"];
        assert_eq!(app["withGlobalTauri"], false);
        let csp = app["security"]["csp"].as_str().unwrap();
        assert!(csp.starts_with("default-src 'none'"));
        assert!(!csp.contains("unsafe") && !csp.contains("https:") && !csp.contains('*'));
    }
}
