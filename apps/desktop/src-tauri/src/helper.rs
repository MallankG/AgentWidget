//! Keeps the hook helper at a path that survives updates and moves of the app, because that
//! path is written into the agents' settings.

use std::{
    fs, io,
    path::{Path, PathBuf},
    process,
};

const NAME: &str = if cfg!(windows) {
    "agentwidget-hook.exe"
} else {
    "agentwidget-hook"
};
const OLD: &str = ".old-";

/// `<home>/bin/agentwidget-hook[.exe]`
pub fn stable_path(home: &Path) -> PathBuf {
    home.join("bin").join(NAME)
}

/// Copies the helper that came with the app to its stable place.
pub fn install_bundled(home: &Path) -> io::Result<PathBuf> {
    // Tauri puts it beside the app, on every system.
    let source = std::env::current_exe()?.with_file_name(NAME);
    install(&source, &stable_path(home))
}

/// Replaces `target` in one step, so an agent never starts half a file.
fn install(source: &Path, target: &Path) -> io::Result<PathBuf> {
    // Read and write, not `fs::copy`: that would also copy macOS quarantine marks.
    let new = fs::read(source)?;
    let folder = target.parent().ok_or(io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(folder)?;
    remove_old(folder);
    if fs::read(target).is_ok_and(|current| current == new) && is_executable(target) {
        return Ok(target.to_owned());
    }
    let temp = folder.join(format!("{NAME}.new-{}", process::id()));
    let result = write_executable(&temp, &new).and_then(|()| replace(&temp, target));
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result.map(|()| target.to_owned())
}

fn replace(temp: &Path, target: &Path) -> io::Result<()> {
    match fs::rename(temp, target) {
        // Windows does not replace a program that is running, but it does let us rename it.
        Err(_) if cfg!(windows) && target.exists() => {
            let mut old = target.as_os_str().to_owned();
            old.push(format!("{OLD}{}", process::id()));
            let old = PathBuf::from(old);
            fs::rename(target, &old)?;
            fs::rename(temp, target).inspect_err(|_| {
                let _ = fs::rename(&old, target);
            })
        }
        result => result,
    }
}

/// Leftovers of earlier updates. One that still runs stays until next time.
fn remove_old(folder: &Path) {
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(&format!("{NAME}{OLD}")) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn write_executable(path: &Path, content: &[u8]) -> io::Result<()> {
    use io::Write;
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o755);
    let mut file = options.open(path)?;
    file.write_all(content)?;
    file.sync_all()
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(path).is_ok_and(|m| m.permissions().mode() & 0o100 != 0)
}

#[cfg(not(unix))]
fn is_executable(_: &Path) -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Place {
        _tmp: tempfile::TempDir,
        source: PathBuf,
        target: PathBuf,
    }

    fn place(content: &str) -> Place {
        let tmp = tempfile::tempdir().unwrap();
        let source = tmp.path().join("app").join(NAME);
        fs::create_dir_all(source.parent().unwrap()).unwrap();
        fs::write(&source, content).unwrap();
        let target = stable_path(&tmp.path().join("home"));
        Place {
            source,
            target,
            _tmp: tmp,
        }
    }

    fn files(target: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(target.parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn copies_then_updates() {
        let p = place("one");
        assert_eq!(install(&p.source, &p.target).unwrap(), p.target);
        assert_eq!(fs::read(&p.target).unwrap(), b"one");
        assert!(is_executable(&p.target));
        fs::write(&p.source, "two").unwrap();
        install(&p.source, &p.target).unwrap();
        assert_eq!(fs::read(&p.target).unwrap(), b"two");
        assert_eq!(files(&p.target), [NAME]);
    }

    #[test]
    fn same_content_is_left_alone() {
        let p = place("one");
        install(&p.source, &p.target).unwrap();
        let before = fs::metadata(&p.target).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        install(&p.source, &p.target).unwrap();
        let after = fs::metadata(&p.target).unwrap().modified().unwrap();
        assert_eq!(before, after);
    }

    #[test]
    fn a_missing_source_keeps_the_working_copy() {
        let p = place("one");
        install(&p.source, &p.target).unwrap();
        fs::remove_file(&p.source).unwrap();
        assert!(install(&p.source, &p.target).is_err());
        assert_eq!(fs::read(&p.target).unwrap(), b"one");
    }

    #[test]
    fn leftovers_go_and_other_files_stay() {
        let p = place("one");
        install(&p.source, &p.target).unwrap();
        let folder = p.target.parent().unwrap();
        fs::write(folder.join(format!("{NAME}{OLD}7")), "").unwrap();
        fs::write(folder.join("mine"), "").unwrap();
        install(&p.source, &p.target).unwrap();
        let mut expected = [NAME, "mine"];
        expected.sort();
        assert_eq!(files(&p.target), expected);
    }

    #[cfg(unix)]
    #[test]
    fn repairs_a_lost_executable_bit() {
        use std::os::unix::fs::PermissionsExt;
        let p = place("one");
        install(&p.source, &p.target).unwrap();
        fs::set_permissions(&p.target, fs::Permissions::from_mode(0o600)).unwrap();
        install(&p.source, &p.target).unwrap();
        assert!(is_executable(&p.target));
    }

    /// A real running program, because that is the case that fails on Windows.
    #[test]
    fn replaces_a_running_program() {
        let p = place("");
        let program = if cfg!(windows) {
            Path::new(r"C:\Windows\System32\PING.EXE").to_owned()
        } else {
            ["/bin/sleep", "/usr/bin/sleep"]
                .map(PathBuf::from)
                .into_iter()
                .find(|p| p.exists())
                .unwrap()
        };
        fs::copy(program, &p.source).unwrap();
        install(&p.source, &p.target).unwrap();
        let args: &[&str] = if cfg!(windows) {
            &["-n", "30", "127.0.0.1"]
        } else {
            &["30"]
        };
        let mut running = process::Command::new(&p.target)
            .args(args)
            .stdout(process::Stdio::null())
            .spawn()
            .unwrap();
        fs::write(&p.source, "new").unwrap();
        let result = install(&p.source, &p.target);
        running.kill().unwrap();
        running.wait().unwrap();
        result.unwrap();
        assert_eq!(fs::read(&p.target).unwrap(), b"new");
    }
}
