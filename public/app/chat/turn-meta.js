// ABOUTME: Restore/Fork on user turns and Tier 0 timing chips on assistant turns.
// ABOUTME: Some turns hide that row when there is nothing to show.

import { t as translate } from "../i18n/i18n.js";
import { forkMessage } from "./message-actions.js";

// Restore is a workspace-history command. Fork is Pi's own `fork` (a new
// session), raised as the same message.fork action the bubble's branch icon uses.
// `/undo` always rolls back the newest turn, so the button lives only under the
// newest user message and stays disabled until that run has settled.
/** @type {HTMLElement | null} */
let restoreRoot = null;
/** @type {((command: string) => void) | null} */
let restoreAction = null;
let restoreDisabled = false;

/** @param {HTMLElement | null} root */
export function setRestoreMessages(root) {
  restoreRoot = root instanceof HTMLElement ? root : null;
}

/** @param {((command: string) => void) | null} action */
export function registerRestoreAction(action) {
  restoreAction = action;
}

/** @param {boolean} working */
export function noteRunWorking(working) {
  restoreDisabled = working === true;
  applyRestoreDisabled(restoreRoot);
}

/**
 * @param {ParentNode | null | undefined} root
 */
function applyRestoreDisabled(root) {
  if (!root || !("querySelectorAll" in root)) return;
  const users = [...root.querySelectorAll(".message.user")];
  const newest = users.at(-1) || null;
  for (const button of root.querySelectorAll(".turn-action-restore")) {
    if (!(button instanceof HTMLButtonElement)) continue;
    if (!newest?.contains(button)) {
      removeRestoreButton(button);
      continue;
    }
    button.disabled = restoreDisabled;
  }
}

/** @param {Element} button */
function removeRestoreButton(button) {
  const row = button.parentElement;
  button.remove();
  if (row?.classList.contains("turn-meta") && row.childElementCount === 0) row.remove();
}

/**
 * @param {(key: string, params?: Record<string, unknown>) => string} t
 * @param {(command?: string) => void} [onAction]
 */
function createRestoreButton(t, onAction) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "turn-action-restore";
  const label = t("chat.turnAction.restore");
  button.textContent = label;
  button.title = label;
  button.disabled = restoreDisabled;
  button.addEventListener("click", () => {
    if (button.disabled) return;
    const send = onAction || restoreAction;
    send?.("/undo");
  });
  return button;
}

export function userTurnActions() {
  return [
    { id: "restore", command: "/undo" },
    { id: "fork", type: "message.fork" },
  ];
}

/**
 * @param {{
 *   ttftMs?: number,
 *   cacheHit?: boolean,
 *   outputTokens?: number,
 *   tokensPerSec?: number,
 *   model?: string,
 * }} [snapshot]
 */
export function assistantTurnMeta({ ttftMs, cacheHit, outputTokens, tokensPerSec, model } = {}) {
  const ttft = typeof ttftMs === "number" && Number.isFinite(ttftMs) ? ttftMs : null;
  const out =
    typeof outputTokens === "number" && Number.isFinite(outputTokens) ? outputTokens : null;
  const tps =
    typeof tokensPerSec === "number" && Number.isFinite(tokensPerSec) && tokensPerSec > 0
      ? tokensPerSec
      : null;
  return {
    ttft: ttft !== null ? `${Math.round(ttft)} ms` : "—",
    cache: cacheHit === true ? "cache hit" : cacheHit === false ? "cache miss" : "cache: —",
    out: out !== null ? `${out} out` : "— out",
    tps: tps !== null ? `${tps.toFixed(1)} t/s` : "— t/s",
    model: model || "—",
  };
}

/** @param {number} chatWidth */
export function shouldHideTurnMeta(chatWidth) {
  return Number(chatWidth) > 0 && Number(chatWidth) < 380;
}

/**
 * @param {HTMLElement | null | undefined} messageEl
 * @param {{
 *   ttftMs?: number,
 *   cacheHit?: boolean,
 *   outputTokens?: number,
 *   tokensPerSec?: number,
 *   model?: string,
 * } | null | undefined} snapshot
 */
export function appendAssistantTurnMeta(messageEl, snapshot) {
  if (!messageEl) return null;
  const meta = assistantTurnMeta(snapshot ?? {});
  const row = document.createElement("div");
  row.className = "turn-meta";
  const dot = document.createElement("span");
  dot.className = "cache-dot";
  row.append(
    dot,
    document.createTextNode(
      ` ${meta.ttft} · ${meta.cache} · ${meta.out} · ${meta.tps} · ${meta.model}`,
    ),
  );
  messageEl.appendChild(row);
  return row;
}

/**
 * @param {HTMLElement | null | undefined} messageEl
 * @param {(command?: string) => void} [onAction]
 * @param {(key: string, params?: Record<string, unknown>) => string} [t]
 */
export function appendUserTurnActions(messageEl, onAction, t = translate) {
  if (!messageEl) return null;
  const row = document.createElement("div");
  row.className = "turn-meta";
  row.appendChild(createRestoreButton(t, onAction));
  for (const action of userTurnActions()) {
    if (action.id === "restore") continue;
    const button = document.createElement("button");
    button.type = "button";
    const label = t(`chat.turnAction.${action.id}`);
    button.textContent = label;
    button.title = label;
    button.addEventListener("click", () => {
      if (action.type === "message.fork") {
        forkMessage({
          entryId: messageEl.dataset?.entryId || null,
          text: messageEl.querySelector(".message-content")?.textContent ?? "",
          messageEl,
        });
        return;
      }
      onAction?.(action.command);
    });
    row.appendChild(button);
  }
  messageEl.appendChild(row);
  const root = messageEl.parentElement;
  if (root) {
    for (const button of root.querySelectorAll(".turn-action-restore")) {
      if (!messageEl.contains(button)) removeRestoreButton(button);
    }
  }
  return row;
}

/**
 * After a full transcript render, Undo sits on the newest user message only.
 * @param {ParentNode | null | undefined} root
 * @param {(key: string, params?: Record<string, unknown>) => string} [t]
 */
export function ensureNewestRestore(root, t = translate) {
  if (!root || !("querySelectorAll" in root)) return;
  const users = [...root.querySelectorAll(".message.user")];
  const newest = users.at(-1) || null;
  for (const button of [...root.querySelectorAll(".turn-action-restore")]) {
    if (!newest?.contains(button)) removeRestoreButton(button);
  }
  if (!newest) return;
  const existing = newest.querySelector(".turn-action-restore");
  if (existing instanceof HTMLButtonElement) {
    existing.disabled = restoreDisabled;
    return;
  }
  let row = newest.querySelector(":scope > .turn-meta");
  if (!(row instanceof HTMLElement)) {
    row = document.createElement("div");
    row.className = "turn-meta";
    newest.appendChild(row);
  }
  row.prepend(createRestoreButton(t));
}
