//! The commands from docs/ARCHITECTURE.md. `capabilities/` decides which window may call which.

use crate::{
    panel::{self, Page},
    pets::Pets,
    shell::{self, Shell},
};
use aw_core::App;
use aw_protocol::{
    AgentKind, AgentSetup, Answer, ErrorCode, Rect, Settings, SetupPreview, Snapshot, UiError,
};
use serde_json::Value;
use tauri::{AppHandle, State};

type Result<T> = std::result::Result<T, UiError>;

fn internal(cause: impl std::fmt::Display) -> UiError {
    UiError {
        code: ErrorCode::Internal,
        message: cause.to_string(),
    }
}

/// For everything that reads or writes files.
async fn blocking<T: Send + 'static>(
    shell: &Shell,
    work: impl FnOnce(&App) -> Result<T> + Send + 'static,
) -> Result<T> {
    let core = shell.core.clone();
    tauri::async_runtime::spawn_blocking(move || work(&core))
        .await
        .map_err(internal)?
}

#[tauri::command(async)]
pub fn get_snapshot(shell: State<'_, Shell>) -> Snapshot {
    shell.core.get_snapshot()
}

#[tauri::command(async)]
pub fn answer_request(shell: State<'_, Shell>, request_id: &str, answer: Answer) -> Result<()> {
    shell.core.answer_request(request_id, &answer)
}

#[tauri::command(async)]
pub fn mark_seen(shell: State<'_, Shell>, session_id: &str) {
    shell.core.mark_seen(session_id);
}

#[tauri::command]
pub async fn open_session(shell: State<'_, Shell>, session_id: String) -> Result<()> {
    shell.core.open_session(&session_id).await
}

#[tauri::command(async)]
pub fn get_settings(shell: State<'_, Shell>) -> Settings {
    shell.core.get_settings()
}

#[tauri::command]
pub async fn update_settings(app: AppHandle, patch: Value) -> Result<Settings> {
    tauri::async_runtime::spawn_blocking(move || shell::change_settings(&app, &patch))
        .await
        .map_err(internal)?
}

#[tauri::command]
pub async fn detect_agents(shell: State<'_, Shell>) -> Result<Vec<AgentSetup>> {
    blocking(&shell, |core| Ok(core.detect_agents())).await
}

#[tauri::command]
pub async fn preview_connect(shell: State<'_, Shell>, agent: AgentKind) -> Result<SetupPreview> {
    blocking(&shell, move |core| core.preview_connect(agent)).await
}

#[tauri::command]
pub async fn preview_disconnect(shell: State<'_, Shell>, agent: AgentKind) -> Result<SetupPreview> {
    blocking(&shell, move |core| core.preview_disconnect(agent)).await
}

#[tauri::command]
pub async fn connect_agent(
    shell: State<'_, Shell>,
    agent: AgentKind,
    preview_hash: String,
) -> Result<AgentSetup> {
    blocking(&shell, move |core| core.connect_agent(agent, &preview_hash)).await
}

#[tauri::command]
pub async fn disconnect_agent(
    shell: State<'_, Shell>,
    agent: AgentKind,
    preview_hash: String,
) -> Result<AgentSetup> {
    blocking(&shell, move |core| {
        core.disconnect_agent(agent, &preview_hash)
    })
    .await
}

#[tauri::command]
pub async fn send_test_request(shell: State<'_, Shell>) -> Result<()> {
    shell.core.send_test_request().await
}

#[tauri::command(async)]
pub fn set_hit_regions(pets: State<'_, Pets>, regions: Vec<Rect>) {
    pets.set_regions(regions);
}

#[tauri::command]
pub async fn begin_text_input(app: AppHandle, pets: State<'_, Pets>) -> Result<()> {
    pets.begin_text_input(&app).await;
    Ok(())
}

#[tauri::command]
pub async fn end_text_input(app: AppHandle, pets: State<'_, Pets>) -> Result<()> {
    pets.end_text_input(&app).await;
    Ok(())
}

#[tauri::command]
pub async fn open_panel(app: AppHandle, page: String) -> Result<()> {
    let page = Page::parse(&page).ok_or_else(|| UiError {
        code: ErrorCode::NotSupported,
        message: "There is no such page.".into(),
    })?;
    tauri::async_runtime::spawn_blocking(move || panel::open(&app, page))
        .await
        .map_err(internal)?
        .map_err(internal)
}
