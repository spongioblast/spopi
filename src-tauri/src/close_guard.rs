// ABOUTME: Remembers unsaved files and busy terminals, and decides whether a window may close.
// ABOUTME: main.rs asks on close and quit; the page reports counts and confirms the close.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, State, WebviewWindow, Window};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

const CLOSE_EVENT: &str = "spopi-close-requested";
const ACK_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct CloseRisk {
    pub(crate) dirty_files: u32,
    pub(crate) busy_terminals: u32,
}

impl CloseRisk {
    fn is_clear(self) -> bool {
        self.dirty_files == 0 && self.busy_terminals == 0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CloseDecision {
    Allow,
    Prevent,
}

/// No stored risk, and a risk of zero, both let the window close.
pub(crate) fn decide_close(risk: Option<CloseRisk>) -> CloseDecision {
    match risk {
        Some(risk) if !risk.is_clear() => CloseDecision::Prevent,
        _ => CloseDecision::Allow,
    }
}

/// Native fallback copy. `action` is the question without the question mark.
pub(crate) fn close_prompt(dirty_files: u32, busy_terminals: u32, action: &str) -> String {
    let mut sentences = Vec::new();
    if dirty_files == 1 {
        sentences.push("Unsaved changes in 1 file.".to_string());
    } else if dirty_files > 1 {
        sentences.push(format!("Unsaved changes in {dirty_files} files."));
    }
    if busy_terminals == 1 {
        sentences.push("A command is still running in a terminal.".to_string());
    } else if busy_terminals > 1 {
        sentences.push(format!(
            "{busy_terminals} commands are still running in terminals."
        ));
    }
    sentences.push(format!("{action}?"));
    sentences.join(" ")
}

#[derive(Clone, Serialize)]
struct CloseRequestEvent {
    generation: u64,
}

struct PendingClose {
    generation: u64,
    acked: bool,
}

#[derive(Default)]
struct CloseGuard {
    risks: HashMap<String, CloseRisk>,
    pending: HashMap<String, PendingClose>,
    next_generation: u64,
    /// Logout, Ctrl-C, and a quit the user already confirmed must not show a dialog.
    allow_exit: bool,
    quit_prompt_open: bool,
}

impl CloseGuard {
    fn begin(&mut self, label: &str) -> u64 {
        self.next_generation = self.next_generation.saturating_add(1);
        let generation = self.next_generation;
        self.pending.insert(
            label.to_string(),
            PendingClose {
                generation,
                acked: false,
            },
        );
        generation
    }

    fn is_unacked(&self, label: &str, generation: u64) -> bool {
        self.pending
            .get(label)
            .is_some_and(|pending| pending.generation == generation && !pending.acked)
    }

    fn risky(&self) -> Vec<(String, CloseRisk)> {
        self.risks
            .iter()
            .filter(|(_, risk)| !risk.is_clear())
            .map(|(label, risk)| (label.clone(), *risk))
            .collect()
    }
}

pub(crate) struct CloseGuardState(Mutex<CloseGuard>);

impl CloseGuardState {
    pub(crate) fn new() -> Self {
        Self(Mutex::new(CloseGuard::default()))
    }
}

fn lock(state: &CloseGuardState) -> std::sync::MutexGuard<'_, CloseGuard> {
    state.0.lock().unwrap_or_else(|err| err.into_inner())
}

fn guard_of<R: Runtime>(manager: &impl Manager<R>) -> Option<tauri::State<'_, CloseGuardState>> {
    manager.try_state::<CloseGuardState>()
}

/// The page is alive and is showing its own dialog. The 2s native fallback stands down.
#[tauri::command]
pub(crate) fn ack_close_request(window: WebviewWindow, state: State<'_, CloseGuardState>) {
    let mut guard = lock(&state);
    if let Some(pending) = guard.pending.get_mut(window.label()) {
        pending.acked = true;
    }
}

/// The user cancelled, or a save left files dirty. The window stays open.
#[tauri::command]
pub(crate) fn cancel_close_request(window: WebviewWindow, state: State<'_, CloseGuardState>) {
    let mut guard = lock(&state);
    guard.pending.remove(window.label());
}

/// Save or discard finished. `destroy` skips `CloseRequested`, so this does not ask again.
#[tauri::command]
pub(crate) fn close_window_confirmed(
    window: WebviewWindow,
    state: State<'_, CloseGuardState>,
) -> Result<(), String> {
    {
        let mut guard = lock(&state);
        let label = window.label().to_string();
        guard.pending.remove(&label);
        guard.risks.remove(&label);
    }
    window.destroy().map_err(|error| error.to_string())
}

/// Latest counts for this window. `busy_terminals` counts commands running in
/// terminals. An idle shell prompt is not a risk.
#[tauri::command]
pub(crate) fn set_close_risk(
    window: WebviewWindow,
    state: State<'_, CloseGuardState>,
    dirty_files: u32,
    busy_terminals: u32,
) {
    let mut guard = lock(&state);
    guard.risks.insert(
        window.label().to_string(),
        CloseRisk {
            dirty_files,
            busy_terminals,
        },
    );
}

/// After this window has settled, other windows may still be dirty.
/// One native question covers them. Restart cannot be cancelled once it starts.
#[tauri::command]
pub(crate) async fn confirm_other_windows_close(
    window: WebviewWindow,
    state: State<'_, CloseGuardState>,
) -> Result<bool, String> {
    let label = window.label().to_string();
    let (files, terminals) = {
        let guard = lock(&state);
        let mut files = 0u32;
        let mut terminals = 0u32;
        for (other, risk) in &guard.risks {
            if other == &label {
                continue;
            }
            files = files.saturating_add(risk.dirty_files);
            terminals = terminals.saturating_add(risk.busy_terminals);
        }
        (files, terminals)
    };
    if files == 0 && terminals == 0 {
        return Ok(true);
    }
    let app = window.app_handle().clone();
    let message = close_prompt(files, terminals, "Restart anyway");
    Ok(ask(app, message, "Restart", "Cancel").await)
}

pub(crate) fn on_close_requested<R: Runtime>(window: &Window<R>, api: &tauri::CloseRequestApi) {
    let Some(state) = guard_of(window) else {
        return;
    };
    let label = window.label().to_string();
    let generation = {
        let mut guard = lock(&state);
        if decide_close(guard.risks.get(&label).copied()) == CloseDecision::Allow {
            return;
        }
        api.prevent_close();
        guard.begin(&label)
    };
    arm_close_request(window.app_handle().clone(), label, generation);
}

pub(crate) fn forget_window<R: Runtime>(window: &Window<R>) {
    let Some(state) = guard_of(window) else {
        return;
    };
    let mut guard = lock(&state);
    let label = window.label();
    guard.risks.remove(label);
    guard.pending.remove(label);
}

/// Quit asks once. A restart cannot be stopped here (`prevent_exit` ignores that code).
/// Unix signals set `allow_exit` before `exit`, so logout is not held by a dialog.
pub(crate) fn on_exit_requested<R: Runtime>(
    app: &AppHandle<R>,
    api: &tauri::ExitRequestApi,
    code: Option<i32>,
) {
    if code == Some(tauri::RESTART_EXIT_CODE) {
        return;
    }
    let Some(state) = guard_of(app) else {
        return;
    };
    let alive = {
        let guard = lock(&state);
        if guard.allow_exit {
            return;
        }
        guard
            .risky()
            .into_iter()
            .filter(|(label, _)| app.get_webview_window(label).is_some())
            .collect::<Vec<_>>()
    };
    // The last window is already gone. Do not trap a process that has nothing to show.
    if alive.is_empty() {
        return;
    }
    {
        let guard = lock(&state);
        if !guard.pending.is_empty() || guard.quit_prompt_open {
            api.prevent_exit();
            return;
        }
    }
    api.prevent_exit();
    if alive.len() == 1 {
        let label = alive[0].0.clone();
        if app.get_webview_window(&label).is_some() {
            let generation = lock(&state).begin(&label);
            arm_close_request(app.clone(), label, generation);
            return;
        }
    }
    let files = alive
        .iter()
        .fold(0u32, |sum, (_, risk)| sum.saturating_add(risk.dirty_files));
    let terminals = alive.iter().fold(0u32, |sum, (_, risk)| {
        sum.saturating_add(risk.busy_terminals)
    });
    lock(&state).quit_prompt_open = true;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let message = close_prompt(files, terminals, "Quit anyway");
        let confirmed = ask(app.clone(), message, "Quit", "Cancel").await;
        if let Some(state) = guard_of(&app) {
            let mut guard = lock(&state);
            guard.quit_prompt_open = false;
            if confirmed {
                guard.allow_exit = true;
            }
        }
        if confirmed {
            app.exit(0);
        }
    });
}

/// Ctrl-C, SIGTERM, and SIGHUP. The dialog must not block a logout.
#[cfg(unix)]
pub(crate) fn allow_forced_exit<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = guard_of(app) else {
        return;
    };
    lock(&state).allow_exit = true;
}

fn arm_close_request<R: Runtime>(app: AppHandle<R>, label: String, generation: u64) {
    let _ = app.emit_to(
        label.as_str(),
        CLOSE_EVENT,
        CloseRequestEvent { generation },
    );
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(ACK_TIMEOUT).await;
        let Some(state) = guard_of(&app) else {
            return;
        };
        let risk = {
            let guard = lock(&state);
            if !guard.is_unacked(&label, generation) {
                return;
            }
            guard.risks.get(&label).copied().unwrap_or_default()
        };
        let message = close_prompt(risk.dirty_files, risk.busy_terminals, "Close anyway");
        let confirmed = ask(app.clone(), message, "Close", "Cancel").await;
        let Some(window) = app.get_webview_window(&label) else {
            return;
        };
        let still_unacked = {
            let guard = lock(&state);
            guard.is_unacked(&label, generation)
        };
        if !still_unacked {
            return;
        }
        if !confirmed {
            lock(&state).pending.remove(&label);
            return;
        }
        {
            let mut guard = lock(&state);
            guard.pending.remove(&label);
            guard.risks.remove(&label);
        }
        let _ = window.destroy();
    });
}

async fn ask<R: Runtime>(app: AppHandle<R>, message: String, ok: &str, cancel: &str) -> bool {
    let ok = ok.to_string();
    let cancel = cancel.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .message(message)
            .title("SPOPI")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(ok, cancel))
            .blocking_show()
    })
    .await
    .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::{close_prompt, decide_close, CloseDecision, CloseGuard, CloseRisk};

    #[test]
    fn zero_risk_allows_close() {
        assert_eq!(decide_close(None), CloseDecision::Allow);
        assert_eq!(
            decide_close(Some(CloseRisk::default())),
            CloseDecision::Allow
        );
    }

    #[test]
    fn any_risk_prevents_close() {
        assert_eq!(
            decide_close(Some(CloseRisk {
                dirty_files: 1,
                busy_terminals: 0,
            })),
            CloseDecision::Prevent
        );
        assert_eq!(
            decide_close(Some(CloseRisk {
                dirty_files: 0,
                busy_terminals: 2,
            })),
            CloseDecision::Prevent
        );
    }

    #[test]
    fn native_prompt_names_the_unsaved_files() {
        assert_eq!(
            close_prompt(3, 0, "Close anyway"),
            "Unsaved changes in 3 files. Close anyway?"
        );
        assert_eq!(
            close_prompt(0, 1, "Quit anyway"),
            "A command is still running in a terminal. Quit anyway?"
        );
    }

    #[test]
    fn an_ack_cancels_the_native_fallback_for_that_request() {
        let mut guard = CloseGuard::default();
        let first = guard.begin("native-workspace-a");
        assert!(guard.is_unacked("native-workspace-a", first));
        guard.pending.get_mut("native-workspace-a").unwrap().acked = true;
        assert!(!guard.is_unacked("native-workspace-a", first));
        let second = guard.begin("native-workspace-a");
        assert!(!guard.is_unacked("native-workspace-a", first));
        assert!(guard.is_unacked("native-workspace-a", second));
    }
}
