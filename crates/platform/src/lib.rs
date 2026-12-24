//! Operating system details that the app and the hook helper must agree on:
//! where the socket is, who may use it, and which process is the agent.

pub mod paths;
pub mod process;
pub mod security;
#[cfg(windows)]
pub mod windows_user;

/// Stable across builds and platforms (FNV-1a), unlike std's hasher. Not cryptographic.
pub fn stable_hash(bytes: &[u8]) -> String {
    let hash = bytes.iter().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| {
        (h ^ u64::from(*b)).wrapping_mul(0x0000_0100_0000_01b3)
    });
    format!("{hash:016x}")
}
