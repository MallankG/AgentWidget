//! "Only this user" checks.

#[cfg(unix)]
mod unix {
    use std::{
        fs, io,
        os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt},
        path::Path,
    };

    pub fn current_uid() -> u32 {
        // SAFETY: geteuid has no preconditions and cannot fail.
        unsafe { libc::geteuid() }
    }

    /// Creates the folder (0700) or tightens it. Fails if it is a link or someone else's.
    pub fn ensure_private_dir(path: &Path) -> io::Result<()> {
        if let Err(e) = fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(path)
        {
            if e.kind() != io::ErrorKind::AlreadyExists {
                return Err(e);
            }
        }
        let meta = fs::symlink_metadata(path)?;
        if !meta.is_dir() || meta.uid() != current_uid() {
            return Err(not_ours(path));
        }
        if meta.mode() & 0o077 != 0 {
            fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
        }
        Ok(())
    }

    /// Read-only version for the helper: may we trust a socket in this folder?
    pub fn is_private_dir(path: &Path) -> bool {
        fs::symlink_metadata(path)
            .is_ok_and(|m| m.is_dir() && m.uid() == current_uid() && m.mode() & 0o077 == 0)
    }

    fn not_ours(path: &Path) -> io::Error {
        io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("{} is not a private folder of this user", path.display()),
        )
    }
}
#[cfg(unix)]
pub use unix::*;

/// Windows: folders under the user profile already belong to the user only.
#[cfg(windows)]
pub fn ensure_private_dir(path: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(path)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt};

    #[test]
    fn creates_and_tightens() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("a/b");
        ensure_private_dir(&dir).unwrap();
        assert!(is_private_dir(&dir));
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(!is_private_dir(&dir));
        ensure_private_dir(&dir).unwrap();
        assert!(is_private_dir(&dir));
    }

    #[test]
    fn refuses_symlinks() {
        let tmp = tempfile::tempdir().unwrap();
        let real = tmp.path().join("real");
        ensure_private_dir(&real).unwrap();
        let link = tmp.path().join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert!(ensure_private_dir(&link).is_err());
        assert!(!is_private_dir(&link));
    }
}
