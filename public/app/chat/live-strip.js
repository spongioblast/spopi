// ABOUTME: One 22px row above the composer while the agent runs: tool, elapsed, Steer, Stop.
// ABOUTME: The clock starts with the run and stops on settle, switch, or Pi exit.

import { formatElapsed, formatRetry, liveText } from "./live-clock.js";

/**
 * @typedef {{
 *   strip: HTMLElement,
 *   show: (label?: string) => void,
 *   hide: () => void,
 *   begin: (at?: number) => void,
 *   checking: () => void,
 *   retrying: (info?: Record<string, unknown> | null) => void,
 * }} LiveStrip
 */

/** @type {LiveStrip | null} */
let mounted = null;
/** @type {(() => void) | null} */
let stopMounted = null;

/** @returns {LiveStrip | null} */
export function mountedLiveStrip() {
  return mounted;
}

/**
 * @param {HTMLElement | null | undefined} inputArea
 * @param {{
 *   t?: (key: string, params?: Record<string, unknown>) => string,
 *   onSteer?: () => void,
 *   onStop?: () => void,
 *   now?: () => number,
 *   schedule?: (tick: () => void) => unknown,
 *   clear?: (id: unknown) => void,
 * }} [options]
 * @returns {LiveStrip | null}
 */
export function mountLiveStrip(
  inputArea,
  { t = (key) => key, onSteer, onStop, now = () => Date.now(), schedule, clear } = {},
) {
  if (!inputArea) return null;
  stopMounted?.();
  /** @type {(fn: () => void) => unknown} */
  const tick = typeof schedule === "function" ? schedule : (fn) => setInterval(fn, 1000);
  /** @type {(id: unknown) => void} */
  const cancel =
    typeof clear === "function"
      ? clear
      : (id) => {
          clearInterval(/** @type {ReturnType<typeof setInterval>} */ (id));
        };

  /** @type {HTMLElement | null} */
  let strip = inputArea.querySelector(".live-strip");
  if (!strip) {
    strip = document.createElement("div");
    strip.className = "live-strip";
    strip.hidden = true;
    inputArea.prepend(strip);
  }
  const text = document.createElement("span");
  text.className = "live-text";
  const elapsed = document.createElement("span");
  elapsed.className = "live-elapsed";
  const steer = document.createElement("button");
  steer.type = "button";
  steer.className = "ui-button ui-button--xs ui-button--ghost";
  steer.textContent = t("chat.steer") || "Steer";
  steer.addEventListener("click", () => onSteer?.());
  const stop = document.createElement("button");
  stop.type = "button";
  stop.className = "ui-button ui-button--xs ui-button--ghost";
  stop.textContent = t("chat.stop") || "Stop";
  stop.addEventListener("click", () => onStop?.());
  strip.replaceChildren(text, elapsed, steer, stop);

  /** @type {"off" | "run" | "checking" | "retry"} */
  let mode = "off";
  /** @type {number | null} */
  let startedAt = null;
  let activity = "";
  /** @type {{ attempt: number, maxAttempts: number, delayMs: number, until: number | null } | null} */
  let retry = null;
  /** @type {unknown} */
  let timer = null;

  function stopTimer() {
    if (timer == null) return;
    cancel(timer);
    timer = null;
  }

  function ensureTimer() {
    if (timer != null) return;
    timer = tick(paint);
  }

  function paint() {
    if (!strip) return;
    if (mode === "off") {
      strip.hidden = true;
      return;
    }
    strip.hidden = false;
    const checkingLabel = liveText(t, "chat.live.checking", "Checking…");
    if (mode === "checking") text.textContent = checkingLabel;
    else if (mode === "retry") text.textContent = formatRetry(retry, now(), t);
    else text.textContent = activity;
    const elapsedText = startedAt == null ? "" : formatElapsed(now() - startedAt, t);
    elapsed.textContent = elapsedText;
    elapsed.hidden = elapsedText === "";
  }

  /** @param {number | undefined} at */
  function arm(at) {
    const explicit = typeof at === "number" && Number.isFinite(at);
    if (mode === "off" || startedAt == null) startedAt = explicit ? at : now();
    ensureTimer();
  }

  /** @type {LiveStrip} */
  const api = {
    strip,
    show(label) {
      if (typeof label === "string") activity = label;
      arm(undefined);
      mode = "run";
      retry = null;
      paint();
    },
    hide() {
      mode = "off";
      startedAt = null;
      activity = "";
      retry = null;
      stopTimer();
      if (!strip) return;
      strip.hidden = true;
      text.textContent = "";
      elapsed.textContent = "";
    },
    begin(at) {
      arm(at);
      mode = "run";
      retry = null;
      paint();
    },
    checking() {
      arm(undefined);
      mode = "checking";
      paint();
    },
    retrying(info) {
      const attempt = Number(info?.attempt) || 1;
      const maxAttempts = Number(info?.maxAttempts) || attempt;
      const delayMs = Number(info?.delayMs);
      const wait = Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0;
      const same = mode === "retry" && retry && retry.attempt === attempt && retry.delayMs === wait;
      if (!same) {
        retry = {
          attempt,
          maxAttempts,
          delayMs: wait,
          until: wait > 0 ? now() + wait : null,
        };
      }
      arm(undefined);
      mode = "retry";
      paint();
    },
  };
  stopMounted = () => api.hide();
  mounted = api;
  return api;
}
