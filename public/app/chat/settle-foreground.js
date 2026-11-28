// ABOUTME: What happens once the foreground run settles: status, panels, review card, errors.
// ABOUTME: The review card gets Pi's user entry id from the shadow history once it is written.

import { extractRuntimeEventError } from "../session/assistant-error.js";
import { mountReviewCard } from "./turn-block.js";
import {
  addMissingTurnPaths,
  earlierUserEntryIds,
  mergeTurnFiles,
  rememberTurnProjectRoot,
  turnProjectRoot,
} from "./turn-files.js";
import { noteRunWorking } from "./turn-meta.js";

/** pi-workspace-history writes turn-snapshots.json on its own agent_settled, which can land after ours. */
export const SETTLE_HISTORY_LAG_MS = 750;

/**
 * @typedef {{ path: string, add: number, del: number }} TurnFile
 */

/**
 * @param {{
 *   setStatus: (kind: string) => void,
 *   contextUsage: { setWorking: (on: boolean) => void },
 *   getSidebar: () => { setStreaming?: (sessionId: string | undefined, streaming: boolean) => void } | null,
 *   getTarget: () => { workspaceId?: string, sessionId?: string },
 *   getTurns: () => { files?: TurnFile[] }[],
 *   finishLiveTurn: (options: { markDone: boolean }) => void,
 *   gitPanel: { panel?: { notGitRepo?: boolean, refresh: () => unknown } | null } | null | undefined,
 *   files: { hooks: { onSettled: () => void } },
 *   modelConfigRefresh: { onSettled: () => void },
 *   control: { shadowHistoryFiles: (workspaceId: string, sessionId?: string, scope?: string) => Promise<unknown> },
 *   messageRenderer: { renderError: (message: string) => void },
 *   messagesElement: HTMLElement | null,
 *   t: (key: string, params?: Record<string, unknown>) => string,
 *   reviewTurnSettled?: () => void,
 *   disarmSteer?: () => void,
 *   getProjectRoot?: () => Promise<string>,
 * }} deps
 */
export function createForegroundSettle(deps) {
  const { messagesElement, t } = deps;
  let promptTurnStart = 0;
  /** Key of the card this run mounted, so a later host answer replaces it. */
  let mountedKey = "";
  let settleGeneration = 0;
  /** @type {string | null} */
  let lastShownProviderError = null;

  function userEntryIds() {
    const nodes = messagesElement?.querySelectorAll(".message.user[data-entry-id]");
    if (!nodes) return [];
    return [...nodes].map((node) =>
      node instanceof HTMLElement ? node.dataset.entryId || "" : "",
    );
  }

  function promptUserEntryId() {
    const ids = userEntryIds();
    return ids.length > 0 ? ids[ids.length - 1] : "";
  }

  /** @param {unknown} frame */
  function turnIdOf(frame) {
    const id = /** @type {{ turn?: { userEntryId?: string } }} */ (frame)?.turn?.userEntryId;
    return typeof id === "string" ? id : "";
  }

  /** @param {unknown} frame */
  function hostPaths(frame) {
    const files = /** @type {{ files?: { path?: string }[] }} */ (frame)?.files;
    if (!Array.isArray(files)) return [];
    return files.map((file) => (typeof file?.path === "string" ? file.path : "")).filter(Boolean);
  }

  async function projectRoot() {
    try {
      const root = (await deps.getProjectRoot?.()) || turnProjectRoot();
      if (root) rememberTurnProjectRoot(root);
      return root || "";
    } catch {
      return turnProjectRoot();
    }
  }

  /**
   * @param {TurnFile[]} files
   * @param {string} userEntryId
   * @param {string[]} fallbackEntryIds
   */
  function placeTurnCard(files, userEntryId, fallbackEntryIds) {
    if (files.length === 0) return;
    const pending = `turn:pending-${promptTurnStart}`;
    const key = userEntryId ? `turn:${userEntryId}` : pending;
    const pendingKey = mountedKey && mountedKey !== key ? mountedKey : pending;
    mountReviewCard(messagesElement, { files, userEntryId, key, pendingKey, fallbackEntryIds }, t);
    mountedKey = key;
  }

  function mountTurnReviewCard() {
    const files = mergeTurnFiles(deps.getTurns().slice(promptTurnStart), turnProjectRoot());
    const known = promptUserEntryId();
    placeTurnCard(files, known, earlierUserEntryIds(userEntryIds(), known));
  }

  /**
   * @param {number} generation
   * @param {string} sessionId
   */
  async function catchUpSettledTurn(generation, sessionId) {
    const still = () =>
      generation === settleGeneration && (deps.getTarget().sessionId || "") === sessionId;
    await new Promise((resolve) => setTimeout(resolve, SETTLE_HISTORY_LAG_MS));
    if (!still()) return;
    /** @type {unknown} */
    let frame = null;
    try {
      const target = deps.getTarget();
      frame = await deps.control.shadowHistoryFiles(
        target.workspaceId || "",
        target.sessionId || "",
        "turn",
      );
    } catch {
      frame = null;
    }
    if (!still()) return;
    const root = await projectRoot();
    if (!still()) return;
    const id = turnIdOf(frame);
    const known = id || promptUserEntryId();
    const files = addMissingTurnPaths(
      mergeTurnFiles(deps.getTurns().slice(promptTurnStart), root),
      hostPaths(frame),
      root,
    );
    placeTurnCard(files, known, earlierUserEntryIds(userEntryIds(), known));
    deps.reviewTurnSettled?.();
  }

  /** @param {unknown} [event] */
  function showProviderErrorIfNeeded(event) {
    const error = extractRuntimeEventError(
      /** @type {Parameters<typeof extractRuntimeEventError>[0]} */ (event),
      { fallback: t("messages.providerError") },
    );
    if (!error || error === lastShownProviderError) return;
    lastShownProviderError = error;
    deps.messageRenderer.renderError(error);
  }

  /** @param {unknown} [event] */
  function settle(event) {
    deps.disarmSteer?.();
    deps.setStatus("connected");
    deps.contextUsage.setWorking(false);
    deps.getSidebar()?.setStreaming?.(deps.getTarget().sessionId, false);
    deps.finishLiveTurn({ markDone: true });
    // The Changes dock follows git status; refresh it once per settled turn.
    const gitPanel = deps.gitPanel?.panel;
    if (gitPanel && !gitPanel.notGitRepo) void gitPanel.refresh();
    deps.files.hooks.onSettled();
    noteRunWorking(false);
    mountTurnReviewCard();
    showProviderErrorIfNeeded(event);
    deps.modelConfigRefresh.onSettled();
    deps.reviewTurnSettled?.();
    const generation = ++settleGeneration;
    void catchUpSettledTurn(generation, deps.getTarget().sessionId || "");
  }

  return {
    settle,
    showProviderErrorIfNeeded,
    /** @param {string | null} value */
    setLastShownProviderError: (value) => {
      lastShownProviderError = value;
    },
    markTurnStart: () => {
      promptTurnStart = deps.getTurns().length;
      mountedKey = "";
    },
  };
}
