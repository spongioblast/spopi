// ABOUTME: Composer placeholder for idle, a queued follow-up, and a one-shot steer.
// ABOUTME: The live-strip Steer button and Enter share the armed flag; status sets working.

import { t } from "../i18n/i18n.js";
import { composerChromeRefs } from "../shell/chrome/composer.js";

/** @type {HTMLTextAreaElement | HTMLInputElement | null} */
let input = null;
let armed = false;
let working = false;

/**
 * @param {HTMLTextAreaElement | HTMLInputElement | null | undefined} next
 */
export function setComposerInput(next) {
  input = next ?? null;
  applyPlaceholder();
}

/** The live composer field, when a chat has one. */
export function composerCommandInput() {
  return composerInput();
}

function composerInput() {
  if (input) return input;
  const found = composerChromeRefs().messageInput;
  if (found instanceof HTMLTextAreaElement || found instanceof HTMLInputElement) return found;
  return null;
}

function applyPlaceholder() {
  const field = composerInput();
  if (!field) return;
  const key = armed
    ? "chat.steerPlaceholder"
    : working
      ? "chat.queuePlaceholder"
      : "shell.typeAMessageOrUseToCallPlaceholder";
  field.dataset.i18nPh = key;
  field.placeholder = t(key);
}

export function armSteer() {
  armed = true;
  applyPlaceholder();
}

export function disarmSteer() {
  armed = false;
  applyPlaceholder();
}

/** @returns {boolean} */
export function steerArmed() {
  return armed;
}

/**
 * @param {boolean} next
 */
export function setComposerWorking(next) {
  working = Boolean(next);
  if (!working) armed = false;
  applyPlaceholder();
}
