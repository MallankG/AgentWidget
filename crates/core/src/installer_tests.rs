use super::*;
use AgentKind::*;

struct Home {
    _tmp: tempfile::TempDir,
    installer: Installer,
}

fn environment(home: &Path, windows: bool) -> Environment {
    Environment {
        home: home.to_owned(),
        path: vec![home.join("bin")],
        claude_config_dir: None,
        codex_home: None,
        copilot_home: None,
        windows,
    }
}

impl Home {
    fn with_helper(helper: &str, windows: bool) -> Self {
        let tmp = tempfile::tempdir().unwrap();
        for dir in [".claude", ".codex", ".gemini", ".copilot"] {
            fs::create_dir(tmp.path().join(dir)).unwrap();
        }
        let installer = Installer::new(environment(tmp.path(), windows), helper.into());
        Self {
            _tmp: tmp,
            installer,
        }
    }

    fn new() -> Self {
        Self::with_helper("/opt/agentwidget-hook", false)
    }

    fn path(&self, agent: AgentKind) -> PathBuf {
        self.installer.config_path(agent).unwrap()
    }

    fn write(&self, agent: AgentKind, text: &str) {
        fs::write(self.path(agent), text).unwrap();
    }

    fn text(&self, agent: AgentKind) -> String {
        fs::read_to_string(self.path(agent)).unwrap()
    }

    fn json(&self, agent: AgentKind) -> Value {
        serde_json::from_str(&self.text(agent)).unwrap()
    }

    fn connect(&self, agent: AgentKind) -> AgentSetup {
        let preview = self.installer.preview_connect(agent).unwrap();
        let setup = self
            .installer
            .connect(agent, &preview.preview_hash)
            .unwrap();
        assert_eq!(self.text(agent), preview.after);
        setup
    }

    fn disconnect(&self, agent: AgentKind) -> AgentSetup {
        let preview = self.installer.preview_disconnect(agent).unwrap();
        self.installer
            .disconnect(agent, &preview.preview_hash)
            .unwrap()
    }

    fn status(&self, agent: AgentKind) -> ConnectionStatus {
        self.installer.setup(agent).status
    }
}

/// A lived-in settings file: other hooks, odd order, unknown keys, four-space indent.
const CLAUDE: &str = r#"{
    "model": "opus",
    "hooks": {
        "Stop": [
            {
                "hooks": [
                    { "type": "command", "command": "say done" }
                ]
            }
        ],
        "PreToolUse": [
            {
                "matcher": "Bash",
                "hooks": [
                    { "type": "command", "command": "/x/guard.sh", "timeout": 5 }
                ]
            }
        ],
        "Notification": []
    },
    "env": { "Z": "1", "A": "2" },
    "future": { "big": 12345678901234567, "f": 1.5, "n": null }
}
"#;

#[test]
fn detects_by_folder_or_program() {
    let tmp = tempfile::tempdir().unwrap();
    let installer = Installer::new(environment(tmp.path(), false), "/h".into());
    let statuses = |i: &Installer| -> Vec<_> { i.detect().into_iter().map(|s| s.status).collect() };
    assert_eq!(statuses(&installer), [ConnectionStatus::NotInstalled; 4]);
    fs::create_dir(tmp.path().join(".codex")).unwrap();
    fs::create_dir(tmp.path().join("bin")).unwrap();
    fs::write(tmp.path().join("bin/claude"), "").unwrap();
    assert_eq!(
        statuses(&installer)[..3],
        [
            ConnectionStatus::NotConnected,
            ConnectionStatus::NotConnected,
            ConnectionStatus::NotInstalled
        ]
    );
    let answers: Vec<_> = installer.detect().iter().map(|s| s.can_answer).collect();
    assert_eq!(answers, [true, true, false, false]);
    let windows = Installer::new(environment(tmp.path(), true), "/h".into());
    assert!(!windows.is_installed(ClaudeCode));
    fs::write(tmp.path().join("bin/claude.cmd"), "").unwrap();
    assert!(windows.is_installed(ClaudeCode));
}

#[test]
fn unsupported_agents_are_refused() {
    let home = Home::new();
    for agent in [Cursor, ChatgptWeb] {
        let e = home.installer.preview_connect(agent).unwrap_err();
        assert_eq!(e.code, ErrorCode::NotSupported);
    }
}

#[test]
fn merge_keeps_everything_and_disconnect_restores_it() {
    let home = Home::new();
    home.write(ClaudeCode, CLAUDE);
    let original = home.json(ClaudeCode);
    assert_eq!(home.connect(ClaudeCode).status, ConnectionStatus::Connected);

    let merged = home.json(ClaudeCode);
    let keys: Vec<_> = merged.as_object().unwrap().keys().collect();
    assert_eq!(keys, ["model", "hooks", "env", "future"]);
    assert_eq!(merged["future"], original["future"]);
    let env: Vec<_> = merged["env"].as_object().unwrap().keys().collect();
    assert_eq!(env, ["Z", "A"]);
    assert_eq!(
        merged["hooks"]["PreToolUse"][0],
        original["hooks"]["PreToolUse"][0]
    );
    assert_eq!(merged["hooks"]["Stop"][0], original["hooks"]["Stop"][0]);
    let ask = &merged["hooks"]["PermissionRequest"][0]["hooks"][0];
    assert_eq!(
        ask["command"],
        "'/opt/agentwidget-hook' hook --agent claude-code"
    );
    assert_eq!(ask["timeout"], 600);
    assert_eq!(merged["hooks"]["Stop"][1]["hooks"][0]["timeout"], 5);
    assert!(home.text(ClaudeCode).contains("\n    \"model\""));

    assert_eq!(
        home.disconnect(ClaudeCode).status,
        ConnectionStatus::NotConnected
    );
    assert_eq!(home.json(ClaudeCode), original);
    let order: Vec<_> = home.json(ClaudeCode)["hooks"]
        .as_object()
        .unwrap()
        .keys()
        .cloned()
        .collect();
    assert_eq!(order, ["Stop", "PreToolUse", "Notification"]);
}

#[test]
fn every_agent_round_trips_from_many_starting_points() {
    let starts = [
        "{}",
        "{ \"hooks\": {} }",
        "{\"a\":1}",
        "{ \"hooks\": { \"Stop\": [] } }",
        "{ \"hooks\": { \"Stop\": [{ \"hooks\": [] }] }, \"version\": 1 }",
        "",
        "\u{feff}{\"a\": 1}",
    ];
    for agent in AGENTS {
        for start in starts {
            let home = Home::new();
            fs::create_dir_all(home.path(agent).parent().unwrap()).unwrap();
            home.write(agent, start);
            home.connect(agent);
            assert_eq!(home.status(agent), ConnectionStatus::Connected);
            home.disconnect(agent);
            let clean = start.trim_start_matches('\u{feff}');
            let expected: Value = serde_json::from_str(clean).unwrap_or(json!({}));
            assert_eq!(home.json(agent), expected, "{agent:?} from {start:?}");
        }
    }
}

#[test]
fn a_file_we_created_is_removed_again() {
    for agent in AGENTS {
        let home = Home::new();
        let preview = home.installer.preview_connect(agent).unwrap();
        assert_eq!(preview.before, "");
        home.connect(agent);
        home.disconnect(agent);
        assert!(!home.path(agent).exists(), "{agent:?}");
        assert!(!backup_path(&home.path(agent)).exists());
    }
}

#[test]
fn a_file_we_created_stays_if_someone_used_it() {
    let home = Home::new();
    home.connect(ClaudeCode);
    let mut json = home.json(ClaudeCode);
    json["model"] = json!("opus");
    home.write(ClaudeCode, &json.to_string());
    home.disconnect(ClaudeCode);
    assert_eq!(home.json(ClaudeCode), json!({ "model": "opus" }));
}

#[test]
fn connecting_twice_changes_nothing() {
    for agent in AGENTS {
        let home = Home::new();
        home.connect(agent);
        let first = home.text(agent);
        // A stale hash does not matter when there is nothing to do.
        home.installer.connect(agent, "stale").unwrap();
        assert_eq!(home.text(agent), first);
        let preview = home.installer.preview_connect(agent).unwrap();
        assert_eq!(preview.before, preview.after);
    }
}

#[test]
fn old_or_damaged_entries_are_repaired() {
    let home = Home::new();
    home.write(ClaudeCode, CLAUDE);
    home.connect(ClaudeCode);
    let original = home.text(ClaudeCode);
    let backup = fs::read_to_string(backup_path(&home.path(ClaudeCode))).unwrap();
    assert_eq!(backup, CLAUDE);

    let moved = original.replace("/opt/agentwidget-hook", "/old place/agentwidget-hook");
    let mut missing: Value = serde_json::from_str(&original).unwrap();
    missing["hooks"]
        .as_object_mut()
        .unwrap()
        .remove("PermissionRequest");
    let slow = original.replace("\"timeout\": 600", "\"timeout\": 5");
    for damaged in [moved, missing.to_string(), slow] {
        home.write(ClaudeCode, &damaged);
        assert_eq!(home.status(ClaudeCode), ConnectionStatus::NeedsRepair);
        home.connect(ClaudeCode);
        assert_eq!(home.status(ClaudeCode), ConnectionStatus::Connected);
        assert_eq!(home.text(ClaudeCode).matches(HELPER_NAME).count(), 13);
        // The backup is still the file from before we ever touched it.
        let kept = fs::read_to_string(backup_path(&home.path(ClaudeCode))).unwrap();
        assert_eq!(kept, CLAUDE);
    }
}

#[test]
fn invalid_files_are_never_touched() {
    let bad = [
        "{ \"a\": 1, // comment\n }",
        "[]",
        "{",
        "\"x\"",
        "{ \"hooks\": [] }",
        "{ \"hooks\": { \"Stop\": {} } }",
    ];
    for text in bad {
        let home = Home::new();
        home.write(ClaudeCode, text);
        let e = home.installer.preview_connect(ClaudeCode).unwrap_err();
        assert_eq!(e.code, ErrorCode::ConfigInvalid, "{text}");
        let e = home.installer.connect(ClaudeCode, "x").unwrap_err();
        assert_eq!(e.code, ErrorCode::ConfigInvalid);
        assert_eq!(home.text(ClaudeCode), text);
        assert_eq!(home.status(ClaudeCode), ConnectionStatus::NotConnected);
    }
    let home = Home::new();
    fs::write(home.path(ClaudeCode), b"\xff\xfe").unwrap();
    let e = home.installer.preview_connect(ClaudeCode).unwrap_err();
    assert_eq!(e.code, ErrorCode::ConfigInvalid);
}

#[test]
fn files_that_would_lose_something_are_refused() {
    for (text, reason) in [
        (r#"{ "a": { "x": 1 }, "a": { "y": 2 } }"#, "twice"),
        (r#"{ "a": [{ "b": 1, "\u0062": 2 }] }"#, "twice"),
        (r#"{ "n": 123456789012345678901234567890 }"#, "number"),
        (r#"{ "n": [0.12345678901234567890123] }"#, "number"),
    ] {
        let home = Home::new();
        home.write(ClaudeCode, text);
        let e = home.installer.preview_connect(ClaudeCode).unwrap_err();
        assert_eq!(e.code, ErrorCode::ConfigInvalid, "{text}");
        assert!(e.message.contains(reason), "{}", e.message);
        assert!(home.installer.connect(ClaudeCode, "x").is_err());
        assert_eq!(home.text(ClaudeCode), text);
    }
    // Written differently, but the same value. Text inside strings does not count.
    let fine = r#"{ "a": [1.0, 1e2, 1.50, -0, 0.1, 2E-3, 18446744073709551615, -7],
        "s": "{\"a\": 123456789012345678901234567890, \"a\": 1}", "\\": ":" }"#;
    let home = Home::new();
    home.write(ClaudeCode, fine);
    home.connect(ClaudeCode);
    home.disconnect(ClaudeCode);
    let expected: Value = serde_json::from_str(fine).unwrap();
    assert_eq!(home.json(ClaudeCode), expected);
}

#[test]
fn a_change_after_the_preview_is_caught() {
    let home = Home::new();
    home.write(ClaudeCode, "{}");
    let preview = home.installer.preview_connect(ClaudeCode).unwrap();
    home.write(ClaudeCode, CLAUDE);
    let e = home
        .installer
        .connect(ClaudeCode, &preview.preview_hash)
        .unwrap_err();
    assert_eq!(e.code, ErrorCode::ConfigChanged);
    assert_eq!(home.text(ClaudeCode), CLAUDE);

    // Also when the file appears, or changes before disconnecting.
    let preview = home.installer.preview_connect(Codex).unwrap();
    home.write(Codex, "{}");
    let e = home.installer.connect(Codex, &preview.preview_hash);
    assert_eq!(e.unwrap_err().code, ErrorCode::ConfigChanged);
    home.connect(Codex);
    let preview = home.installer.preview_disconnect(Codex).unwrap();
    let edited = home.text(Codex) + " ";
    home.write(Codex, &edited);
    let e = home.installer.disconnect(Codex, &preview.preview_hash);
    assert_eq!(e.unwrap_err().code, ErrorCode::ConfigChanged);
    assert_eq!(home.text(Codex), edited);
}

#[test]
fn only_our_own_entries_are_recognised() {
    let ours = [
        json!({ "command": "'/a b/agentwidget-hook' hook --agent codex" }),
        json!({ "command": "\"C:\\Program Files\\x\\agentwidget-hook.exe\" hook --agent codex" }),
        json!({ "command": "& 'C:\\x\\agentwidget-hook.exe' hook --agent gemini-cli" }),
        json!({ "command": "/a/agentwidget-hook", "args": ["hook", "--agent", "codex"] }),
        json!({ "exec": "C:\\agentwidget-hook.exe", "args": ["hook", "--agent", "codex"] }),
    ];
    let theirs = [
        json!({ "command": "echo agentwidget-hook is great" }),
        json!({ "command": "/a/agentwidget-hook --version" }),
        json!({ "command": "/a/agentwidget-hook-wrapper hook --agent codex" }),
        json!({ "command": 4 }),
        json!(null),
        json!({ "type": "http", "url": "https://x/agentwidget-hook" }),
    ];
    for entry in ours {
        assert!(is_ours(&entry), "{entry}");
    }
    for entry in theirs {
        assert!(!is_ours(&entry), "{entry}");
    }
}

#[test]
fn our_entry_inside_the_users_group_is_removed_alone() {
    let home = Home::new();
    home.connect(ClaudeCode);
    let mut json = home.json(ClaudeCode);
    let other = json!({ "type": "command", "command": "beep" });
    json["hooks"]["Stop"][0]["hooks"]
        .as_array_mut()
        .unwrap()
        .insert(0, other.clone());
    home.write(ClaudeCode, &json.to_string());
    home.disconnect(ClaudeCode);
    assert_eq!(
        home.json(ClaudeCode),
        json!({ "hooks": { "Stop": [{ "hooks": [other] }] } })
    );
}

#[test]
fn windows_command_forms() {
    let helper = r"C:\Program Files\Agent Widget\agentwidget-hook.exe";
    let home = Home::with_helper(helper, true);
    let entry = |agent, event| home.installer.entry(agent, event);
    let claude = entry(ClaudeCode, "PermissionRequest");
    assert_eq!(claude["command"], helper);
    assert_eq!(claude["args"], json!(["hook", "--agent", "claude-code"]));
    assert_eq!(claude["onFailure"], "continue");
    assert_eq!(
        entry(Codex, "Stop")["command"],
        format!("\"{helper}\" hook --agent codex")
    );
    assert_eq!(
        entry(GeminiCli, "SessionEnd")["command"],
        format!("& '{helper}' hook --agent gemini-cli")
    );
    assert_eq!(entry(CopilotCli, "Stop")["exec"], helper);
    for agent in AGENTS {
        home.connect(agent);
        assert_eq!(home.status(agent), ConnectionStatus::Connected);
    }
}

#[test]
fn limits_and_steps_per_agent() {
    let home = Home::new();
    let entry = |agent, event| home.installer.entry(agent, event);
    let codex = entry(Codex, "PermissionRequest");
    assert_eq!(codex["timeout"], 90);
    assert_eq!(codex["statusMessage"], CODEX_WAITING);
    assert_eq!(entry(Codex, "Interrupt")["timeout"], 3);
    assert_eq!(entry(Codex, "SessionEnd")["timeout"], 3);
    assert_eq!(entry(GeminiCli, "BeforeTool")["timeout"], 5000);
    assert!(home.connect(Codex).next_step.unwrap().contains("/hooks"));
    assert_eq!(home.connect(ClaudeCode).next_step, None);
    let copilot = {
        home.connect(CopilotCli);
        home.json(CopilotCli)
    };
    assert_eq!(copilot["version"], 1);
    assert!(copilot["hooks"].get("PreToolUse").is_none());
    let mut json = home.json(ClaudeCode);
    json["disableAllHooks"] = json!(true);
    home.write(ClaudeCode, &json.to_string());
    assert!(home.installer.setup(ClaudeCode).next_step.is_some());
}

#[test]
fn custom_folders_are_honoured() {
    let tmp = tempfile::tempdir().unwrap();
    let mut env = environment(tmp.path(), false);
    env.claude_config_dir = Some(tmp.path().join("c"));
    env.codex_home = Some(tmp.path().join("x"));
    env.copilot_home = Some(tmp.path().join("p"));
    let installer = Installer::new(env, "/h/agentwidget-hook".into());
    let path = |agent| installer.config_path(agent).unwrap();
    assert_eq!(path(ClaudeCode), tmp.path().join("c/settings.json"));
    assert_eq!(path(Codex), tmp.path().join("x/hooks.json"));
    assert_eq!(
        path(CopilotCli),
        tmp.path().join("p/hooks/agentwidget.json")
    );
}

#[test]
fn a_translocated_mac_app_cannot_connect() {
    let home = Home::with_helper(
        "/private/var/folders/x/AppTranslocation/1/d/AgentWidget.app/Contents/MacOS/agentwidget-hook",
        false,
    );
    let e = home.installer.connect(ClaudeCode, "no-file").unwrap_err();
    assert!(e.message.contains("Applications"));
}

#[cfg(unix)]
mod unix {
    use super::*;
    use std::{
        os::unix::fs::{symlink, PermissionsExt},
        process::Command,
    };

    #[test]
    fn keeps_the_file_mode_and_symlink() {
        let home = Home::new();
        let real = home.path(ClaudeCode).with_file_name("dotfiles.json");
        fs::write(&real, CLAUDE).unwrap();
        fs::set_permissions(&real, fs::Permissions::from_mode(0o640)).unwrap();
        symlink(&real, home.path(ClaudeCode)).unwrap();
        home.connect(ClaudeCode);
        let link = fs::symlink_metadata(home.path(ClaudeCode)).unwrap();
        assert!(link.file_type().is_symlink());
        let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&real), 0o640);
        assert_eq!(mode(&backup_path(&home.path(ClaudeCode))), 0o640);
        home.disconnect(ClaudeCode);
        assert_eq!(
            home.json(ClaudeCode),
            serde_json::from_str::<Value>(CLAUDE).unwrap()
        );
    }

    /// The command line must survive real shells, whatever the folder is called.
    #[test]
    fn shells_run_the_command_from_awkward_folders() {
        for folder in ["with space", "it's", "a$HOME \"q\" `x`;&"] {
            let tmp = tempfile::tempdir().unwrap();
            let helper = tmp.path().join(folder).join(HELPER_NAME);
            fs::create_dir(helper.parent().unwrap()).unwrap();
            fs::write(&helper, "#!/bin/sh\necho \"$@\"\n").unwrap();
            fs::set_permissions(&helper, fs::Permissions::from_mode(0o755)).unwrap();
            let home = Home::with_helper(helper.to_str().unwrap(), false);
            for (agent, name) in [
                (ClaudeCode, "claude-code"),
                (Codex, "codex"),
                (GeminiCli, "gemini-cli"),
            ] {
                let entry = home.installer.entry(agent, "Stop");
                assert!(is_ours(&entry));
                for shell in ["sh", "bash"] {
                    let out = Command::new(shell)
                        .args(["-c", entry["command"].as_str().unwrap()])
                        .output()
                        .unwrap();
                    let text = String::from_utf8_lossy(&out.stdout);
                    assert_eq!(text.trim(), format!("hook --agent {name}"));
                }
            }
        }
    }
}
