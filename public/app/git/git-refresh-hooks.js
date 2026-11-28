// ABOUTME: Refreshes the git panel after a terminal command finishes.
// ABOUTME: It listens for terminal input that may have changed the worktree.

import { onTerminalInput } from "../terminal/terminal-input-action.js";

/**
 * @param {unknown} dataBase64
 * @param {unknown} data
 * @returns {boolean}
 */
function endsWithNewline(dataBase64, data) {
  if (typeof data === "string" && (data.endsWith("\n") || data.endsWith("\r"))) return true;
  if (!dataBase64) return false;
  try {
    const bytes = atob(/** @type {string} */ (dataBase64));
    const last = bytes.charCodeAt(bytes.length - 1);
    return last === 10 || last === 13;
  } catch {
    return false;
  }
}

/**
 * @typedef {{
 *   type?: string,
 *   toolName?: string,
 *   tool_name?: string,
 * }} GitRefreshFrame
 */

/**
 * @typedef {{
 *   refresh?: (() => void) | null,
 *   refreshHeader?: (() => void) | null,
 *   isVisible?: (() => boolean) | null,
 *   subscribe?: ((listener: (frame: GitRefreshFrame) => void) => (() => void) | void | undefined) | null,
 *   bashDelayMs?: number,
 *   shellDelayMs?: number,
 *   pollMs?: number,
 * }} GitRefreshHooksOptions
 */

const WORKTREE_TOOLS = new Set(["bash", "edit", "write"]);

/**
 * @param {GitRefreshHooksOptions} [options]
 * @returns {{
 *   onFrame: (frame: GitRefreshFrame) => void,
 *   setGitVisible: (visible: boolean) => void,
 *   destroy: () => void,
 * }}
 */
export function createGitRefreshHooks({
  refresh,
  refreshHeader,
  isVisible,
  subscribe,
  bashDelayMs = 500,
  shellDelayMs = 2000,
  pollMs = 15000,
} = {}) {
  /** @type {ReturnType<typeof setTimeout> | 0} */
  let bashTimer = 0;
  /** @type {ReturnType<typeof setTimeout> | 0} */
  let shellTimer = 0;
  /** @type {ReturnType<typeof setTimeout> | 0} */
  let pollTimer = 0;

  const run = () => {
    refresh?.();
    refreshHeader?.();
  };

  /** @param {GitRefreshFrame} frame */
  const onFrame = (frame) => {
    if (frame?.type === "agent_settled") {
      clearTimeout(bashTimer);
      bashTimer = 0;
      run();
      return;
    }
    if (frame?.type !== "tool_execution_end") return;
    const name = frame.toolName || frame.tool_name;
    if (!WORKTREE_TOOLS.has(name || "")) return;
    clearTimeout(bashTimer);
    bashTimer = setTimeout(run, bashDelayMs);
  };

  const onFocus = () => {
    if (isVisible?.()) run();
  };
  const onVisibility = () => {
    if (document.visibilityState === "visible") onFocus();
  };
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisibility);

  /** @param {{ dataBase64?: string, data?: string, terminalId?: string }} detail */
  const handleTerminalInput = (detail) => {
    if (!endsWithNewline(detail?.dataBase64, detail?.data)) return;
    clearTimeout(shellTimer);
    shellTimer = setTimeout(run, shellDelayMs);
  };

  const unbindInput = onTerminalInput(handleTerminalInput);
  const unsubscribe = subscribe?.(onFrame);

  const stopPoll = () => {
    clearInterval(pollTimer);
    pollTimer = 0;
  };
  const startPoll = () => {
    stopPoll();
    pollTimer = setInterval(() => {
      if (isVisible?.() && document.visibilityState === "visible") run();
    }, pollMs);
  };

  return {
    onFrame,
    /** @param {boolean} visible */
    setGitVisible(visible) {
      if (visible) startPoll();
      else stopPoll();
    },
    destroy() {
      unsubscribe?.();
      unbindInput();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      clearTimeout(bashTimer);
      clearTimeout(shellTimer);
      stopPoll();
    },
  };
}
