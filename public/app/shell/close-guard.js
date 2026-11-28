// ABOUTME: Asks before a window closes with unsaved files or a running command.
// ABOUTME: The host stores the counts; this page saves, discards, closes, or cancels.

import { showDirtyDialog, showStopCommandDialog } from "../editor/file-preview-dialogs.js";
import { t } from "../i18n/i18n.js";

const CLOSE_EVENT = "spopi-close-requested";

/**
 * @typedef {import("../editor/file-preview-panel.js").FilePreviewPanel} FilePreviewPanel
 * @typedef {import("../dock/terminal-panel.js").TerminalPanel} TerminalPanel
 * @typedef {{ dirtyFiles: number, busyTerminals: number }} CloseRiskCounts
 * @typedef {{
 *   __TAURI__?: {
 *     core?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> },
 *     event?: {
 *       listen?: (
 *         name: string,
 *         handler: (event: { payload?: unknown }) => void,
 *       ) => Promise<() => void>,
 *     },
 *   },
 * }} TauriGlobal
 */

/**
 * @typedef {{
 *   destroy: () => void,
 *   confirmLeave: (options?: { pageOnly?: boolean }) => Promise<boolean>,
 * }} CloseGuard
 */

/** @type {CloseGuard | null} */
let active = null;
/** @type {Promise<boolean> | null} */
let leaveInFlight = null;

/**
 * @param {object} deps
 * @param {FilePreviewPanel | null | undefined} [deps.filePanel]
 * @param {TerminalPanel | null | undefined} [deps.terminalPanel]
 * @returns {CloseGuard}
 */
export function mountCloseGuard({ filePanel = null, terminalPanel = null } = {}) {
  active?.destroy();
  active = startCloseGuard(filePanel ?? null, terminalPanel ?? null);
  return active;
}

/**
 * Save or discard in this window, then ask once if other windows are still dirty.
 * Returns false when the user cancels. A page with no guard returns true immediately,
 * so a restart is not held on an extra promise.
 * @returns {boolean | Promise<boolean>}
 */
export function confirmBeforeRestart() {
  return confirmLeaveShared(false);
}

/**
 * Ask in this window before a navigation that reloads the page.
 * Other windows stay as they are. Agreeing lets `beforeunload` through.
 * A page with no guard returns true immediately.
 * @returns {boolean | Promise<boolean>}
 */
export function confirmPageLeave() {
  return confirmLeaveShared(true);
}

/**
 * @param {boolean} pageOnly
 * @returns {boolean | Promise<boolean>}
 */
function confirmLeaveShared(pageOnly) {
  if (!active) return true;
  if (leaveInFlight) return leaveInFlight;
  const pending = active.confirmLeave({ pageOnly }).finally(() => {
    if (leaveInFlight === pending) leaveInFlight = null;
  });
  leaveInFlight = pending;
  return pending;
}

/**
 * @param {FilePreviewPanel | null} filePanel
 * @param {TerminalPanel | null} terminalPanel
 * @returns {CloseGuard}
 */
function startCloseGuard(filePanel, terminalPanel) {
  /** @type {(() => void)[]} */
  const stops = [];
  let bypassUnload = false;
  let requestId = 0;
  let syncing = false;
  let sentKey = "";
  /** @type {CloseRiskCounts | null} */
  let pendingRisk = null;
  /** @type {Promise<void>} */
  let synced = Promise.resolve();
  /** @type {(() => void) | null} */
  let unlisten = null;

  function tauriInvoke() {
    const tauri = /** @type {TauriGlobal} */ (globalThis).__TAURI__;
    return tauri?.core?.invoke ?? null;
  }

  /** @returns {import("../editor/file-tab-state.js").FileTab[]} */
  function dirtyTabs() {
    if (!filePanel) return [];
    return filePanel.state.getTabs().filter((tab) => tab.dirty);
  }

  /** @returns {CloseRiskCounts} */
  function collect() {
    const dirtyFiles = filePanel ? filePanel.getCloseRisk().dirtyFiles.length : 0;
    const busyTerminals = terminalPanel ? terminalPanel.getCloseRisk().terminalTabs.length : 0;
    return { dirtyFiles, busyTerminals };
  }

  function publish() {
    pendingRisk = collect();
    if (syncing) return;
    syncing = true;
    synced = drain();
  }

  async function drain() {
    try {
      while (pendingRisk) {
        const risk = pendingRisk;
        pendingRisk = null;
        const key = `${risk.dirtyFiles}:${risk.busyTerminals}`;
        if (key === sentKey) continue;
        const invoke = tauriInvoke();
        if (!invoke) {
          sentKey = key;
          continue;
        }
        try {
          await invoke("set_close_risk", {
            dirtyFiles: risk.dirtyFiles,
            busyTerminals: risk.busyTerminals,
          });
          sentKey = key;
        } catch {
          // The page still asks locally. The next change tries the host again.
        }
      }
    } finally {
      syncing = false;
      if (pendingRisk) publish();
    }
  }

  /**
   * @param {CloseRiskCounts} risk
   * @returns {string}
   */
  function dialogMessage(risk) {
    const files =
      risk.dirtyFiles === 1
        ? t("files.unsaved.description")
        : t("files.unsaved.descriptionMultiple", { count: risk.dirtyFiles });
    if (risk.busyTerminals === 0) return files;
    const also =
      risk.busyTerminals === 1
        ? t("shell.closeTerminalAlso")
        : t("shell.closeTerminalsAlso", { count: risk.busyTerminals });
    return `${files} ${also}`;
  }

  /**
   * @param {CloseRiskCounts} risk
   * @param {"close" | "leave"} reason
   * @returns {string}
   */
  function stopMessage(risk, reason) {
    const leave = reason === "leave";
    if (risk.busyTerminals === 1) {
      return t(leave ? "shell.closeBusyTerminalLeave" : "shell.closeBusyTerminal");
    }
    return t(leave ? "shell.closeBusyTerminalsLeave" : "shell.closeBusyTerminals", {
      count: risk.busyTerminals,
    });
  }

  /**
   * @param {CloseRiskCounts} risk
   * @param {"close" | "leave"} reason
   */
  function ask(risk, reason) {
    const host = filePanel ?? { activeDialogCancel: null };
    if (risk.dirtyFiles === 0) {
      const one = risk.busyTerminals === 1;
      return showStopCommandDialog(host, {
        title: t(one ? "shell.stopCommandTitle" : "shell.stopCommandsTitle"),
        message: stopMessage(risk, reason),
      });
    }
    return showDirtyDialog(host, dirtyTabs(), { message: dialogMessage(risk) });
  }

  /** @param {string} decision */
  function accepted(decision) {
    return decision === "save" || decision === "discard" || decision === "close";
  }

  /** @param {string} decision */
  async function settle(decision) {
    if (decision === "save" || decision === "discard") {
      await filePanel?.settleCloseRisk(decision);
    }
    if (decision === "save") {
      await terminalPanel?.settleCloseRisk("save");
    }
    if (decision === "discard" || decision === "close") {
      await terminalPanel?.settleCloseRisk("discard");
    }
  }

  async function refreshRisk() {
    await terminalPanel?.refreshCloseRisk?.();
  }

  /** @param {string} command */
  async function tellHost(command) {
    const invoke = tauriInvoke();
    if (!invoke) return false;
    try {
      await invoke(command);
      return true;
    } catch {
      // A missing command leaves the window open. The host's timer is the fallback.
      return false;
    }
  }

  async function onCloseRequested() {
    const id = ++requestId;
    await tellHost("ack_close_request");
    await refreshRisk();
    if (id !== requestId) return;
    const risk = collect();
    if (risk.dirtyFiles === 0 && risk.busyTerminals === 0) {
      bypassUnload = true;
      publish();
      await synced;
      const closed = await tellHost("close_window_confirmed");
      if (!closed) bypassUnload = false;
      return;
    }
    const decision = await ask(risk, "close");
    if (id !== requestId) return;
    if (!accepted(decision)) {
      await tellHost("cancel_close_request");
      return;
    }
    await settle(decision);
    if (id !== requestId) return;
    if (decision === "save" && collect().dirtyFiles > 0) {
      await tellHost("cancel_close_request");
      return;
    }
    bypassUnload = true;
    publish();
    await synced;
    const closed = await tellHost("close_window_confirmed");
    if (!closed) bypassUnload = false;
  }

  /** @param {BeforeUnloadEvent} event */
  function onBeforeUnload(event) {
    if (bypassUnload) return;
    const risk = collect();
    if (risk.dirtyFiles === 0 && risk.busyTerminals === 0) return;
    event.preventDefault();
    event.returnValue = "";
  }

  /** @type {CloseGuard} */
  const guard = {
    destroy() {
      if (active === guard) active = null;
      unlisten?.();
      unlisten = null;
      window.removeEventListener("beforeunload", onBeforeUnload);
      for (const stop of stops) stop();
      stops.length = 0;
    },
    /**
     * @param {{ pageOnly?: boolean }} [options]
     */
    async confirmLeave({ pageOnly = false } = {}) {
      await refreshRisk();
      const risk = collect();
      if (risk.dirtyFiles > 0 || risk.busyTerminals > 0) {
        const decision = await ask(risk, pageOnly ? "leave" : "close");
        if (!accepted(decision)) return false;
        await settle(decision);
        if (decision === "save" && collect().dirtyFiles > 0) return false;
      }
      publish();
      await synced;
      if (!pageOnly) {
        const invoke = tauriInvoke();
        if (invoke) {
          try {
            const ok = await invoke("confirm_other_windows_close");
            if (ok !== true) return false;
          } catch {
            return false;
          }
        }
      }
      bypassUnload = true;
      return true;
    },
  };

  if (filePanel) stops.push(filePanel.state.subscribe(() => publish()));
  if (terminalPanel) stops.push(terminalPanel.subscribeCloseRisk(() => publish()));
  window.addEventListener("beforeunload", onBeforeUnload);
  const listen = /** @type {TauriGlobal} */ (globalThis).__TAURI__?.event?.listen;
  if (listen) {
    listen(CLOSE_EVENT, () => {
      void onCloseRequested();
    })
      .then((stop) => {
        unlisten = stop;
      })
      .catch(() => {});
  }
  publish();
  return guard;
}
