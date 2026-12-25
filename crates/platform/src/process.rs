//! Process ancestry and liveness. Runs on every hook, so it only uses direct OS calls.

use aw_protocol::{AgentKind, Origin};
use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Process {
    pub pid: u32,
    pub parent: u32,
    /// Executable name, may be cut short by the OS.
    pub name: String,
    /// Unix seconds. None when the OS will not say.
    pub started_at: Option<u64>,
}

const MAX_DEPTH: usize = 32;
const SHELLS: &[&str] = &[
    "sh",
    "bash",
    "zsh",
    "dash",
    "fish",
    "ksh",
    "tcsh",
    "csh",
    "ash",
    "busybox",
    "cmd",
    "powershell",
    "pwsh",
];

/// Where this process was started from.
pub fn origin(kind: AgentKind) -> Origin {
    let chain = ancestors(std::process::id());
    let agent = pick_agent(kind, &chain, arguments);
    let var = |name| std::env::var(name).ok().filter(|v| !v.is_empty());
    Origin {
        agent_pid: agent.map(|p| p.pid),
        agent_started_at: agent.and_then(|p| p.started_at),
        ancestors: chain.iter().map(|p| p.pid).collect(),
        bundle_id: var("__CFBundleIdentifier"),
        term_program: var("TERM_PROGRAM"),
    }
}

/// Agents start hooks directly or through one shell, so the agent is the nearest non-shell.
///
/// Codex is different: hooks usually run under one shared background server. It outlives the
/// session, and its parent is whichever terminal came first, not the one that asks. So a chain
/// through that server names no agent. See `codex_folders` for what to use instead.
fn pick_agent(
    kind: AgentKind,
    chain: &[Process],
    arguments: impl Fn(u32) -> Option<Vec<String>>,
) -> Option<&Process> {
    let mut candidates = chain.iter().filter(|p| p.pid > 1 && !is_shell(&p.name));
    let found = match kind {
        AgentKind::Codex => candidates
            .find(|p| is_codex(p))
            .filter(|p| arguments(p.pid).is_some_and(|args| !is_shared_server(&args))),
        _ => candidates.next(),
    };
    found.filter(|p| p.started_at.is_some())
}

fn is_codex(process: &Process) -> bool {
    process.name.to_ascii_lowercase().starts_with("codex")
}

/// Any `codex app-server ...`, also the helpers of the shared one.
fn is_server(args: &[String]) -> bool {
    args.iter().skip(1).any(|a| a == "app-server")
}

/// Listens on a socket for many terminals. An editor's own server talks over stdio instead, and
/// lives exactly as long as the editor needs it.
fn is_shared_server(args: &[String]) -> bool {
    let mut listen = args.iter().skip_while(|a| *a != "--listen").skip(1);
    let inline = args.iter().find_map(|a| a.strip_prefix("--listen="));
    let address = inline.or_else(|| listen.next().map(String::as_str));
    is_server(args) && address.is_some_and(|a| !a.starts_with("stdio"))
}

/// Working folder of every running Codex that is not a server. None where the OS will not say.
/// Looks at all processes, so call it only when needed.
pub fn codex_folders() -> Vec<Option<PathBuf>> {
    folders_of_codex(&all(), arguments, folder)
}

fn folders_of_codex(
    table: &[Process],
    arguments: impl Fn(u32) -> Option<Vec<String>>,
    folder: impl Fn(u32) -> Option<PathBuf>,
) -> Vec<Option<PathBuf>> {
    let is_server = |p: &Process| arguments(p.pid).is_some_and(|args| is_server(&args));
    // Servers start more programs named codex, such as sandboxes for commands.
    let is_terminal = |p: &&Process| {
        let parent = table.iter().find(|q| q.pid == p.parent);
        is_codex(p) && !is_server(p) && !parent.is_some_and(|q| is_codex(q) && is_server(q))
    };
    let terminals = table.iter().filter(is_terminal);
    terminals.map(|p| folder(p.pid)).collect()
}

fn is_shell(name: &str) -> bool {
    let name = name.trim_start_matches('-').to_ascii_lowercase();
    SHELLS.contains(&name.strip_suffix(".exe").unwrap_or(&name))
}

/// True while `pid` is the same process that started at `started_at`.
pub fn is_alive(pid: u32, started_at: Option<u64>) -> bool {
    match (info(pid), started_at) {
        (None, _) => false,
        // Clock corrections can shift the reported time a little.
        (Some(p), Some(expected)) => p.started_at.is_none_or(|t| t.abs_diff(expected) <= 2),
        (Some(_), None) => true,
    }
}

fn walk(start: u32, mut lookup: impl FnMut(u32) -> Option<Process>) -> Vec<Process> {
    let mut chain: Vec<Process> = vec![];
    let mut next = lookup(start).map(|p| p.parent);
    while let Some(pid) = next.filter(|p| *p != 0 && chain.len() < MAX_DEPTH) {
        if pid == start || chain.iter().any(|p| p.pid == pid) {
            break;
        }
        let Some(process) = lookup(pid) else { break };
        // A parent that is younger than its child is a reused pid.
        let child_start = chain.last().and_then(|c| c.started_at);
        if let (Some(parent), Some(child)) = (process.started_at, child_start) {
            if parent > child + 2 {
                break;
            }
        }
        next = Some(process.parent);
        chain.push(process);
    }
    chain
}

#[cfg(unix)]
pub fn ancestors(pid: u32) -> Vec<Process> {
    walk(pid, info)
}

#[cfg(target_os = "linux")]
pub fn info(pid: u32) -> Option<Process> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // The name is in brackets and may itself contain brackets and spaces.
    let (head, tail) = (stat.find('(')?, stat.rfind(')')?);
    let fields: Vec<&str> = stat[tail + 1..].split_whitespace().collect();
    if fields.first() == Some(&"Z") {
        return None; // exited, only waiting to be collected
    }
    let ticks: u64 = fields.get(19)?.parse().ok()?;
    // SAFETY: sysconf has no preconditions.
    let per_second = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
    let started_at = match (boot_time(), u64::try_from(per_second)) {
        (Some(boot), Ok(hz)) if hz > 0 => Some(boot + ticks / hz),
        _ => None,
    };
    Some(Process {
        pid,
        parent: fields.get(1)?.parse().ok()?,
        name: stat[head + 1..tail].to_owned(),
        started_at,
    })
}

#[cfg(target_os = "linux")]
fn arguments(pid: u32) -> Option<Vec<String>> {
    let raw = std::fs::read(format!("/proc/{pid}/cmdline")).ok()?;
    let text = String::from_utf8_lossy(&raw);
    Some(text.split_terminator('\0').map(Into::into).collect())
}

#[cfg(target_os = "linux")]
fn all() -> Vec<Process> {
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return vec![];
    };
    entries
        .filter_map(|e| info(e.ok()?.file_name().to_str()?.parse().ok()?))
        .collect()
}

#[cfg(target_os = "linux")]
fn folder(pid: u32) -> Option<PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/cwd")).ok()
}

#[cfg(target_os = "linux")]
fn boot_time() -> Option<u64> {
    static BOOT: std::sync::OnceLock<Option<u64>> = std::sync::OnceLock::new();
    *BOOT.get_or_init(|| {
        let stat = std::fs::read_to_string("/proc/stat").ok()?;
        let line = stat.lines().find_map(|l| l.strip_prefix("btime "))?;
        line.trim().parse().ok()
    })
}

#[cfg(target_os = "macos")]
pub fn info(pid: u32) -> Option<Process> {
    let mut raw = std::mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    // SAFETY: the buffer is valid for `size` bytes and all-zero is a valid proc_bsdinfo.
    let raw = unsafe {
        let got = libc::proc_pidinfo(
            i32::try_from(pid).ok()?,
            libc::PROC_PIDTBSDINFO,
            0,
            raw.as_mut_ptr().cast(),
            size,
        );
        if got != size {
            return None;
        }
        raw.assume_init()
    };
    if raw.pbi_status == libc::SZOMB {
        return None;
    }
    let name = |chars: &[libc::c_char]| {
        let bytes: Vec<u8> = chars
            .iter()
            .map(|c| *c as u8)
            .take_while(|b| *b != 0)
            .collect();
        String::from_utf8_lossy(&bytes).into_owned()
    };
    Some(Process {
        pid,
        parent: raw.pbi_ppid,
        name: name(&raw.pbi_comm),
        started_at: Some(raw.pbi_start_tvsec),
    })
}

#[cfg(target_os = "macos")]
fn all() -> Vec<Process> {
    // SAFETY: without a buffer it only returns the count. Then the size passed is the true one.
    let pids = unsafe {
        let count = libc::proc_listallpids(std::ptr::null_mut(), 0);
        // A few more, for programs started in between.
        let mut pids = vec![0i32; usize::try_from(count).unwrap_or(0) + 64];
        let size = std::mem::size_of_val(pids.as_slice()) as libc::c_int;
        let count = libc::proc_listallpids(pids.as_mut_ptr().cast(), size);
        pids.truncate(usize::try_from(count).unwrap_or(0));
        pids
    };
    let pids = pids.into_iter().filter_map(|pid| u32::try_from(pid).ok());
    pids.filter_map(info).collect()
}

#[cfg(target_os = "macos")]
fn folder(pid: u32) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStringExt;
    let mut raw = std::mem::MaybeUninit::<libc::proc_vnodepathinfo>::zeroed();
    let size = std::mem::size_of::<libc::proc_vnodepathinfo>() as libc::c_int;
    // SAFETY: the buffer is valid for `size` bytes and all-zero is a valid proc_vnodepathinfo.
    let raw = unsafe {
        let got = libc::proc_pidinfo(
            i32::try_from(pid).ok()?,
            libc::PROC_PIDVNODEPATHINFO,
            0,
            raw.as_mut_ptr().cast(),
            size,
        );
        if got != size {
            return None;
        }
        raw.assume_init()
    };
    let path = raw.pvi_cdir.vip_path.iter().flatten();
    let path: Vec<u8> = path.map(|c| *c as u8).take_while(|b| *b != 0).collect();
    (!path.is_empty()).then(|| std::ffi::OsString::from_vec(path).into())
}

#[cfg(target_os = "macos")]
fn arguments(pid: u32) -> Option<Vec<String>> {
    let mut name = [
        libc::CTL_KERN,
        libc::KERN_PROCARGS2,
        i32::try_from(pid).ok()?,
    ];
    let mut size: libc::size_t = 0;
    // SAFETY: the first call only asks for the size; the second writes at most `size` bytes
    // into a buffer of that length.
    let raw = unsafe {
        let (mib, none) = (name.as_mut_ptr(), std::ptr::null_mut());
        if libc::sysctl(mib, 3, none, &mut size, none, 0) != 0 {
            return None;
        }
        let mut buffer = vec![0u8; size];
        if libc::sysctl(mib, 3, buffer.as_mut_ptr().cast(), &mut size, none, 0) != 0 {
            return None;
        }
        buffer.truncate(size);
        buffer
    };
    // Layout: argument count, program path, padding zeros, arguments, environment.
    let (count, rest) = raw.split_first_chunk::<4>()?;
    let count = usize::try_from(i32::from_ne_bytes(*count)).ok()?;
    let path_end = rest.iter().position(|b| *b == 0)?;
    let args = &rest[path_end..];
    let start = args.iter().position(|b| *b != 0)?;
    let args = args[start..].split(|b| *b == 0).take(count);
    Some(
        args.map(|a| String::from_utf8_lossy(a).into_owned())
            .collect(),
    )
}

#[cfg(all(unix, not(any(target_os = "linux", target_os = "macos"))))]
fn arguments(_pid: u32) -> Option<Vec<String>> {
    None
}

#[cfg(all(unix, not(any(target_os = "linux", target_os = "macos"))))]
fn all() -> Vec<Process> {
    vec![]
}

#[cfg(all(unix, not(any(target_os = "linux", target_os = "macos"))))]
fn folder(_pid: u32) -> Option<PathBuf> {
    None
}

#[cfg(all(unix, not(any(target_os = "linux", target_os = "macos"))))]
pub fn info(_pid: u32) -> Option<Process> {
    None
}

#[cfg(windows)]
pub fn ancestors(pid: u32) -> Vec<Process> {
    let all = windows::snapshot();
    walk(pid, |pid| {
        let mut process = all.iter().find(|p| p.pid == pid)?.clone();
        process.started_at = windows::times(pid).map(|t| t.0);
        Some(process)
    })
}

/// Without start times, which would mean opening every process.
#[cfg(windows)]
fn all() -> Vec<Process> {
    windows::snapshot()
}

/// Only readable from the other process's memory, so do not try.
#[cfg(windows)]
fn folder(_pid: u32) -> Option<PathBuf> {
    None
}

#[cfg(windows)]
fn arguments(pid: u32) -> Option<Vec<String>> {
    Some(split_arguments(&windows::command_line(pid)?))
}

/// Good enough to tell words apart: quotes group, and escaped quotes do not matter here.
#[cfg_attr(not(windows), allow(dead_code))]
fn split_arguments(line: &str) -> Vec<String> {
    let mut quoted = false;
    let words = line.split(|c: char| {
        quoted ^= c == '"';
        c.is_whitespace() && !quoted
    });
    let words = words.filter(|w| !w.is_empty());
    words.map(|w| w.replace('"', "")).collect()
}

/// Windows has no cheap way to ask one process for its parent, so `parent` is 0 here.
#[cfg(windows)]
pub fn info(pid: u32) -> Option<Process> {
    let (started_at, running) = windows::times(pid)?;
    running.then(|| Process {
        pid,
        parent: 0,
        name: String::new(),
        started_at: Some(started_at),
    })
}

#[cfg(windows)]
mod windows {
    use super::Process;
    use windows_sys::Wdk::System::Threading::{
        NtQueryInformationProcess, ProcessCommandLineInformation,
    };
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME, INVALID_HANDLE_VALUE, UNICODE_STRING},
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
                TH32CS_SNAPPROCESS,
            },
            Threading::{
                GetExitCodeProcess, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
            },
        },
    };

    const STILL_ACTIVE: u32 = 259;

    /// All processes, without start times.
    pub fn snapshot() -> Vec<Process> {
        let mut found = vec![];
        // SAFETY: the handle is checked and closed; the entry has its size set as required.
        unsafe {
            let handle = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if handle == INVALID_HANDLE_VALUE {
                return found;
            }
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut more = Process32FirstW(handle, &mut entry);
            while more != 0 {
                let end = entry.szExeFile.iter().position(|c| *c == 0);
                let name = String::from_utf16_lossy(&entry.szExeFile[..end.unwrap_or(0)]);
                found.push(Process {
                    pid: entry.th32ProcessID,
                    parent: entry.th32ParentProcessID,
                    name,
                    started_at: None,
                });
                more = Process32NextW(handle, &mut entry);
            }
            CloseHandle(handle);
        }
        found
    }

    pub fn command_line(pid: u32) -> Option<String> {
        // SAFETY: the buffer is aligned and its true size is passed on. On success it starts
        // with a UNICODE_STRING whose text lies inside the same buffer.
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return None;
            }
            // A command line has at most 32767 characters.
            let mut buffer = vec![0u64; 8200];
            let status = NtQueryInformationProcess(
                handle,
                ProcessCommandLineInformation,
                buffer.as_mut_ptr().cast(),
                (buffer.len() * 8) as u32,
                std::ptr::null_mut(),
            );
            CloseHandle(handle);
            let text = &*buffer.as_ptr().cast::<UNICODE_STRING>();
            if status < 0 || text.Buffer.is_null() {
                return None;
            }
            let units = std::slice::from_raw_parts(text.Buffer, usize::from(text.Length) / 2);
            Some(String::from_utf16_lossy(units))
        }
    }

    /// (start time in Unix seconds, still running)
    pub fn times(pid: u32) -> Option<(u64, bool)> {
        // SAFETY: the handle is checked and closed; all out pointers are valid locals.
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return None;
            }
            let mut t: [FILETIME; 4] = std::mem::zeroed();
            let [created, exited, kernel, user] = &mut t;
            let times_ok = GetProcessTimes(handle, created, exited, kernel, user) != 0;
            let mut code = 0;
            let code_ok = GetExitCodeProcess(handle, &mut code) != 0;
            CloseHandle(handle);
            if !times_ok || !code_ok {
                return None;
            }
            let ticks = (u64::from(t[0].dwHighDateTime) << 32) | u64::from(t[0].dwLowDateTime);
            // 100 ns ticks since 1601 to seconds since 1970.
            let seconds = (ticks / 10_000_000).checked_sub(11_644_473_600)?;
            Some((seconds, code == STILL_ACTIVE))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake(pid: u32, parent: u32, name: &str) -> Process {
        Process {
            pid,
            parent,
            name: name.into(),
            started_at: Some(1000 + u64::from(1000 - pid)),
        }
    }

    #[test]
    fn agent_is_the_nearest_non_shell() {
        let chain = [
            fake(9, 8, "sh"),
            fake(8, 7, "claude"),
            fake(7, 1, "-zsh"),
            fake(1, 0, "launchd"),
        ];
        let pick =
            |chain: &[Process]| pick_agent(AgentKind::ClaudeCode, chain, |_| None).map(|p| p.pid);
        assert_eq!(pick(&chain), Some(8));
        assert_eq!(pick(&[fake(9, 1, "cmd.exe"), fake(1, 0, "init")]), None);
    }

    const SHARED: &str = "codex app-server --listen unix:// --managed-daemon";

    /// Processes with their command lines and folders.
    type Table = [(Process, &'static str, Option<&'static str>)];

    fn args(table: &Table, pid: u32) -> Option<Vec<String>> {
        let row = table.iter().find(|r| r.0.pid == pid)?;
        Some(split_arguments(row.1))
    }

    #[test]
    fn a_chain_through_the_shared_codex_server_names_no_agent() {
        let pick = |table: &Table| {
            let chain: Vec<_> = table.iter().map(|r| r.0.clone()).collect();
            pick_agent(AgentKind::Codex, &chain, |pid| args(table, pid)).map(|p| p.pid)
        };
        let shell = (fake(9, 8, "zsh"), "zsh -lc x", None);
        let tui = (fake(7, 6, "codex.exe"), "codex --model x", None);
        let server = |line| (fake(8, 7, "codex"), line, None);
        // The terminal above the server may belong to another session.
        assert_eq!(pick(&[shell.clone(), server(SHARED), tui.clone()]), None);
        let inline = "codex app-server --listen=ws://127.0.0.1:1";
        assert_eq!(pick(&[shell.clone(), server(inline)]), None);
        assert_eq!(pick(&[shell.clone(), tui.clone()]), Some(7));
        // An editor's own server.
        let stdio = "codex app-server --analytics-default-enabled";
        assert_eq!(pick(&[shell.clone(), server(stdio)]), Some(8));
        // Only the prompt mentions it.
        let prompt = "codex \"fix app-server --listen unix://\"";
        assert_eq!(pick(&[shell, server(prompt)]), Some(8));
    }

    #[test]
    fn finds_the_folder_of_every_codex_terminal() {
        let table = [
            (fake(20, 1, "zsh"), "zsh", Some("/a")),
            (fake(21, 20, "codex"), "/bin/codex", Some("/a")),
            (fake(22, 21, "codex"), SHARED, Some("/server")),
            (
                fake(23, 21, "codex"),
                "codex app-server daemon loop",
                Some("/server"),
            ),
            (
                fake(24, 22, "codex"),
                "codex-linux-sandbox ls",
                Some("/sandbox"),
            ),
            (fake(30, 1, "node"), "node codex.js", Some("/b")),
            (fake(31, 30, "codex.exe"), "codex resume", None),
        ];
        let processes: Vec<_> = table.iter().map(|r| r.0.clone()).collect();
        let folder = |pid| table.iter().find(|r| r.0.pid == pid)?.2.map(PathBuf::from);
        let found = folders_of_codex(&processes, |pid| args(&table, pid), folder);
        assert_eq!(found, [Some("/a".into()), None]);
    }

    #[test]
    fn the_real_process_table_has_this_process() {
        let me = std::process::id();
        let table = all();
        let found = table.iter().find(|p| p.pid == me).expect("this process");
        assert!(table.iter().any(|p| p.pid == found.parent));
        let own = arguments(me).expect("own command line");
        assert!(own[0].contains("aw_platform"), "{own:?}");
        if cfg!(unix) {
            let expected = std::env::current_dir().unwrap().canonicalize().unwrap();
            assert_eq!(folder(me), Some(expected));
        }
    }

    #[test]
    fn walk_survives_loops_and_reused_pids() {
        let looped = [fake(3, 2, "a"), fake(2, 3, "b")];
        let chain = walk(3, |pid| looped.iter().find(|p| p.pid == pid).cloned());
        assert_eq!(chain.len(), 1);
        let mut young = fake(1, 0, "reused");
        young.started_at = Some(9_999);
        let all = [fake(3, 2, "a"), fake(2, 1, "b"), young];
        let chain = walk(3, |pid| all.iter().find(|p| p.pid == pid).cloned());
        assert_eq!(chain.iter().map(|p| p.pid).collect::<Vec<_>>(), [2]);
    }

    #[test]
    fn knows_the_real_parent_and_its_start_time() {
        let chain = ancestors(std::process::id());
        let parent = chain.first().expect("a parent process");
        assert!(is_alive(parent.pid, parent.started_at));
        assert!(!is_alive(parent.pid, parent.started_at.map(|t| t - 1000)));
    }

    #[test]
    fn notices_an_exited_child() {
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .arg("--list")
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let pid = child.id();
        child.wait().unwrap();
        assert!(!is_alive(pid, Some(1)));
    }
}
