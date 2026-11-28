// ABOUTME: Lets jump, search, and undo reach turns that are not in the DOM yet.
// ABOUTME: history-render.js installs the implementation; callers do not touch the transcript list.

/**
 * @typedef {{
 *   revealEntry: (entryId: string) => boolean | Promise<boolean>,
 *   revealQuery: (query: string) => boolean | Promise<boolean>,
 *   revealIndex: (index: number) => boolean,
 *   hiddenUserCount: () => number,
 * }} HistoryWindowApi
 */

/** @type {HistoryWindowApi} */
let api = {
  revealEntry: () => false,
  revealQuery: () => false,
  revealIndex: () => false,
  hiddenUserCount: () => 0,
};

/** @param {Partial<HistoryWindowApi>} next */
export function setHistoryWindow(next) {
  api = {
    revealEntry: next.revealEntry || (() => false),
    revealQuery: next.revealQuery || (() => false),
    revealIndex: next.revealIndex || (() => false),
    hiddenUserCount: next.hiddenUserCount || (() => 0),
  };
}

/** @param {string} entryId @returns {boolean | Promise<boolean>} */
export function revealHistoryEntry(entryId) {
  return api.revealEntry(entryId);
}

/** @param {string} query @returns {boolean | Promise<boolean>} */
export function revealHistoryQuery(query) {
  return api.revealQuery(query);
}

/** @returns {number} */
export function hiddenUserCount() {
  return api.hiddenUserCount();
}
