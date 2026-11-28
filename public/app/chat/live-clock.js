// ABOUTME: Elapsed time, the verify-gate "Checking…" state, and the retry countdown.
// ABOUTME: Pure. The live strip paints the result; Pi's get_state has no run start.

/** Matches `STATUS_KEY` in extensions/spopi-verify/verify-gate.ts. */
export const VERIFY_STATUS_KEY = "spopi-verify";

const VERIFY_FINISHED = new Set([
  "check: passed",
  "check: failed",
  "check: could not run",
  "check: failed outside this change",
]);

/**
 * @param {(key: string, params?: Record<string, unknown>) => string} t
 * @param {string} key
 * @param {string} fallback
 * @param {Record<string, unknown>} [params]
 */
export function liveText(t, key, fallback, params) {
  const value = typeof t === "function" ? t(key, params) : "";
  if (!value || value === key) return fallback;
  return value;
}

/**
 * The verify gate sets `check: <command>` while the check runs, then a finished status.
 * @param {unknown} text
 */
export function verifyRunning(text) {
  if (typeof text !== "string") return false;
  const value = text.trim();
  if (!value.startsWith("check:")) return false;
  if (VERIFY_FINISHED.has(value)) return false;
  if (value.startsWith("check: failed, repair")) return false;
  return true;
}

/**
 * @param {unknown} ms
 * @param {(key: string, params?: Record<string, unknown>) => string} [t]
 */
export function formatElapsed(ms, t = (key) => key) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes === 0) {
    return liveText(t, "chat.live.elapsedSeconds", `${seconds}s`, { seconds });
  }
  const padded = String(seconds).padStart(2, "0");
  return liveText(t, "chat.live.elapsedMinutes", `${minutes}m ${padded}s`, {
    minutes,
    seconds: padded,
  });
}

/**
 * @param {{ attempt?: unknown, maxAttempts?: unknown, until?: unknown } | null | undefined} retry
 * @param {number} now
 * @param {(key: string, params?: Record<string, unknown>) => string} [t]
 */
export function formatRetry(retry, now, t = (key) => key) {
  const attempt = Number(retry?.attempt) || 1;
  const max = Number(retry?.maxAttempts) || attempt;
  const until = retry?.until;
  if (until != null && Number.isFinite(Number(until))) {
    const seconds = Math.max(0, Math.ceil((Number(until) - now) / 1000));
    return liveText(t, "chat.live.retryIn", `Retrying (${attempt}/${max}) in ${seconds}s`, {
      attempt,
      max,
      seconds,
    });
  }
  return liveText(t, "chat.live.retrying", `Retrying (${attempt}/${max})`, { attempt, max });
}

/**
 * @param {unknown} value
 * @param {number} now
 * @returns {number | null}
 */
function asMs(value, now) {
  const ts = Number(value);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  const ms = ts < 1e12 ? ts * 1000 : ts;
  if (ms > now + 60_000) return null;
  return ms;
}

/**
 * Pi's get_state reports isStreaming and nothing about when the run began.
 * The last user message timestamp is that start. Null means the caller should
 * count from the moment of the switch.
 * @param {{
 *   state?: {
 *     lifecycle?: unknown,
 *     pi?: { isStreaming?: boolean } | null,
 *     messages?: unknown,
 *   },
 * } | null | undefined} snapshot
 * @param {number} [now]
 * @returns {{ running: boolean, startedAt: number | null }}
 */
export function runClockFromSnapshot(snapshot, now = Date.now()) {
  const state = snapshot?.state;
  const running = state?.pi?.isStreaming === true || state?.lifecycle === "working";
  if (!running) return { running: false, startedAt: null };
  const messages = Array.isArray(state?.messages) ? state.messages : [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!message || typeof message !== "object") continue;
    if (/** @type {{ role?: unknown }} */ (message).role !== "user") continue;
    return {
      running: true,
      startedAt: asMs(/** @type {{ timestamp?: unknown }} */ (message).timestamp, now),
    };
  }
  return { running: true, startedAt: null };
}
