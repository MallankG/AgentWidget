//! Safe file writing: readers see the old or the new content, never half of it.

use std::{
    fs, io,
    path::{Path, PathBuf},
};

/// Follows links, including a link whose target does not exist yet.
pub fn resolve(path: &Path) -> io::Result<PathBuf> {
    let mut path = path.to_path_buf();
    for _ in 0..32 {
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.file_type().is_symlink() => {
                let target = fs::read_link(&path)?;
                let parent = path.parent().unwrap_or(Path::new(""));
                path = parent.join(target);
            }
            _ => return Ok(path),
        }
    }
    Err(io::Error::other("too many links"))
}

/// Replaces the file behind `path`, keeping its permissions. New files are private to the user.
pub fn write_atomic(path: &Path, content: &[u8]) -> io::Result<()> {
    let target = resolve(path)?;
    let parent = target
        .parent()
        .ok_or_else(|| io::Error::other("path has no folder"))?;
    fs::create_dir_all(parent)?;
    let temp = temp_path(&target);
    let result = write_new(&temp, content).and_then(|()| {
        if let Ok(meta) = fs::metadata(&target) {
            fs::set_permissions(&temp, meta.permissions())?;
        }
        fs::rename(&temp, &target)
    });
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn temp_path(target: &Path) -> PathBuf {
    let mut random = [0u8; 8];
    getrandom::fill(&mut random).expect("the OS provides random numbers");
    let name = target.file_name().unwrap_or_default().to_string_lossy();
    let random = u64::from_le_bytes(random);
    target.with_file_name(format!(".{name}.agentwidget-{random:016x}.tmp"))
}

fn write_new(path: &Path, content: &[u8]) -> io::Result<()> {
    use io::Write;
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(path)?;
    file.write_all(content)?;
    file.sync_all()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    fn mode(path: &Path) -> u32 {
        fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn keeps_mode_and_links() {
        let tmp = tempfile::tempdir().unwrap();
        let real = tmp.path().join("dotfiles/settings.json");
        write_atomic(&real, b"1").unwrap();
        assert_eq!(mode(&real), 0o600);
        fs::set_permissions(&real, fs::Permissions::from_mode(0o644)).unwrap();
        let link = tmp.path().join("settings.json");
        symlink("dotfiles/settings.json", &link).unwrap();
        write_atomic(&link, b"2").unwrap();
        assert!(fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(fs::read(&real).unwrap(), b"2");
        assert_eq!(mode(&real), 0o644);
        assert_eq!(fs::read_dir(real.parent().unwrap()).unwrap().count(), 1);
    }

    #[test]
    fn dangling_and_circular_links() {
        let tmp = tempfile::tempdir().unwrap();
        let link = tmp.path().join("a");
        symlink("later", &link).unwrap();
        write_atomic(&link, b"x").unwrap();
        assert_eq!(fs::read(tmp.path().join("later")).unwrap(), b"x");
        symlink("c", tmp.path().join("b")).unwrap();
        symlink("b", tmp.path().join("c")).unwrap();
        assert!(write_atomic(&tmp.path().join("b"), b"x").is_err());
    }
}
