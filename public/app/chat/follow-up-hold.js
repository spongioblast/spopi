// ABOUTME: Holds follow-up messages until the current run has settled, then releases one.
// ABOUTME: The held list for this tab is restored from sessionStorage. Steering goes to Pi at once.

/**
 * @typedef {{ message: string, images?: unknown[] }} HeldFollowUp
 */

const STORAGE_KEY = "spopi.heldFollowUps.v1";

/** @type {Map<string, HeldFollowUp[]>} */
const bySession = new Map();
/** @type {Set<() => void>} */
const listeners = new Set();
/** @type {() => number} */
let piFollowUpCount = () => 0;

function storage() {
  try {
    if (typeof sessionStorage === "undefined") return null;
    return sessionStorage;
  } catch {
    return null;
  }
}

/**
 * @param {unknown} value
 * @returns {Record<string, HeldFollowUp[]>}
 */
function parseStore(value) {
  /** @type {Record<string, HeldFollowUp[]>} */
  const data = {};
  if (!value || typeof value !== "object") return data;
  for (const [id, list] of Object.entries(value)) {
    if (!id || !Array.isArray(list)) continue;
    /** @type {HeldFollowUp[]} */
    const entries = [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const message = String(/** @type {{ message?: unknown }} */ (item).message ?? "").trim();
      if (!message) continue;
      /** @type {HeldFollowUp} */
      const entry = { message };
      const images = /** @type {{ images?: unknown }} */ (item).images;
      if (Array.isArray(images) && images.length) entry.images = images;
      entries.push(entry);
    }
    if (entries.length) data[id] = entries;
  }
  return data;
}

function readStore() {
  const store = storage();
  if (!store) return {};
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return {};
    return parseStore(JSON.parse(raw));
  } catch {
    return {};
  }
}

/** @returns {Record<string, HeldFollowUp[]>} */
function memorySnapshot() {
  /** @type {Record<string, HeldFollowUp[]>} */
  const data = {};
  for (const [id, list] of bySession) {
    if (!id || !list.length) continue;
    data[id] = list.map((entry) => {
      /** @type {HeldFollowUp} */
      const copy = { message: entry.message };
      if (entry.images?.length) copy.images = entry.images;
      return copy;
    });
  }
  return data;
}

/** @param {Record<string, HeldFollowUp[]>} data */
function withoutImages(data) {
  /** @type {Record<string, HeldFollowUp[]>} */
  const slim = {};
  for (const [id, list] of Object.entries(data)) {
    slim[id] = list.map((entry) => ({ message: entry.message }));
  }
  return slim;
}

function persist() {
  const store = storage();
  if (!store) return;
  const data = memorySnapshot();
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    try {
      store.setItem(STORAGE_KEY, JSON.stringify(withoutImages(data)));
    } catch {
      // Storage is unavailable. The in-memory list is still the live queue.
    }
  }
}

/**
 * Replace the in-memory list with what this tab stored. A reload does not send
 * those rows; they stay until Send now, Remove, or the next settled run.
 */
export function loadPersistedFollowUps() {
  bySession.clear();
  for (const [id, list] of Object.entries(readStore())) bySession.set(id, list);
  emit();
}

function changed() {
  persist();
  emit();
}

/** @param {() => number} read */
export function setPiFollowUpCount(read) {
  piFollowUpCount = typeof read === "function" ? read : () => 0;
}

export function currentPiFollowUpCount() {
  return piFollowUpCount();
}

function emit() {
  for (const listener of listeners) listener();
}

/**
 * @param {string} sessionId
 */
function bucket(sessionId) {
  const id = String(sessionId || "");
  let list = bySession.get(id);
  if (!list) {
    list = [];
    bySession.set(id, list);
  }
  return list;
}

/**
 * @param {() => void} listener
 */
export function onHeldFollowUps(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The held messages for display, newest last. Images are carried on delivery, not shown here.
 * @param {string} sessionId
 * @returns {string[]}
 */
export function heldFollowUps(sessionId) {
  return (bySession.get(String(sessionId || "")) ?? []).map((entry) => entry.message);
}

/**
 * @param {string} sessionId
 * @param {unknown} message
 * @param {unknown[] | null | undefined} [images]
 */
export function holdFollowUp(sessionId, message, images) {
  const text = String(message ?? "").trim();
  if (!text || !sessionId) return;
  const entry = /** @type {HeldFollowUp} */ ({ message: text });
  if (Array.isArray(images) && images.length) entry.images = images.slice();
  bucket(sessionId).push(entry);
  changed();
}

/**
 * @param {string} sessionId
 * @returns {HeldFollowUp | undefined}
 */
export function takeNextFollowUp(sessionId) {
  const list = bySession.get(String(sessionId || ""));
  if (!list?.length) return undefined;
  const next = list.shift();
  if (!list.length) bySession.delete(String(sessionId || ""));
  changed();
  return next;
}

/**
 * Take every held message for a session, clearing them. Used when a run is stopped.
 * @param {string | null | undefined} sessionId
 * @returns {HeldFollowUp[]}
 */
export function drainHeldFollowUps(sessionId) {
  const id = String(sessionId || "");
  const list = bySession.get(id);
  if (!list?.length) return [];
  bySession.delete(id);
  changed();
  return list;
}

/**
 * Put an entry back at the front after a failed send.
 * @param {string} sessionId
 * @param {HeldFollowUp} entry
 */
export function restoreFollowUp(sessionId, entry) {
  if (!sessionId || !entry) return;
  bucket(sessionId).unshift(entry);
  changed();
}

/**
 * Send the next held follow-up. A failed send goes back to the front.
 * @param {string | null | undefined} sessionId
 * @param {(entry: HeldFollowUp) => Promise<unknown>} send
 */
export async function deliverNextFollowUp(sessionId, send) {
  const id = String(sessionId || "");
  const next = takeNextFollowUp(id);
  if (!next) return;
  try {
    await send(next);
  } catch (error) {
    restoreFollowUp(id, next);
    throw error;
  }
}

/**
 * @param {string} sessionId
 * @param {number} mergedIndex index in the combined follow-up list (Pi's, then held)
 * @param {number} piCount how many follow-ups Pi already holds
 * @param {unknown} message
 */
export function removeHeldFollowUp(sessionId, mergedIndex, piCount, message) {
  const list = bySession.get(String(sessionId || ""));
  if (!list) return false;
  const local = mergedIndex - piCount;
  if (local < 0 || local >= list.length || list[local].message !== message) return false;
  list.splice(local, 1);
  if (!list.length) bySession.delete(String(sessionId || ""));
  changed();
  return true;
}

/**
 * @param {string} sessionId
 * @param {number} mergedFrom
 * @param {number} mergedTo
 * @param {number} piCount
 * @param {unknown} message
 */
export function moveHeldFollowUp(sessionId, mergedFrom, mergedTo, piCount, message) {
  const list = bySession.get(String(sessionId || ""));
  if (!list) return false;
  const from = mergedFrom - piCount;
  const to = mergedTo - piCount;
  if (from < 0 || to < 0 || from >= list.length || to >= list.length || from === to) return false;
  if (list[from].message !== message) return false;
  const [moved] = list.splice(from, 1);
  list.splice(to, 0, moved);
  changed();
  return true;
}

/**
 * Remove one held row by its index in the held list (after Pi's own follow-ups).
 * @param {string} sessionId
 * @param {number} localIndex
 * @param {unknown} message
 * @returns {HeldFollowUp | undefined}
 */
export function takeHeldFollowUpAt(sessionId, localIndex, message) {
  const id = String(sessionId || "");
  const list = bySession.get(id);
  if (!list) return undefined;
  if (!Number.isInteger(localIndex) || localIndex < 0 || localIndex >= list.length)
    return undefined;
  if (list[localIndex]?.message !== message) return undefined;
  const [entry] = list.splice(localIndex, 1);
  if (!list.length) bySession.delete(id);
  changed();
  return entry;
}

loadPersistedFollowUps();
