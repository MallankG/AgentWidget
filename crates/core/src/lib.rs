//! AgentWidget core: everything except windows and pixels. See docs/ARCHITECTURE.md.

pub mod adapters;
mod app;
pub mod clock;
pub mod files;
pub mod installer;
pub mod native_host;
pub mod opener;
pub mod risk;
mod server;
pub mod settings;
pub mod state;
pub mod text;

pub use app::{App, Config, StartError};
use aw_protocol::{ErrorCode, UiError};

pub(crate) fn error(code: ErrorCode, message: impl Into<String>) -> UiError {
    UiError {
        code,
        message: message.into(),
    }
}
