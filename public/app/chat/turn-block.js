// ABOUTME: Review card under a turn, and extension notices painted on the last turn.
// ABOUTME: It reads the transcript store and does not send commands except Review.

import { tn } from "../i18n/i18n.js";
import { el } from "../ui/dom.js";
import { appendAfterNewestRow } from "../ui/message-renderer.js";

/**
 * @typedef {import("./transcript-turns.js").Turn} Turn
 */

/**
 * The "Changed N files → Review" card under a rebuilt turn, or null when the turn wrote nothing.
 * @param {{ files?: { path: string, add: number, del: number }[], userEntryId?: string, key?: string }} turn
 * @param {(key: string, params?: Record<string, unknown>) => string} t
 */
function turnReviewCard(turn, t) {
  const changed = fileTotals(turn);
  if (changed.count === 0) return null;
  return el("div", { class: "turn-block-files" }, [
    el("button", {
      type: "button",
      class: "ui-button ui-button--secondary ui-button--sm turn-block-review",
      dataset: { reviewKey: reviewKey(turn) },
      text: reviewLabel(t, changed),
      onClick: (/** @type {Event} */ event) =>
        reviewHandler?.(
          /** @type {Turn} */ (
            /** @type {unknown} */ ({ ...turn, number: promptNumber(event.currentTarget) })
          ),
        ),
    }),
  ]);
}

/**
 * The N of "You · turn N" above this card. The chat counts `.message.user` with a CSS counter.
 * @param {EventTarget | null} card
 */
function promptNumber(card) {
  if (!(card instanceof Element)) return 0;
  const list = card.closest(".messages") || card.parentElement?.parentElement;
  if (!list) return 0;
  let count = 0;
  for (const prompt of list.querySelectorAll(".message.user")) {
    if (prompt.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING) count += 1;
  }
  return count;
}

/**
 * Append one Review card for this prompt. A second mount with the same entry replaces the first.
 * @param {HTMLElement | null | undefined} container
 * @param {{
 *   files?: { path: string, add: number, del: number }[],
 *   userEntryId?: string,
 *   key?: string,
 *   pendingKey?: string,
 *   fallbackEntryIds?: string[],
 * }} turn
 * @param {(key: string, params?: Record<string, unknown>) => string} t
 */
export function mountReviewCard(container, turn, t) {
  const card = turnReviewCard(turn, t);
  if (!(container instanceof HTMLElement) || !card) return null;
  for (const key of [reviewKey(turn), turn.pendingKey || ""]) {
    if (!key) continue;
    const existing = container.querySelector(`[data-review-key="${cssAttr(key)}"]`);
    existing?.closest(".turn-block-files")?.remove();
    cardPaths.delete(key);
  }
  cardPaths.set(
    reviewKey(turn),
    (turn.files || []).map((file) => file.path),
  );
  appendAfterNewestRow(container, card);
  return card;
}

/** Paths each card in the chat wrote, so Session can list files the project history cannot see. */
const cardPaths = new Map();

export function chatChangedPaths() {
  return [...new Set([...cardPaths.values()].flat())];
}

/** A rebuilt or switched chat mounts its cards again. */
export function forgetChangedPaths() {
  cardPaths.clear();
}

/**
 * @param {{ files?: { add: number, del: number }[] }} turn
 */
function fileTotals(turn) {
  const files = turn.files || [];
  return {
    count: files.length,
    add: files.reduce((sum, file) => sum + file.add, 0),
    del: files.reduce((sum, file) => sum + file.del, 0),
  };
}

/**
 * @param {(key: string, params?: Record<string, unknown>) => string} t
 * @param {{ count: number, add: number, del: number }} changed
 */
function reviewLabel(t, changed) {
  const value = tn("chat.turn.changed", changed.count, changed);
  if (value && !value.startsWith("chat.turn.changed")) return value;
  const key = changed.count === 1 ? "chat.turn.changed.one" : "chat.turn.changed.other";
  const fromCaller = t(key, changed);
  if (fromCaller && fromCaller !== key) return fromCaller;
  const noun = changed.count === 1 ? "file" : "files";
  return `Changed ${changed.count} ${noun} +${changed.add} −${changed.del} · Review`;
}

/**
 * @param {object} turn
 */
function reviewKey(turn) {
  const record = /** @type {{ userEntryId?: string, key?: string }} */ (turn);
  if (record.key) return record.key;
  return record.userEntryId ? `turn:${record.userEntryId}` : "";
}

/**
 * @param {string} value
 */
function cssAttr(value) {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(value)
    : value.replace(/"/g, "");
}

/** @type {((turn: Turn) => void) | null} */
let reviewHandler = null;

/** @param {(turn: Turn) => void} handler */
export function registerTurnReview(handler) {
  reviewHandler = handler;
}

const NOTICE_KINDS = new Set(["info", "warning", "error"]);

/**
 * @param {Element | null | undefined} root
 * @param {Record<string, unknown> | null | undefined} request
 */
export function paintExtensionNotice(root, request) {
  if (!root || !("append" in root)) return;
  const message = request?.message;
  const text = typeof message === "string" ? message : "";
  if (!text.trim()) return;
  const raw = request?.notifyType ?? request?.severity;
  const severity = typeof raw === "string" && NOTICE_KINDS.has(raw) ? raw : "info";
  const line = document.createElement("p");
  line.className = "turn-block-notice";
  line.dataset.severity = severity;
  line.textContent = text;
  const turns = "querySelectorAll" in root ? root.querySelectorAll(".turn-block") : [];
  const turn = turns.length ? turns[turns.length - 1] : null;
  if (turn && "append" in turn) turn.append(line);
  else root.append(line);
}
