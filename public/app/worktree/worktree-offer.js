// ABOUTME: Holds the home view's link to the open project's New worktree action.
// ABOUTME: The session sidebar binds it; the home button only asks.

/**
 * @typedef {{
 *   available: () => boolean,
 *   open: () => void,
 * }} HomeWorktreeOffer
 */

/** @type {HomeWorktreeOffer | null} */
let offer = null;

/** @param {HomeWorktreeOffer | null} next */
export function setHomeWorktreeOffer(next) {
  offer = next;
}

export function homeWorktreeAvailable() {
  return offer?.available() === true;
}

export function openHomeWorktree() {
  offer?.open();
}
