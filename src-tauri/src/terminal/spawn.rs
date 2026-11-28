// ABOUTME: Spawns a PTY for a shell profile and tears the process tree down.
// ABOUTME: The manager owns the registry record; this module owns the OS process.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde_json::json;

use crate::platform::window_owner::OwnerId;
use crate::terminal::manager::{default_preferred_shell, LiveTerminal, TerminalManager};
use crate::terminal::output::{TerminalLimits, TerminalOutputStore};
use crate::terminal::profiles::{
    fallback_windows_shell_after_spawn_failure, pty_working_dir, resolve_macos_default,
    resolve_windows_profile, windows_shell_env, ProfileError, ResolvedShell, ShellProfileId,
};
use crate::terminal::registry::{CloseLease, TerminalKey};

pub(in crate::terminal) const INITIAL_COLS: u16 = 80;
pub(in crate::terminal) const INITIAL_ROWS: u16 = 24;
const READ_BUF_BYTES: usize = 8 * 1024;
/// ConPTY's startup cursor-position request, and the top-left answer.
const CURSOR_QUERY: &[u8] = b"\x1b[6n";
const CURSOR_AT_TOP_LEFT: &[u8] = b"\x1b[1;1R";

pub(in crate::terminal) struct Spawned {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    reader: Box<dyn Read + Send>,
    #[cfg(windows)]
    job: Option<super::manager::windows_job::JobHandle>,
}

impl TerminalManager {
    pub(in crate::terminal) fn resolve_shell(
        &self,
        profile_id: &str,
    ) -> Result<ResolvedShell, String> {
        let id = ShellProfileId::from_id_str(profile_id)
            .ok_or_else(|| format!("unknown shell profile: {profile_id}"))?;
        let resolved = if cfg!(target_os = "windows") {
            resolve_windows_profile(id, self.inner.probe.as_ref())
        } else {
            resolve_macos_default(&default_preferred_shell(), self.inner.probe.as_ref())
        };
        resolved.map_err(|ProfileError::ProfileUnavailable { guidance, .. }| guidance)
    }

    pub(in crate::terminal) fn spawn_pty_for_profile(
        &self,
        profile_id: &str,
        shell: &ResolvedShell,
        workspace_root: &Path,
    ) -> Result<Spawned, String> {
        match self.spawn_pty(shell, workspace_root) {
            Ok(spawned) => Ok(spawned),
            Err(reason) => {
                let Some(fallback) = fallback_windows_shell_after_spawn_failure(
                    profile_id,
                    shell,
                    self.inner.probe.as_ref(),
                ) else {
                    return Err(reason);
                };
                self.spawn_pty(&fallback, workspace_root)
                    .map_err(|_| reason)
            }
        }
    }

    pub(in crate::terminal) fn spawn_pty(
        &self,
        shell: &ResolvedShell,
        workspace_root: &Path,
    ) -> Result<Spawned, String> {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: INITIAL_ROWS,
                cols: INITIAL_COLS,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("pty open failed: {e}"))?;
        let mut cmd = CommandBuilder::new(&shell.program);
        for arg in &shell.args {
            cmd.arg(arg);
        }
        cmd.cwd(pty_working_dir(workspace_root));
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        for (key, value) in windows_shell_env(&shell.program) {
            cmd.env(key, value);
        }
        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("pty spawn failed: {e}"))?;
        // ConPTY on Windows needs the slave handle closed after spawn so the
        // child attaches to a real console. Harmless on Unix.
        drop(pair.slave);
        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("pty reader clone failed: {e}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("pty writer clone failed: {e}"))?;
        #[cfg(windows)]
        let job = super::manager::windows_job::create_and_assign(child.process_id().unwrap_or(0));
        Ok(Spawned {
            master: pair.master,
            writer,
            child,
            reader,
            #[cfg(windows)]
            job,
        })
    }

    /// Store the live PTY handle (master/writer/child) and start a reader
    /// thread that owns the reader half.
    pub(in crate::terminal) fn attach_spawned(
        &self,
        owner: OwnerId,
        workspace_root: PathBuf,
        terminal_id: String,
        generation: u64,
        profile_id: String,
        spawned: Spawned,
    ) {
        let Spawned {
            master,
            writer,
            child,
            reader,
            #[cfg(windows)]
            job,
        } = spawned;
        super::recover_lock(&self.inner.live).insert(
            terminal_id.clone(),
            LiveTerminal {
                owner: owner.clone(),
                workspace_root: workspace_root.clone(),
                generation,
                profile_id,
                master,
                writer,
                child: Some(child),
                startup_checked: false,
                #[cfg(windows)]
                job,
            },
        );
        super::recover_lock(&self.inner.outputs)
            .entry(terminal_id.clone())
            .or_insert_with(|| TerminalOutputStore::new(TerminalLimits::default()));
        #[cfg(windows)]
        {
            let manager = self.clone();
            let owner = owner.clone();
            let workspace_root = workspace_root.clone();
            let terminal_id = terminal_id.clone();
            std::thread::spawn(move || {
                watch_exit(manager, owner, workspace_root, terminal_id, generation);
            });
        }
        let manager = self.clone();
        std::thread::spawn(move || {
            run_reader(
                manager,
                owner,
                workspace_root,
                terminal_id,
                generation,
                reader,
            );
        });
        self.note_terminal_activity();
    }

    /// Drop a spawned PTY without registry bookkeeping. Used when commit_running
    /// fails after a successful spawn.
    pub(in crate::terminal) fn detach_spawned(&self, spawned: Spawned) {
        #[cfg(windows)]
        let job = spawned.job;
        #[cfg(not(windows))]
        let job: Option<isize> = None;
        kill_process_tree(&*spawned.master, spawned.child, job);
    }

    /// Remove only the generation being replaced, and reset its output store
    /// while both maps are locked in their global lock order.
    pub(in crate::terminal) fn replace_generation(&self, terminal_id: &str, generation: u64) {
        let removed = {
            let mut live = super::recover_lock(&self.inner.live);
            let mut outputs = super::recover_lock(&self.inner.outputs);
            let matches_generation = live
                .get(terminal_id)
                .is_some_and(|terminal| terminal.generation == generation);
            if matches_generation {
                outputs.insert(
                    terminal_id.to_string(),
                    TerminalOutputStore::new(TerminalLimits::default()),
                );
                live.remove(terminal_id)
            } else {
                None
            }
        };
        if let Some(terminal) = removed {
            kill_live_terminal(terminal);
        }
    }

    pub(in crate::terminal) fn terminate_and_finish(&self, key: &TerminalKey, lease: &CloseLease) {
        let removed = {
            let mut live = super::recover_lock(&self.inner.live);
            let mut outputs = super::recover_lock(&self.inner.outputs);
            let matches_generation = live
                .get(&lease.terminal_id)
                .is_some_and(|terminal| terminal.generation == lease.generation);
            if matches_generation {
                outputs.remove(&lease.terminal_id);
                live.remove(&lease.terminal_id)
            } else {
                None
            }
        };
        if let Some(terminal) = removed {
            kill_live_terminal(terminal);
        }
        self.forget_agent_run(&lease.terminal_id);
        let _ = self
            .inner
            .registry
            .finish_close(key, &lease.terminal_id, lease.generation);
    }

    /// Answer ConPTY's startup cursor query once, and drop it from `chunk`.
    /// The shell does not start until this reply arrives. The window's first
    /// paint is a replay, which does not answer, so the host must.
    fn answer_startup_cursor_query(&self, terminal_id: &str, generation: u64, chunk: &mut Vec<u8>) {
        let mut live = super::recover_lock(&self.inner.live);
        let Some(terminal) = live
            .get_mut(terminal_id)
            .filter(|terminal| terminal.generation == generation)
        else {
            return;
        };
        if !take_startup_cursor_query(&mut terminal.startup_checked, chunk) {
            return;
        }
        let _ = terminal.writer.write_all(CURSOR_AT_TOP_LEFT);
        let _ = terminal.writer.flush();
    }
}

fn run_reader(
    manager: TerminalManager,
    owner: OwnerId,
    workspace_root: PathBuf,
    terminal_id: String,
    generation: u64,
    mut reader: Box<dyn Read + Send>,
) {
    let mut buf = [0u8; READ_BUF_BYTES];
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                let mut chunk = buf[..n].to_vec();
                // Answer before the bytes are journaled. The window replays this
                // first chunk and does not answer a query it replays, so ConPTY
                // would wait forever and the shell would never print a prompt.
                manager.answer_startup_cursor_query(&terminal_id, generation, &mut chunk);
                if chunk.is_empty() {
                    continue;
                }
                let Some(sequence) =
                    manager.append_output_if_current(&terminal_id, generation, &chunk)
                else {
                    continue;
                };
                manager.record_agent_output(&terminal_id, generation, &chunk);
                manager.emit_output(&owner, &terminal_id, generation, sequence, &chunk);
            }
            Err(_) => break,
        }
    }

    // Take the child out of the live map without holding the lock while
    // waiting on it: close/restart must be able to acquire the same lock to
    // kill the process tree. The child is owned exclusively by this reader.
    let child = super::recover_lock(&manager.inner.live)
        .get_mut(&terminal_id)
        .and_then(|lt| {
            if lt.generation != generation {
                return None;
            }
            lt.child.take()
        });
    let exit_code = child.and_then(|mut c| c.wait().ok().map(|status| exit_code_of(&status)));
    // The child has exited; release the live handle only when it still belongs
    // to this reader generation. A replacement generation remains untouched.
    {
        let mut live = super::recover_lock(&manager.inner.live);
        if live
            .get(&terminal_id)
            .is_some_and(|terminal| terminal.generation == generation)
        {
            live.remove(&terminal_id);
        }
    }
    report_exit(
        &manager,
        owner,
        workspace_root,
        terminal_id,
        generation,
        exit_code,
    );
}

fn exit_code_of(status: &portable_pty::ExitStatus) -> i32 {
    i32::try_from(status.exit_code()).unwrap_or(-1)
}

/// ConPTY keeps the output pipe open after the shell exits, so the reader never
/// sees EOF on its own. Dropping the live handle closes the pseudoconsole,
/// which ends the reader; the exit is reported here with the real status.
#[cfg(windows)]
fn watch_exit(
    manager: TerminalManager,
    owner: OwnerId,
    workspace_root: PathBuf,
    terminal_id: String,
    generation: u64,
) {
    loop {
        std::thread::sleep(std::time::Duration::from_millis(250));
        let (exited, code) = {
            let mut live = super::recover_lock(&manager.inner.live);
            let Some(terminal) = live
                .get_mut(&terminal_id)
                .filter(|terminal| terminal.generation == generation)
            else {
                return;
            };
            let Some(child) = terminal.child.as_mut() else {
                return;
            };
            match child.try_wait() {
                Ok(Some(status)) => (live.remove(&terminal_id), exit_code_of(&status)),
                Ok(None) => continue,
                Err(_) => return,
            }
        };
        drop(exited);
        report_exit(
            &manager,
            owner,
            workspace_root,
            terminal_id,
            generation,
            Some(code),
        );
        return;
    }
}

/// Only the still-running generation publishes an exit, once.
fn report_exit(
    manager: &TerminalManager,
    owner: OwnerId,
    workspace_root: PathBuf,
    terminal_id: String,
    generation: u64,
    exit_code: Option<i32>,
) {
    let key = TerminalKey {
        owner: owner.clone(),
        workspace_root: workspace_root.clone(),
    };
    // A restart or explicit close may have replaced/removed this generation
    // while the reader was waiting. Only the still-owned running generation may
    // publish an exit event; stale exits must never remove the replacement tab.
    manager.end_agent_run(&terminal_id, generation);
    if manager
        .inner
        .registry
        .mark_exited(&key, &terminal_id, generation, exit_code)
        .is_err()
    {
        return;
    }
    manager.emit(
        &owner,
        json!({
            "type": "terminal_event",
            "payload": {
                "type": "terminal_exited",
                "terminalId": terminal_id,
                "generation": generation,
                "exitCode": exit_code,
            }
        }),
    );
    manager.note_terminal_activity();
}

#[cfg(unix)]
fn kill_process_tree(
    master: &dyn MasterPty,
    mut child: Box<dyn portable_pty::Child + Send + Sync>,
    _job: Option<isize>,
) {
    // The PTY slave runs the shell in its own process group/session, so killing
    // the group terminates descendants (e.g. a spawned dev server) too.
    if let Some(pgid) = master.process_group_leader() {
        unsafe {
            libc::killpg(pgid, libc::SIGKILL);
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(windows)]
fn kill_process_tree(
    _master: &dyn MasterPty,
    mut child: Box<dyn portable_pty::Child + Send + Sync>,
    job: Option<super::manager::windows_job::JobHandle>,
) {
    // Terminate the Job Object first so descendants (dev servers, watchers)
    // die with the shell, then fall back to killing the direct child.
    if let Some(handle) = job {
        super::manager::windows_job::terminate(handle);
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(not(any(unix, windows)))]
fn kill_process_tree(
    _master: &dyn MasterPty,
    mut child: Box<dyn portable_pty::Child + Send + Sync>,
    _job: Option<isize>,
) {
    let _ = child.kill();
    let _ = child.wait();
}

/// True when the PTY's first chunk holds ConPTY's startup cursor query; that
/// copy is removed so xterm cannot reply a second time. Only the first chunk
/// counts (`checked` is set by it), and only on Windows: any later query, and
/// every query elsewhere, stays for xterm to answer with the real position.
fn take_startup_cursor_query(checked: &mut bool, chunk: &mut Vec<u8>) -> bool {
    if *checked || chunk.is_empty() {
        return false;
    }
    *checked = true;
    if !cfg!(windows)
        || !chunk
            .windows(CURSOR_QUERY.len())
            .any(|window| window == CURSOR_QUERY)
    {
        return false;
    }
    let mut kept = Vec::with_capacity(chunk.len());
    let mut index = 0;
    while index < chunk.len() {
        if index + CURSOR_QUERY.len() <= chunk.len()
            && &chunk[index..index + CURSOR_QUERY.len()] == CURSOR_QUERY
        {
            index += CURSOR_QUERY.len();
            continue;
        }
        kept.push(chunk[index]);
        index += 1;
    }
    *chunk = kept;
    true
}

/// Terminate a live terminal's process tree, using the platform's Job Object
/// (Windows) or process-group (Unix) mechanism. Consumes the handle.
pub(in crate::terminal) fn kill_live_terminal(lt: LiveTerminal) {
    #[cfg(windows)]
    let job = lt.job;
    #[cfg(not(windows))]
    let job: Option<isize> = None;
    if let Some(child) = lt.child {
        kill_process_tree(&*lt.master, child, job);
    }
}

#[cfg(test)]
mod tests {
    use super::take_startup_cursor_query;

    #[cfg(windows)]
    #[test]
    fn the_startup_cursor_query_is_removed_once() {
        let mut checked = false;
        let mut chunk = b"\x1b[?9001h\x1b[6n\x1b[?25h".to_vec();
        assert!(take_startup_cursor_query(&mut checked, &mut chunk));
        assert_eq!(chunk, b"\x1b[?9001h\x1b[?25h");

        let mut later = b"ready\x1b[6n".to_vec();
        assert!(!take_startup_cursor_query(&mut checked, &mut later));
        assert_eq!(later, b"ready\x1b[6n");
    }

    #[cfg(not(windows))]
    #[test]
    fn outside_windows_the_query_is_left_for_xterm() {
        let mut checked = false;
        let mut chunk = b"\x1b[6n".to_vec();
        assert!(!take_startup_cursor_query(&mut checked, &mut chunk));
        assert_eq!(chunk, b"\x1b[6n");
    }

    #[test]
    fn only_the_first_chunk_can_hold_the_startup_query() {
        let mut checked = false;
        let mut chunk = b"prompt".to_vec();
        assert!(!take_startup_cursor_query(&mut checked, &mut chunk));
        assert!(checked);
        assert_eq!(chunk, b"prompt");

        let mut later = b"\x1b[6n".to_vec();
        assert!(!take_startup_cursor_query(&mut checked, &mut later));
        assert_eq!(later, b"\x1b[6n");
    }
}
