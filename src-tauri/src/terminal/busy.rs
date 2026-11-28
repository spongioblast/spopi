// ABOUTME: Decides whether a live terminal has a command in the foreground.
// ABOUTME: An idle shell prompt is not busy; a Pi command tab is busy until its process exits.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::Duration;

use portable_pty::MasterPty;
use serde_json::{json, Value};

use super::manager::TerminalManager;
use super::recover_lock;
use crate::platform::window_owner::OwnerId;

/// Wakes the busy poller when a terminal appears or a command is submitted.
pub(in crate::terminal) struct BusyWatch {
    started: std::sync::atomic::AtomicBool,
    kick: Mutex<BusyKick>,
    cv: Condvar,
}

struct BusyKick {
    requested: bool,
}

impl BusyWatch {
    pub(in crate::terminal) fn new() -> Self {
        Self {
            started: std::sync::atomic::AtomicBool::new(false),
            kick: Mutex::new(BusyKick { requested: false }),
            cv: Condvar::new(),
        }
    }
}

/// One toolhelp snapshot (Windows) reused for every shell in a pass.
pub(in crate::terminal) struct BusyProbe {
    #[cfg(windows)]
    processes: Vec<(u32, u32, String)>,
}

impl BusyProbe {
    pub(in crate::terminal) fn capture() -> Self {
        Self {
            #[cfg(windows)]
            processes: walk_processes(),
        }
    }

    /// `agent_command` is a `Pi: …` tab: the shell exists only to run that command,
    /// so it is busy for the whole time that process is alive. An interactive shell
    /// is busy only when a command is in the foreground.
    pub(in crate::terminal) fn is_busy(
        &self,
        master: &dyn MasterPty,
        shell_pid: u32,
        agent_command: bool,
    ) -> bool {
        if shell_pid == 0 {
            return false;
        }
        if agent_command {
            return process_alive(shell_pid);
        }
        self.shell_has_command(master, shell_pid)
    }

    #[cfg(unix)]
    fn shell_has_command(&self, master: &dyn MasterPty, shell_pid: u32) -> bool {
        foreground_is_command(master, shell_pid)
    }

    #[cfg(windows)]
    fn shell_has_command(&self, master: &dyn MasterPty, shell_pid: u32) -> bool {
        let _ = master;
        has_running_command(shell_pid, &self.processes)
    }

    #[cfg(not(any(unix, windows)))]
    fn shell_has_command(&self, master: &dyn MasterPty, shell_pid: u32) -> bool {
        let _ = (self, master, shell_pid);
        false
    }
}

struct BusySample {
    owner: OwnerId,
    workspace: std::path::PathBuf,
    terminal_id: String,
    busy: bool,
}

impl TerminalManager {
    fn collect_busy(&self) -> Vec<BusySample> {
        let probe = BusyProbe::capture();
        let agents: HashSet<(String, u64)> = {
            let runs = recover_lock(&self.inner.agent_runs);
            runs.iter()
                .map(|(id, run)| (id.clone(), run.generation))
                .collect()
        };
        let live = recover_lock(&self.inner.live);
        let mut samples = Vec::with_capacity(live.len());
        for (id, terminal) in live.iter() {
            let pid = terminal
                .child
                .as_ref()
                .and_then(|child| child.process_id())
                .unwrap_or(0);
            let agent = agents.contains(&(id.clone(), terminal.generation));
            samples.push(BusySample {
                owner: terminal.owner.clone(),
                workspace: terminal.workspace_root.clone(),
                terminal_id: id.clone(),
                busy: probe.is_busy(&*terminal.master, pid, agent),
            });
        }
        samples
    }

    pub(in crate::terminal) fn busy_terminal_ids(&self) -> HashSet<String> {
        self.collect_busy()
            .into_iter()
            .filter(|sample| sample.busy)
            .map(|sample| sample.terminal_id)
            .collect()
    }

    /// Current flags for one window. Idle shells are included as `busy: false`.
    pub(in crate::terminal) fn busy_message(
        &self,
        owner: &OwnerId,
        workspace: &std::path::Path,
    ) -> Value {
        let tabs: Vec<Value> = self
            .collect_busy()
            .into_iter()
            .filter(|sample| &sample.owner == owner && sample.workspace == workspace)
            .map(|sample| {
                json!({
                    "terminalId": sample.terminal_id,
                    "busy": sample.busy,
                })
            })
            .collect();
        json!({ "type": "terminal_busy", "tabs": tabs })
    }

    /// A shell was created, a command was submitted, or a process exited.
    /// The poller checks shortly after, and only while some terminal exists.
    pub(in crate::terminal) fn note_terminal_activity(&self) {
        self.ensure_busy_poll();
        let mut kick = recover_lock(&self.inner.busy_watch.kick);
        kick.requested = true;
        self.inner.busy_watch.cv.notify_one();
    }

    fn ensure_busy_poll(&self) {
        if recover_lock(&self.inner.event_sink).is_none() {
            return;
        }
        if self
            .inner
            .busy_watch
            .started
            .swap(true, std::sync::atomic::Ordering::SeqCst)
        {
            return;
        }
        let manager = self.clone();
        let _ = std::thread::Builder::new()
            .name("spopi-term-busy".into())
            .spawn(move || manager.busy_poll_loop());
    }

    /// Pushes `terminal_busy` only when a flag changes. `beforeunload` reads the
    /// page's copy of that push; the close dialog also asks `terminal_busy` directly.
    fn busy_poll_loop(&self) {
        let mut published: BTreeMap<String, bool> = BTreeMap::new();
        let mut previous_owners: HashSet<OwnerId> = HashSet::new();
        loop {
            let samples = self.collect_busy();
            let flags: BTreeMap<String, bool> = samples
                .iter()
                .map(|sample| (sample.terminal_id.clone(), sample.busy))
                .collect();
            if flags != published {
                self.emit_busy(&samples, &previous_owners);
                previous_owners = samples.iter().map(|sample| sample.owner.clone()).collect();
                published = flags;
            }

            let mut kick = recover_lock(&self.inner.busy_watch.kick);
            if samples.is_empty() {
                while !kick.requested {
                    kick = wait_kick(&self.inner.busy_watch, kick);
                }
                kick.requested = false;
                drop(kick);
                std::thread::sleep(Duration::from_millis(200));
                continue;
            }
            let requested = kick.requested;
            kick.requested = false;
            let timeout = if requested {
                Duration::from_millis(200)
            } else {
                Duration::from_secs(1)
            };
            let _guard = wait_kick_timeout(&self.inner.busy_watch, kick, timeout);
        }
    }

    fn emit_busy(&self, samples: &[BusySample], previous_owners: &HashSet<OwnerId>) {
        let mut by_owner: HashMap<OwnerId, Vec<Value>> = HashMap::new();
        for owner in previous_owners {
            by_owner.entry(owner.clone()).or_default();
        }
        for sample in samples {
            by_owner
                .entry(sample.owner.clone())
                .or_default()
                .push(json!({
                    "terminalId": sample.terminal_id,
                    "busy": sample.busy,
                }));
        }
        for (owner, tabs) in by_owner {
            self.emit(
                &owner,
                json!({
                    "type": "terminal_event",
                    "payload": { "type": "terminal_busy", "tabs": tabs }
                }),
            );
        }
    }
}

fn wait_kick<'a>(
    watch: &'a BusyWatch,
    guard: MutexGuard<'a, BusyKick>,
) -> MutexGuard<'a, BusyKick> {
    match watch.cv.wait(guard) {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn wait_kick_timeout<'a>(
    watch: &'a BusyWatch,
    guard: MutexGuard<'a, BusyKick>,
    timeout: Duration,
) -> MutexGuard<'a, BusyKick> {
    match watch.cv.wait_timeout(guard, timeout) {
        Ok((guard, _)) => guard,
        Err(poisoned) => poisoned.into_inner().0,
    }
}

#[cfg(unix)]
fn foreground_is_command(master: &dyn MasterPty, shell_pid: u32) -> bool {
    // tcgetpgrp on the master fd. The shell's own pid is the foreground group
    // while it sits at a prompt; a command puts a different group in front.
    match master.process_group_leader() {
        Some(pgid) if pgid > 0 => u32::try_from(pgid).ok() != Some(shell_pid),
        _ => false,
    }
}

fn process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(unix)]
    {
        let Ok(pid) = i32::try_from(pid) else {
            return false;
        };
        let alive = unsafe { libc::kill(pid, 0) } == 0;
        alive || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
    #[cfg(windows)]
    {
        process_alive_windows(pid)
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = pid;
        false
    }
}

#[cfg(windows)]
fn process_alive_windows(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    const STILL_ACTIVE: u32 = 259;
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut code = 0u32;
        let ok = GetExitCodeProcess(handle, &mut code);
        CloseHandle(handle);
        ok != 0 && code == STILL_ACTIVE
    }
}

/// Git for Windows re-execs `bash --login -i` as `usr\bin\bash.exe --login -i`.
/// That nested bash is the prompt. A command is some other descendant, so a
/// child named bash.exe is followed instead of treated as a running command.
#[cfg(windows)]
fn has_running_command(shell_pid: u32, processes: &[(u32, u32, String)]) -> bool {
    let mut stack = vec![shell_pid];
    let mut seen = HashSet::from([shell_pid]);
    while let Some(pid) = stack.pop() {
        for (child, parent, name) in processes {
            if *parent != pid || !seen.insert(*child) {
                continue;
            }
            if is_console_host(name) {
                continue;
            }
            if is_shell_wrapper(name) {
                stack.push(*child);
                continue;
            }
            return true;
        }
    }
    false
}

#[cfg(windows)]
fn is_shell_wrapper(name: &str) -> bool {
    let file = name
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(name)
        .to_ascii_lowercase();
    matches!(file.as_str(), "bash.exe" | "sh.exe")
}

#[cfg(windows)]
fn walk_processes() -> Vec<(u32, u32, String)> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    let mut found = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap.is_null() || snap == INVALID_HANDLE_VALUE {
            return found;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = u32::try_from(std::mem::size_of::<PROCESSENTRY32W>()).unwrap_or(0);
        if Process32FirstW(snap, &mut entry) == 0 {
            CloseHandle(snap);
            return found;
        }
        loop {
            found.push((
                entry.th32ProcessID,
                entry.th32ParentProcessID,
                exe_name(&entry),
            ));
            if Process32NextW(snap, &mut entry) == 0 {
                break;
            }
        }
        CloseHandle(snap);
    }
    found
}

#[cfg(windows)]
fn exe_name(entry: &windows_sys::Win32::System::Diagnostics::ToolHelp::PROCESSENTRY32W) -> String {
    let end = entry
        .szExeFile
        .iter()
        .position(|unit| *unit == 0)
        .unwrap_or(entry.szExeFile.len());
    String::from_utf16_lossy(&entry.szExeFile[..end])
}

#[cfg(windows)]
fn is_console_host(name: &str) -> bool {
    let file = name.rsplit(['\\', '/']).next().unwrap_or(name);
    let lower = file.to_ascii_lowercase();
    matches!(lower.as_str(), "conhost.exe" | "openconsole.exe")
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use portable_pty::{native_pty_system, CommandBuilder, PtySize};

    const CURSOR_QUERY: &[u8] = b"\x1b[6n";
    const CURSOR_REPLY: &[u8] = b"\x1b[1;1R";

    use super::BusyProbe;

    struct Session {
        master: Box<dyn portable_pty::MasterPty + Send>,
        child: Box<dyn portable_pty::Child + Send + Sync>,
        writer: Arc<Mutex<Box<dyn Write + Send>>>,
        pid: u32,
    }

    impl Session {
        fn spawn(mut command: CommandBuilder) -> Self {
            let system = native_pty_system();
            let pair = system
                .openpty(PtySize {
                    rows: 24,
                    cols: 80,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .expect("pty");
            command.env("TERM", "xterm-256color");
            let child = pair.slave.spawn_command(command).expect("shell");
            drop(pair.slave);
            let pid = child.process_id().expect("pid");
            let reader = pair.master.try_clone_reader().expect("reader");
            let writer = Arc::new(Mutex::new(
                pair.master.take_writer().expect("writer") as Box<dyn Write + Send>
            ));
            let reply_writer = Arc::clone(&writer);
            std::thread::spawn(move || {
                let mut reader = reader;
                let mut buf = [0u8; 1024];
                let mut pending = Vec::new();
                let mut replied = false;
                while let Ok(n) = reader.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    if replied {
                        continue;
                    }
                    pending.extend_from_slice(&buf[..n]);
                    if pending
                        .windows(CURSOR_QUERY.len())
                        .any(|window| window == CURSOR_QUERY)
                    {
                        replied = true;
                        if let Ok(mut out) = reply_writer.lock() {
                            let _ = out.write_all(CURSOR_REPLY);
                            let _ = out.flush();
                        }
                    }
                }
            });
            Self {
                master: pair.master,
                child,
                writer,
                pid,
            }
        }

        fn is_busy(&self, agent_command: bool) -> bool {
            BusyProbe::capture().is_busy(&*self.master, self.pid, agent_command)
        }

        fn write(&self, bytes: &[u8]) {
            let mut writer = self.writer.lock().expect("writer");
            writer.write_all(bytes).expect("write");
            writer.flush().expect("flush");
        }
    }

    impl Drop for Session {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }

    fn wait_until(timeout: Duration, mut pred: impl FnMut() -> bool) -> bool {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if pred() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        pred()
    }

    fn interactive_shell() -> CommandBuilder {
        #[cfg(windows)]
        {
            let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
            let mut command = CommandBuilder::new(format!("{root}\\System32\\cmd.exe"));
            command.args(["/d", "/q"]);
            command
        }
        #[cfg(not(windows))]
        {
            let program = if std::path::Path::new("/bin/bash").exists() {
                "/bin/bash"
            } else {
                "/bin/sh"
            };
            let mut command = CommandBuilder::new(program);
            if program.ends_with("bash") {
                command.args(["--noprofile", "--norc", "-i"]);
            } else {
                command.arg("-i");
            }
            command
        }
    }

    fn one_shot() -> CommandBuilder {
        #[cfg(windows)]
        {
            let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
            let mut command = CommandBuilder::new(format!("{root}\\System32\\cmd.exe"));
            command.args(["/d", "/c", "ping -n 3 127.0.0.1"]);
            command
        }
        #[cfg(not(windows))]
        {
            let mut command = CommandBuilder::new("/bin/sh");
            command.args(["-c", "sleep 2"]);
            command
        }
    }

    fn foreground_bytes() -> &'static [u8] {
        if cfg!(windows) {
            b"ping -n 4 127.0.0.1\r\n"
        } else {
            b"sleep 3\n"
        }
    }

    #[cfg(windows)]
    fn children_of(pid: u32) -> Vec<String> {
        super::walk_processes()
            .into_iter()
            .filter(|(_, parent, _)| *parent == pid)
            .map(|(_, _, name)| name)
            .collect()
    }

    #[cfg(not(windows))]
    fn children_of(_pid: u32) -> Vec<String> {
        Vec::new()
    }

    #[cfg(windows)]
    #[test]
    fn a_nested_git_bash_prompt_is_not_a_running_command() {
        let idle = [
            (1, 0, "bash.exe".to_string()),
            (2, 1, "bash.exe".to_string()),
            (3, 2, "conhost.exe".to_string()),
        ];
        assert!(!super::has_running_command(1, &idle));
        let running = [
            (1, 0, "bash.exe".to_string()),
            (
                2,
                1,
                "C:\\Program Files\\Git\\usr\\bin\\bash.exe".to_string(),
            ),
            (4, 2, "ping.exe".to_string()),
        ];
        assert!(super::has_running_command(1, &running));
    }

    #[test]
    fn an_idle_shell_is_not_busy_and_a_command_is() {
        let session = Session::spawn(interactive_shell());
        let idle = wait_until(Duration::from_secs(3), || !session.is_busy(false));
        assert!(
            idle,
            "idle shell looked busy, children={:?}",
            children_of(session.pid)
        );
        // ConPTY asks for the cursor position before the shell reads input.
        std::thread::sleep(Duration::from_millis(400));
        assert!(
            !session.is_busy(false),
            "shell was busy before the command, children={:?}",
            children_of(session.pid)
        );
        session.write(foreground_bytes());
        let started = wait_until(Duration::from_secs(4), || session.is_busy(false));
        assert!(
            started,
            "running command looked idle, children={:?}",
            children_of(session.pid)
        );
        let finished = wait_until(Duration::from_secs(12), || !session.is_busy(false));
        assert!(
            finished,
            "command was still busy after it should have ended"
        );
    }

    #[test]
    fn a_one_shot_command_is_busy_until_its_process_exits() {
        let mut session = Session::spawn(one_shot());
        assert!(
            session.is_busy(true),
            "a Pi command tab counts while its process is alive"
        );
        #[cfg(unix)]
        assert!(
            !session.is_busy(false),
            "bash -c keeps the command in the shell's own process group"
        );
        let exited = wait_until(Duration::from_secs(8), || {
            session.child.try_wait().ok().flatten().is_some()
        });
        assert!(
            exited,
            "one-shot command did not exit, children={:?}",
            children_of(session.pid)
        );
        assert!(
            !session.is_busy(true),
            "the tab is idle once the one-shot process has exited"
        );
    }
}
