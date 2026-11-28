// ABOUTME: Files one prompt wrote or edited, from rebuilt history or from the live turns.
// ABOUTME: Counts are line estimates for the Review card; the diff text comes from the host.

import { toWorkspaceRelative } from "../editor/review/review-sources.js";

/** Last project folder the host reported. Cards use it to collapse two spellings of one file. */
let projectRoot = "";

/** @param {string} root An empty string clears the remembered folder. */
export function rememberTurnProjectRoot(root) {
  if (typeof root === "string") projectRoot = root;
}

export function turnProjectRoot() {
  return projectRoot;
}

/**
 * @param {string} path
 * @param {string} [root]
 */
function turnFilePath(path, root = "") {
  const text = String(path || "");
  if (!text || !root) return text;
  return toWorkspaceRelative(text, root);
}

/**
 * @param {{ path?: string, add?: number, del?: number }[]} files
 * @param {string} [root]
 * @returns {{ path: string, add: number, del: number }[]}
 */
function normalizeTurnFiles(files, root = "") {
  /** @type {Map<string, { path: string, add: number, del: number }>} */
  const merged = new Map();
  for (const file of files) {
    const path = turnFilePath(file?.path || "", root);
    if (!path) continue;
    const entry = merged.get(path) || { path, add: 0, del: 0 };
    entry.add += file?.add || 0;
    entry.del += file?.del || 0;
    merged.set(path, entry);
  }
  return [...merged.values()];
}

/**
 * Paths the shadow history recorded that this card does not list yet.
 * Added rows have no line counts: the history names the file, not the diff size.
 * @param {{ path: string, add: number, del: number }[]} files
 * @param {string[]} paths
 * @param {string} [root]
 */
export function addMissingTurnPaths(files, paths, root = "") {
  const merged = normalizeTurnFiles(files, root);
  const known = new Set(merged.map((file) => file.path));
  for (const raw of paths) {
    const path = turnFilePath(raw, root);
    if (!path || known.has(path)) continue;
    known.add(path);
    merged.push({ path, add: 0, del: 0 });
  }
  return merged;
}

/**
 * User entry ids before `ownId`, nearest first, at most 5.
 * A steered message is not its own snapshot key, so the card tries these next.
 * @param {string[]} ids chronological
 * @param {string} [ownId]
 */
export function earlierUserEntryIds(ids, ownId = "") {
  const index = ownId ? ids.lastIndexOf(ownId) : -1;
  const end = index >= 0 ? index : ids.length;
  /** @type {string[]} */
  const out = [];
  for (let i = end - 1; i >= 0 && out.length < 5; i -= 1) {
    const id = ids[i];
    if (id && id !== ownId) out.push(id);
  }
  return out;
}

/**
 * @typedef {{
 *   role?: string,
 *   content?: unknown,
 *   toolCallId?: string,
 *   isError?: boolean,
 * }} TurnFileMessage
 */

/** @param {unknown} text */
function lineCount(text) {
  return typeof text === "string" ? text.split("\n").filter((line) => line.length > 0).length : 0;
}

/**
 * Line estimate for one write or edit call: a write adds its content, an edit adds its
 * `newText` lines and removes its `oldText` lines (`edits[]`, or the single-edit form).
 * @param {"write" | "edit"} name
 * @param {Record<string, unknown>} args
 * @returns {{ add: number, del: number }}
 */
export function toolLineCounts(name, args) {
  if (name === "write") return { add: lineCount(args.content), del: 0 };
  /** @type {{ oldText?: unknown, newText?: unknown }[]} */
  const edits = Array.isArray(args.edits) ? args.edits : [args];
  return {
    add: edits.reduce((sum, edit) => sum + lineCount(edit?.newText), 0),
    del: edits.reduce((sum, edit) => sum + lineCount(edit?.oldText), 0),
  };
}

/**
 * @param {TurnFileMessage[]} messages
 * @param {number} start
 * @param {number} end
 * @param {Map<string | undefined, TurnFileMessage>} toolResults
 * @param {string} [root] project folder, when it is already known
 * @returns {{ path: string, add: number, del: number }[]}
 */
export function changedFilesInRange(messages, start, end, toolResults, root = "") {
  /** @type {{ path: string, add: number, del: number }[]} */
  const files = [];
  for (let i = start; i < end; i++) {
    const content = messages[i]?.role === "assistant" ? messages[i].content : null;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type !== "toolCall" || (block.name !== "write" && block.name !== "edit")) continue;
      if (toolResults.get(block.id)?.isError) continue;
      const args = block.arguments || {};
      if (typeof args.path !== "string" || !args.path) continue;
      const { add, del } = toolLineCounts(block.name, args);
      files.push({ path: args.path, add, del });
    }
  }
  return normalizeTurnFiles(files, root);
}

/**
 * Pi opens a turn per model step, so one prompt's files are spread over several turns.
 * @param {{ files?: { path: string, add: number, del: number }[] }[]} turns
 * @param {string} [root] project folder, when it is already known
 * @returns {{ path: string, add: number, del: number }[]}
 */
export function mergeTurnFiles(turns, root = "") {
  return normalizeTurnFiles(
    turns.flatMap((turn) => turn.files || []),
    root,
  );
}
