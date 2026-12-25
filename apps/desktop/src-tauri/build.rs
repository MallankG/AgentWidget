/// Every command. Naming them here makes Tauri refuse each one unless a file in
/// `capabilities/` allows it for that window.
const COMMANDS: &[&str] = &[
    "get_snapshot",
    "answer_request",
    "mark_seen",
    "open_session",
    "get_settings",
    "update_settings",
    "detect_agents",
    "preview_connect",
    "preview_disconnect",
    "connect_agent",
    "disconnect_agent",
    "send_test_request",
    "set_hit_regions",
    "begin_text_input",
    "end_text_input",
    "open_panel",
];

fn main() {
    println!("cargo:rerun-if-changed=../../extension/EXTENSION_ID");
    let commands = tauri_build::AppManifest::new().commands(COMMANDS);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands))
        .expect("the Tauri configuration is valid");
}
