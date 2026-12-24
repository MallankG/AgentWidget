//! `agentwidget --uninstall`: takes our hooks out of every agent's settings, and our entry out
//! of the browsers. The Windows uninstaller runs it. Settings and backups stay.

use aw_core::{
    installer::{Environment, Installer, AGENTS},
    native_host,
};

pub fn run() {
    let (Some(environment), Some(home)) =
        (Environment::from_system(), aw_platform::paths::app_home())
    else {
        return;
    };
    for problem in remove_all(environment, &home) {
        eprintln!("{problem}");
    }
}

/// Goes on after a problem, so one broken file does not keep the rest. Returns the problems.
fn remove_all(environment: Environment, home: &std::path::Path) -> Vec<String> {
    let user_home = environment.home.clone();
    let installer = Installer::new(environment, crate::helper::stable_path(home));
    let mut problems: Vec<String> = AGENTS
        .into_iter()
        .filter_map(|agent| {
            let preview = installer.preview_disconnect(agent);
            preview
                .and_then(|p| installer.disconnect(agent, &p.preview_hash))
                .err()
        })
        .map(|e| e.message)
        .collect();
    problems.extend(
        native_host::uninstall(&user_home, home)
            .err()
            .map(|e| e.message),
    );
    problems
}

#[cfg(test)]
mod tests {
    use super::*;
    use aw_protocol::{AgentKind, ConnectionStatus};
    use std::fs;

    #[test]
    fn removes_only_our_entries_from_every_agent() {
        let tmp = tempfile::tempdir().unwrap();
        let user = tmp.path().join("user");
        let home = tmp.path().join("aw");
        let environment = Environment {
            home: user.clone(),
            path: vec![],
            claude_config_dir: None,
            codex_home: None,
            copilot_home: None,
            windows: cfg!(windows),
        };
        fs::create_dir_all(user.join(".claude")).unwrap();
        fs::create_dir_all(user.join(".codex")).unwrap();
        fs::create_dir_all(user.join(".gemini")).unwrap();
        let mine = "{\n  \"model\": \"opus\"\n}\n";
        fs::write(user.join(".claude/settings.json"), mine).unwrap();
        // A file we cannot read must not stop the others.
        fs::write(user.join(".gemini/settings.json"), "{ // broken").unwrap();

        let installer = Installer::new(environment.clone(), crate::helper::stable_path(&home));
        for agent in [AgentKind::ClaudeCode, AgentKind::Codex] {
            let preview = installer.preview_connect(agent).unwrap();
            let setup = installer.connect(agent, &preview.preview_hash).unwrap();
            assert_eq!(setup.status, ConnectionStatus::Connected);
        }

        assert_eq!(remove_all(environment, &home).len(), 1);
        let after = fs::read_to_string(user.join(".claude/settings.json")).unwrap();
        assert_eq!(after, mine);
        assert!(!user.join(".codex/hooks.json").exists());
    }
}
