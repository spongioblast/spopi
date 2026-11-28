// ABOUTME: Tests which turns stay in the DOM, scroll anchoring, and the same-chain skip.
// ABOUTME: The module under test is history-window.js.
import { describe, expect, it } from "vitest";
import {
  anchoredScrollTop,
  earlierMessageStart,
  messageIndexForQuery,
  sameMessageChain,
  TAIL_MAX_MESSAGES,
  TAIL_MAX_TURNS,
  tailMessageStart,
  turnCountBefore,
  turnRanges,
  userCountBefore,
} from "./history-window.js";

/**
 * @param {number} turns
 * @param {number} [perTurn]
 */
function chat(turns, perTurn = 2) {
  /** @type {Array<{ role: string, entryId: string, content: string }>} */
  const messages = [];
  for (let turn = 0; turn < turns; turn += 1) {
    messages.push({ role: "user", entryId: `u${turn}`, content: `ask ${turn}` });
    for (let extra = 1; extra < perTurn; extra += 1) {
      messages.push({
        role: "assistant",
        entryId: `a${turn}-${extra}`,
        content: `reply ${turn}`,
      });
    }
  }
  return messages;
}

describe("tailMessageStart", () => {
  it("keeps a short chat whole", () => {
    const messages = chat(4);
    const turns = turnRanges(messages);
    expect(tailMessageStart(turns)).toBe(0);
  });

  it("keeps only the newest turns of a long chat", () => {
    const messages = chat(TAIL_MAX_TURNS + 9);
    const turns = turnRanges(messages);
    const start = tailMessageStart(turns);
    expect(turnCountBefore(turns, start)).toBe(9);
    expect(userCountBefore(messages, start)).toBe(9);
    expect(messages.length - start).toBe(TAIL_MAX_TURNS * 2);
  });

  it("stops on the message cap before the turn cap, and still includes the newest turn", () => {
    const messages = chat(6, 50);
    const turns = turnRanges(messages);
    const start = tailMessageStart(turns);
    const shown = messages.length - start;
    expect(shown).toBeLessThanOrEqual(TAIL_MAX_MESSAGES + 50);
    expect(shown).toBeGreaterThanOrEqual(50);
    expect(start).toBeGreaterThan(0);
    const oneHuge = chat(1, TAIL_MAX_MESSAGES + 40);
    expect(tailMessageStart(turnRanges(oneHuge))).toBe(0);
  });
});

describe("earlierMessageStart", () => {
  it("walks back one batch and then reaches the top", () => {
    const messages = chat(40);
    const turns = turnRanges(messages);
    const first = tailMessageStart(turns);
    const older = earlierMessageStart(turns, first);
    expect(older).toBeLessThan(first);
    expect(first - older).toBeLessThanOrEqual(TAIL_MAX_TURNS * 2);
    expect(earlierMessageStart(turns, older)).toBeLessThan(older);
  });
});

describe("sameMessageChain", () => {
  it("matches ids in order and rejects a longer or different chain", () => {
    const messages = chat(3);
    expect(
      sameMessageChain(
        messages,
        messages.map((message) => ({ ...message })),
      ),
    ).toBe(true);
    expect(sameMessageChain(messages, messages.slice(0, -1))).toBe(false);
    const changed = messages.map((message) => ({ ...message }));
    changed[2] = { ...changed[2], entryId: "other" };
    expect(sameMessageChain(messages, changed)).toBe(false);
    expect(sameMessageChain([], [])).toBe(true);
    expect(
      sameMessageChain([{ role: "user", content: "a" }], [{ role: "user", content: "b" }]),
    ).toBe(false);
  });
});

describe("anchoredScrollTop", () => {
  it("adds the height inserted above the viewport", () => {
    expect(anchoredScrollTop(40, 200, 260)).toBe(100);
    expect(anchoredScrollTop(0, 80, 80)).toBe(0);
  });
});

describe("messageIndexForQuery", () => {
  it("finds the first message that contains the query", () => {
    const messages = chat(3);
    expect(messageIndexForQuery(messages, "ask 1")).toBe(2);
    expect(messageIndexForQuery(messages, "missing")).toBe(-1);
  });
});
