//! Connects to the app, and only to an app of the same user.

use std::{io, path::Path, time::Duration};
use tokio::time::timeout;

/// The app is on this machine. If it does not answer at once, it is not there.
const CONNECT: Duration = Duration::from_millis(300);

pub async fn connect(home: &Path) -> io::Result<Stream> {
    timeout(CONNECT, open(home)).await?
}

#[cfg(unix)]
pub type Stream = tokio::net::UnixStream;

#[cfg(unix)]
async fn open(home: &Path) -> io::Result<Stream> {
    use aw_platform::security::{current_uid, is_private_dir};
    let path = std::path::PathBuf::from(aw_platform::paths::socket_path(home));
    let refused = || io::Error::from(io::ErrorKind::PermissionDenied);
    if !path.parent().is_some_and(is_private_dir) {
        return Err(refused());
    }
    let stream = Stream::connect(&path).await?;
    if stream.peer_cred()?.uid() != current_uid() {
        return Err(refused());
    }
    Ok(stream)
}

#[cfg(windows)]
pub type Stream = tokio::net::windows::named_pipe::NamedPipeClient;

#[cfg(windows)]
async fn open(home: &Path) -> io::Result<Stream> {
    use aw_platform::windows_user::is_owned_by_current_user;
    use std::os::windows::io::AsRawHandle;
    use tokio::net::windows::named_pipe::ClientOptions;
    use windows_sys::Win32::Foundation::ERROR_PIPE_BUSY;

    let name = aw_platform::paths::socket_path(home);
    loop {
        match ClientOptions::new().open(&name) {
            Ok(pipe) => {
                // SAFETY: the handle is open for as long as `pipe` lives.
                if unsafe { is_owned_by_current_user(pipe.as_raw_handle()) } {
                    return Ok(pipe);
                }
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            // Between two clients there is a short moment without a free pipe.
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) => {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            Err(e) => return Err(e),
        }
    }
}
