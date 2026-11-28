// ABOUTME: Retry on the last assistant reply, shown only while the session is idle.
// ABOUTME: The button forks from the last user message. Pi has no regenerate command.

import { createIcon } from "../ui/icons.js";
import { textFromMessageContent } from "../ui/message-format.js";
import { retryMessage } from "./message-actions.js";

/**
 * @typedef {{ role?: string, entryId?: string, entry_id?: string, content?: unknown }} RetryMessage
 * @typedef {{ entryId: string | null, text: string, userIndex: number }} RetrySource
 */

/**
 * @param {unknown} state
 */
export function sessionIdle(state) {
  const status =
    state && typeof state === "object"
      ? /** @type {{ status?: { running?: boolean, phase?: string } }} */ (state).status
      : undefined;
  if (!status) return true;
  if (status.running) return false;
  return status.phase !== "working" && status.phase !== "retrying" && status.phase !== "waiting";
}

/**
 * @param {unknown} messages
 * @returns {RetrySource | null}
 */
export function retrySource(messages) {
  if (!Array.isArray(messages)) return null;
  let assistant = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = /** @type {RetryMessage} */ (messages[i]);
    if (message?.role !== "assistant") continue;
    if (!textFromMessageContent(/** @type {string | undefined} */ (message.content)).trim())
      continue;
    assistant = i;
    break;
  }
  if (assistant < 0) return null;
  for (let i = assistant - 1; i >= 0; i--) {
    const message = /** @type {RetryMessage} */ (messages[i]);
    if (message?.role !== "user") continue;
    const entry = message.entryId || message.entry_id || null;
    let userIndex = 0;
    for (let j = 0; j < i; j++) {
      if (/** @type {RetryMessage} */ (messages[j])?.role === "user") userIndex += 1;
    }
    return {
      entryId: typeof entry === "string" && entry ? entry : null,
      text: textFromMessageContent(/** @type {string | undefined} */ (message.content)),
      userIndex,
    };
  }
  return null;
}

/**
 * @param {RetrySource} source
 * @param {Element | null} messageEl
 * @param {(key: string) => string} t
 */
function createRetryButton(source, messageEl, t) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "message-action message-retry-btn";
  const label = t("chat.retryReply");
  button.title = label;
  button.setAttribute("aria-label", label);
  const icon = createIcon("refresh", { size: 12 });
  if (icon) button.append(icon);
  button.append(document.createTextNode(label));
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    button.disabled = true;
    retryMessage({ entryId: source.entryId, text: source.text, messageEl });
  });
  return button;
}

/**
 * @param {{
 *   messagesElement: HTMLElement | null | undefined,
 *   subscribe: (fn: (state: unknown) => void) => () => void,
 *   getState: () => unknown,
 *   t?: (key: string) => string,
 * }} deps
 */
export function mountRetryReply({ messagesElement, subscribe, getState, t = (key) => key }) {
  if (!messagesElement) return { destroy() {}, paint() {} };
  const root = messagesElement;
  let queued = false;

  function paint() {
    const state = getState();
    const messages =
      state && typeof state === "object"
        ? /** @type {{ transcript?: { messages?: unknown } }} */ (state).transcript?.messages
        : undefined;
    const idle = sessionIdle(state);
    const source = idle ? retrySource(messages) : null;
    root.querySelectorAll(".message-retry-btn").forEach((node) => {
      node.remove();
    });
    if (!source) return;
    const assistants = root.querySelectorAll(".message.assistant");
    const last = assistants[assistants.length - 1];
    if (!(last instanceof HTMLElement)) return;
    const footer = last.querySelector(".message-footer");
    if (!(footer instanceof HTMLElement)) return;
    const users = root.querySelectorAll(".message.user");
    const userEl = users[source.userIndex] ?? users[users.length - 1] ?? null;
    footer.prepend(createRetryButton(source, userEl, t));
  }

  function schedule() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      paint();
    });
  }

  const unsubscribe = subscribe(() => schedule());
  schedule();
  return {
    destroy() {
      unsubscribe();
    },
    paint,
  };
}
