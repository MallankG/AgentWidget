//! AgentWidget's desktop shell: windows, tray and commands around `aw_core::App`.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod effects;
mod geometry;
mod helper;
mod panel;
mod pets;
mod platform;
mod shell;
mod tray;
mod uninstall;

fn main() {
    if std::env::args().any(|a| a == "--uninstall") {
        uninstall::run();
        return;
    }
    shell::run();
}
