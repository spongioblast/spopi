// ABOUTME: In-memory ui.* preference cache with write-through to the host preference DB.
// ABOUTME: Hydration retries until the host list succeeds and will not clobber a newer local write.

import { t } from "../i18n/i18n.js";
import { createNotificationCenter } from "../notifications/notification-center.js";

/** @type {Map<string, string>} */
const memory = new Map();
/** @type {Map<string, number>} */
const writeCounts = new Map();
/** @type {Set<string>} */
const failedWrites = new Set();
/** @type {Set<(key: string, value: unknown) => void>} */
const listeners = new Set();

const RETRY_DELAYS_MS = [1000, 2000, 5000];

/**
 * @typedef {{
 *   set?: (key: string, value: unknown) => Promise<unknown> | void,
 *   remove?: (key: string) => Promise<unknown> | void,
 *   list?: (prefix: string) => Promise<Record<string, unknown>>,
 * }} UiPreferenceGateway
 */

/** @type {UiPreferenceGateway | null} */
let preferences = null;
let generation = 0;
let hydrated = false;
let hydrationStarted = false;
let saveNoticeShown = false;
/** @type {Promise<void> | null} */
let inFlight = null;
/** @type {(value?: void) => void} */
let resolveReady = () => {};

/** Resolves after the first successful `ui.` list. Tests reset it with `resetUiStore`. */
export let uiStoreReady = createReady();

function createReady() {
  return new Promise((resolve) => {
    resolveReady = resolve;
  });
}

/** @returns {boolean} True after a preference list has filled the cache. */
export function isUiStoreHydrated() {
  return hydrated;
}

/** @returns {boolean} True while the first list is still retrying. */
export function isUiStoreHydrating() {
  return hydrationStarted && !hydrated;
}

/** Attach the preference gateway. Later setItem calls persist through it.
 * @param {UiPreferenceGateway | null | undefined} next
 */
export function createUiStoreBinding(next) {
  preferences = next || null;
}

/**
 * @param {string} key
 */
function noteWrite(key) {
  writeCounts.set(key, (writeCounts.get(key) ?? 0) + 1);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function encodePreference(value) {
  if (typeof value === "string") return value;
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  return JSON.stringify(value);
}

/**
 * @param {string} text
 * @returns {unknown}
 */
function parsePreferenceText(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * @param {string} key
 * @param {unknown} value
 */
function notify(key, value) {
  for (const listener of [...listeners]) {
    try {
      listener(key, value);
    } catch (error) {
      console.warn("[spopi] preference listener failed", error);
    }
  }
}

function showSaveNoticeOnce() {
  if (saveNoticeShown) return;
  saveNoticeShown = true;
  if (typeof document === "undefined") return;
  createNotificationCenter().notify({
    type: "warning",
    message: t("notifications.saveDeferred"),
    duration: 0,
  });
}

/**
 * A newer write for the same key supersedes this result, so a late failure
 * cannot put the key back into the replay set.
 * @param {string} key
 * @param {number} token
 * @param {Promise<unknown> | void | undefined} result
 */
function trackWrite(key, token, result) {
  if (!result || typeof result.then !== "function") return;
  result.then(
    () => {
      if ((writeCounts.get(key) ?? 0) === token) failedWrites.delete(key);
    },
    (error) => {
      if ((writeCounts.get(key) ?? 0) !== token) return;
      failedWrites.add(key);
      console.warn("[spopi] preference write failed", key, error);
      showSaveNoticeOnce();
    },
  );
}

/**
 * @param {Record<string, unknown>} entries
 * @param {Map<string, number>} snapshot
 * @param {Set<string>} [skip]
 */
function storeEntries(entries, snapshot, skip) {
  for (const [key, value] of Object.entries(entries)) {
    if (skip?.has(key)) continue;
    if ((writeCounts.get(key) ?? 0) !== (snapshot.get(key) ?? 0)) continue;
    if (value == null) {
      memory.delete(key);
      continue;
    }
    memory.set(key, encodePreference(value));
  }
}

/**
 * @param {UiPreferenceGateway} gateway
 */
async function readList(gateway) {
  if (typeof gateway.list !== "function") throw new Error("Preference list is unavailable");
  const snapshot = new Map(writeCounts);
  const entries = await gateway.list("ui.");
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
    throw new Error("Preference list failed");
  }
  return { entries, snapshot };
}

/**
 * @param {number} ms
 */
function wait(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * @param {UiPreferenceGateway} gateway
 * @param {number} gen
 */
async function retryUntilListed(gateway, gen) {
  let attempt = 0;
  while (gen === generation) {
    try {
      const { entries, snapshot } = await readList(gateway);
      if (gen !== generation) return;
      storeEntries(entries, snapshot);
      hydrated = true;
      hydrationStarted = false;
      resolveReady();
      return;
    } catch (error) {
      if (gen !== generation) return;
      const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
      attempt += 1;
      console.warn("[spopi] preference load failed; retrying", error);
      await wait(delay);
    }
  }
}

/**
 * @param {UiPreferenceGateway} gateway
 * @param {number} gen
 */
async function pullOnce(gateway, gen) {
  const { entries, snapshot } = await readList(gateway);
  if (gen !== generation) return;
  storeEntries(entries, snapshot);
}

/**
 * Load every ui.* value the host already has. Strings stay strings; booleans
 * and numbers become their String form; objects become JSON text. A failure
 * is retried until one list succeeds. A key written while that list was in
 * flight keeps the written value.
 * @param {{ list?: (prefix: string) => Promise<Record<string, unknown>> } | null | undefined} gateway
 * @returns {Promise<void>}
 */
export function hydrateUiStore(gateway) {
  if (typeof gateway?.list !== "function") return Promise.resolve();
  const gen = generation;
  hydrationStarted = true;
  if (hydrated) return pullOnce(gateway, gen);
  if (!inFlight) {
    const run = retryUntilListed(gateway, gen).finally(() => {
      if (inFlight === run) inFlight = null;
    });
    inFlight = run;
  }
  return inFlight;
}

/**
 * Apply a preference another window saved. A null value deletes the key.
 * Listeners run after the cache updates. Does not write back to the host.
 * @param {string} key
 * @param {unknown} value
 */
export function applyRemote(key, value) {
  if (typeof key !== "string" || key === "") return;
  noteWrite(key);
  if (value == null) memory.delete(key);
  else memory.set(key, encodePreference(value));
  notify(key, value);
}

/**
 * @param {(key: string, value: unknown) => void} listener
 * @returns {() => void}
 */
export function onUiStoreChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function replayFailedWrites() {
  const gateway = preferences;
  if (!gateway) return;
  const keys = [...failedWrites];
  failedWrites.clear();
  saveNoticeShown = false;
  await Promise.all(
    keys.map(async (key) => {
      const token = (writeCounts.get(key) ?? 0) + 1;
      noteWrite(key);
      try {
        if (!memory.has(key)) await gateway.remove?.(key);
        else await gateway.set?.(key, parsePreferenceText(memory.get(key) ?? ""));
        if ((writeCounts.get(key) ?? 0) === token) failedWrites.delete(key);
      } catch (error) {
        if ((writeCounts.get(key) ?? 0) !== token) return;
        failedWrites.add(key);
        console.warn("[spopi] preference write failed", key, error);
        showSaveNoticeOnce();
      }
    }),
  );
  if (typeof gateway.list !== "function") return;
  try {
    const snapshot = new Map(writeCounts);
    const entries = await gateway.list("ui.");
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) return;
    // Recent order is per window, so a list taken while offline must not
    // replace it with whatever another window saved last.
    const skip = new Set([...keys, ...failedWrites, "ui.sessions.recent"]);
    for (const [key, value] of Object.entries(entries)) {
      if (skip.has(key)) continue;
      if ((writeCounts.get(key) ?? 0) !== (snapshot.get(key) ?? 0)) continue;
      const encoded = value == null ? null : encodePreference(value);
      const previous = memory.has(key) ? memory.get(key) : undefined;
      if (encoded == null) memory.delete(key);
      else memory.set(key, encoded);
      if (previous !== (encoded ?? undefined) || (encoded == null && previous !== undefined)) {
        notify(key, value);
      }
    }
  } catch (error) {
    console.warn("[spopi] preference reload failed", error);
  }
}

if (typeof document !== "undefined") {
  document.addEventListener("spopi-host-reconnected", () => {
    void replayFailedWrites();
  });
}

/** Drop cached preferences. Tests use this between cases. */
export function resetUiStore() {
  generation += 1;
  memory.clear();
  writeCounts.clear();
  failedWrites.clear();
  listeners.clear();
  preferences = null;
  hydrated = false;
  hydrationStarted = false;
  saveNoticeShown = false;
  inFlight = null;
  uiStoreReady = createReady();
}

export const uiStore = {
  /** @param {string} key */
  getItem(key) {
    return memory.has(key) ? (memory.get(key) ?? null) : null;
  },
  /**
   * @param {string} key
   * @param {unknown} value
   */
  setItem(key, value) {
    const text = String(value);
    memory.set(key, text);
    noteWrite(key);
    const token = writeCounts.get(key) ?? 0;
    trackWrite(key, token, preferences?.set?.(key, parsePreferenceText(text)));
  },
  /** @param {string} key */
  removeItem(key) {
    memory.delete(key);
    noteWrite(key);
    const token = writeCounts.get(key) ?? 0;
    trackWrite(key, token, preferences?.remove?.(key));
  },
};
