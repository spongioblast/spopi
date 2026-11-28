// ABOUTME: Decides which transcript turns are in the DOM and whether two snapshots are one chain.
// ABOUTME: No DOM. history-render.js paints the slice this module returns.

/** A 58 MB chat is about 6,700 messages and a 3 s render, so 160 messages stays well under a second. */
export const TAIL_MAX_TURNS = 16;
export const TAIL_MAX_MESSAGES = 160;

/**
 * @param {Array<{ role?: string }> | null | undefined} messages
 * @returns {Array<[number, number]>}
 */
export function turnRanges(messages) {
  /** @type {Array<[number, number]>} */
  const turns = [];
  const list = Array.isArray(messages) ? messages : [];
  if (list.length === 0) return turns;
  let start = 0;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i]?.role === "user" && i !== start) {
      turns.push([start, i]);
      start = i;
    }
  }
  turns.push([start, list.length]);
  return turns;
}

/**
 * @param {Array<[number, number]>} turns
 * @param {number} untilExclusive turn index the batch ends before
 * @param {number} maxTurns
 * @param {number} maxMessages
 * @returns {number}
 */
function batchStart(turns, untilExclusive, maxTurns, maxMessages) {
  if (untilExclusive <= 0) return 0;
  let startTurn = untilExclusive - 1;
  let count = turns[startTurn][1] - turns[startTurn][0];
  let used = 1;
  while (startTurn > 0 && used < maxTurns) {
    const size = turns[startTurn - 1][1] - turns[startTurn - 1][0];
    if (count + size > maxMessages) break;
    startTurn -= 1;
    used += 1;
    count += size;
  }
  return turns[startTurn][0];
}

/**
 * Message index where the on-screen tail begins. The newest turn is always included.
 * @param {Array<[number, number]>} turns
 * @param {{ maxTurns?: number, maxMessages?: number }} [limits]
 * @returns {number}
 */
export function tailMessageStart(turns, limits = {}) {
  return batchStart(
    turns,
    turns.length,
    limits.maxTurns ?? TAIL_MAX_TURNS,
    limits.maxMessages ?? TAIL_MAX_MESSAGES,
  );
}

/**
 * Message index of the next older batch, ending where the rendered tail currently starts.
 * @param {Array<[number, number]>} turns
 * @param {number} renderedStart
 * @param {{ maxTurns?: number, maxMessages?: number }} [limits]
 * @returns {number}
 */
export function earlierMessageStart(turns, renderedStart, limits = {}) {
  let until = 0;
  for (let i = 0; i < turns.length; i += 1) {
    if (turns[i][0] >= renderedStart) break;
    until = i + 1;
  }
  return batchStart(
    turns,
    until,
    limits.maxTurns ?? TAIL_MAX_TURNS,
    limits.maxMessages ?? TAIL_MAX_MESSAGES,
  );
}

/**
 * @param {Array<[number, number]>} turns
 * @param {number} messageIndex
 * @returns {number}
 */
export function turnStartContaining(turns, messageIndex) {
  let start = 0;
  for (const [from, to] of turns) {
    if (messageIndex >= from && messageIndex < to) return from;
    start = from;
  }
  return start;
}

/**
 * @param {Array<{ role?: string }> | null | undefined} messages
 * @param {number} start
 * @returns {number}
 */
export function userCountBefore(messages, start) {
  const list = Array.isArray(messages) ? messages : [];
  let count = 0;
  const end = Math.min(start, list.length);
  for (let i = 0; i < end; i += 1) {
    if (list[i]?.role === "user") count += 1;
  }
  return count;
}

/**
 * @param {Array<[number, number]>} turns
 * @param {number} start
 * @returns {number}
 */
export function turnCountBefore(turns, start) {
  let count = 0;
  for (const [from] of turns) {
    if (from >= start) break;
    count += 1;
  }
  return count;
}

/**
 * @param {unknown} message
 * @returns {string}
 */
export function messageChainId(message) {
  if (!message || typeof message !== "object") return "";
  const record =
    /** @type {{ entryId?: unknown, entry_id?: unknown, id?: unknown, role?: unknown, toolCallId?: unknown }} */ (
      message
    );
  const entry = record.entryId ?? record.entry_id ?? record.id;
  if (typeof entry === "string" && entry) return entry;
  if (record.role === "toolResult" && typeof record.toolCallId === "string" && record.toolCallId) {
    return `tool:${record.toolCallId}`;
  }
  return "";
}

/**
 * True only when every positioned id matches. A chain with no ids is not "the same":
 * the caller re-renders rather than skip a change it cannot see.
 * @param {unknown} previous
 * @param {unknown} next
 * @returns {boolean}
 */
export function sameMessageChain(previous, next) {
  if (!Array.isArray(previous) || !Array.isArray(next)) return false;
  if (previous.length !== next.length) return false;
  if (previous.length === 0) return true;
  let sawId = false;
  for (let i = 0; i < previous.length; i += 1) {
    const left = /** @type {{ role?: string }} */ (previous[i]);
    const right = /** @type {{ role?: string }} */ (next[i]);
    const a = messageChainId(previous[i]);
    const b = messageChainId(next[i]);
    if (!a || !b) {
      if (left?.role !== right?.role) return false;
      continue;
    }
    sawId = true;
    if (a !== b) return false;
  }
  return sawId;
}

/**
 * Keep the viewport still when rows are inserted above it.
 * @param {number} previousTop
 * @param {number} previousHeight
 * @param {number} nextHeight
 * @returns {number}
 */
export function anchoredScrollTop(previousTop, previousHeight, nextHeight) {
  return previousTop + (nextHeight - previousHeight);
}

/**
 * @param {unknown} message
 * @returns {string}
 */
function messagePlainText(message) {
  if (!message || typeof message !== "object") return "";
  const content = /** @type {{ content?: unknown }} */ (message).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (!block || typeof block !== "object") return "";
      const text = /** @type {{ text?: unknown, type?: unknown }} */ (block).text;
      return typeof text === "string" ? text : "";
    })
    .join("\n");
}

/**
 * @param {Array<{ entryId?: string, role?: string, content?: unknown }> | null | undefined} messages
 * @param {string} query
 * @returns {number}
 */
export function messageIndexForQuery(messages, query) {
  const needle = query.trim().toLowerCase();
  if (!needle) return -1;
  const list = Array.isArray(messages) ? messages : [];
  for (let i = 0; i < list.length; i += 1) {
    if (messagePlainText(list[i]).toLowerCase().includes(needle)) return i;
  }
  return -1;
}
