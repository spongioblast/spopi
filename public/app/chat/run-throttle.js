// ABOUTME: Limits a snapshot refresh to one call per 10s while a run is working.
// ABOUTME: A call already in flight is not overlapped, and settle runs one last call.

const DEFAULT_INTERVAL_MS = 10_000;

/**
 * @param {{
 *   intervalMs?: number,
 *   now?: () => number,
 *   schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>,
 *   cancel?: (id: ReturnType<typeof setTimeout>) => void,
 * }} [options]
 */
export function createRunThrottle({
  intervalMs = DEFAULT_INTERVAL_MS,
  now = () => Date.now(),
  schedule = (fn, ms) => setTimeout(fn, ms),
  cancel = (id) => clearTimeout(id),
} = {}) {
  let working = false;
  let inFlight = false;
  let pending = false;
  /** -1 until the first call in this working period. 0 is a real timestamp under fake timers. */
  let lastAt = -1;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  /** @type {(() => unknown) | null} */
  let job = null;

  function clearTimer() {
    if (timer == null) return;
    cancel(timer);
    timer = null;
  }

  function arm() {
    if (!pending || inFlight || !job) return;
    const wait = working && lastAt >= 0 ? intervalMs - (now() - lastAt) : 0;
    if (wait > 0) {
      if (timer == null) {
        timer = schedule(() => {
          timer = null;
          arm();
        }, wait);
      }
      return;
    }
    start();
  }

  function finished() {
    inFlight = false;
    if (pending) arm();
  }

  function start() {
    if (!job) return;
    const fn = job;
    pending = false;
    inFlight = true;
    lastAt = now();
    clearTimer();
    let result;
    try {
      result = fn();
    } catch (error) {
      finished();
      throw error;
    }
    Promise.resolve(result).then(finished, finished);
  }

  return {
    /** A run started. The first request in it is not delayed by the previous run. */
    noteWorking() {
      if (working) return;
      working = true;
      lastAt = -1;
      clearTimer();
      if (pending) arm();
    },
    /**
     * Ask for a refresh. While working, at most once per interval, and never
     * while the previous call is still in flight. A skipped ask is remembered
     * once and runs the latest function.
     * @param {() => unknown} fn
     */
    request(fn) {
      job = fn;
      pending = true;
      arm();
    },
    /**
     * The run finished. One more call, even inside the interval, after any
     * call that is already in flight.
     * @param {() => unknown} fn
     */
    settle(fn) {
      working = false;
      clearTimer();
      job = fn;
      pending = true;
      if (!inFlight) start();
    },
  };
}
