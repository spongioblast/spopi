// ABOUTME: Tests the settled-turn review card once the shadow history has been written.
// ABOUTME: The host is asked once, after the same lag the snapshot needs.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createForegroundSettle, SETTLE_HISTORY_LAG_MS } from "./settle-foreground.js";
import { registerTurnReview } from "./turn-block.js";
import { rememberTurnProjectRoot } from "./turn-files.js";

describe("settled turn files", () => {
  afterEach(() => {
    vi.useRealTimers();
    rememberTurnProjectRoot("");
    registerTurnReview(() => {});
  });

  /**
   * @param {{
   *   shadow: ReturnType<typeof vi.fn>,
   *   getTurns: () => { files?: { path: string, add: number, del: number }[] }[],
   *   reviewTurnSettled: ReturnType<typeof vi.fn>,
   *   messagesElement: HTMLElement,
   * }} options
   */
  function settleWith(options) {
    return createForegroundSettle({
      setStatus: () => {},
      contextUsage: { setWorking: () => {} },
      getSidebar: () => null,
      getTarget: () => ({ workspaceId: "w", sessionId: "s" }),
      getTurns: options.getTurns,
      finishLiveTurn: () => {},
      gitPanel: null,
      files: { hooks: { onSettled: () => {} } },
      modelConfigRefresh: { onSettled: () => {} },
      control: { shadowHistoryFiles: options.shadow },
      messageRenderer: { renderError: () => {} },
      messagesElement: options.messagesElement,
      t: (key) => key,
      reviewTurnSettled: options.reviewTurnSettled,
      getProjectRoot: async () => "D:\\proj",
    });
  }

  it("adds host paths after the snapshot lag and reloads Review again", async () => {
    vi.useFakeTimers();
    const messagesElement = document.createElement("div");
    messagesElement.className = "messages";
    const first = document.createElement("div");
    first.className = "message user";
    first.dataset.entryId = "u1";
    const steer = document.createElement("div");
    steer.className = "message user";
    steer.dataset.entryId = "steer";
    messagesElement.append(first, steer);
    const shadow = vi.fn(async () => ({
      files: [
        { path: "src/a.js", status: "M" },
        { path: "from-bash.txt", status: "A" },
      ],
      turn: { userEntryId: "u1" },
    }));
    const reviewTurnSettled = vi.fn();
    /** @type {unknown[]} */
    const opened = [];
    registerTurnReview((turn) => opened.push(turn));
    /** @type {{ files?: { path: string, add: number, del: number }[] }[]} */
    let turns = [];
    const settle = settleWith({
      shadow,
      getTurns: () => turns,
      reviewTurnSettled,
      messagesElement,
    });
    settle.markTurnStart();
    turns = [{ files: [{ path: "D:\\proj\\src\\a.js", add: 2, del: 0 }] }];
    settle.settle();
    expect(reviewTurnSettled).toHaveBeenCalledTimes(1);
    expect(shadow).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SETTLE_HISTORY_LAG_MS);
    expect(shadow).toHaveBeenCalledTimes(1);
    expect(shadow).toHaveBeenCalledWith("w", "s", "turn");
    expect(reviewTurnSettled).toHaveBeenCalledTimes(2);
    const cards = messagesElement.querySelectorAll(".turn-block-review");
    expect(cards).toHaveLength(1);
    /** @type {HTMLElement} */ (cards[0]).click();
    expect(opened.at(-1)).toMatchObject({
      userEntryId: "u1",
      files: [
        { path: "src/a.js", add: 2, del: 0 },
        { path: "from-bash.txt", add: 0, del: 0 },
      ],
      fallbackEntryIds: [],
    });
  });

  it("shows a card when only bash changed files", async () => {
    vi.useFakeTimers();
    const messagesElement = document.createElement("div");
    const shadow = vi.fn(async () => ({
      files: [{ path: "out.txt", status: "A" }],
      turn: { userEntryId: "u1" },
    }));
    const reviewTurnSettled = vi.fn();
    const settle = settleWith({
      shadow,
      getTurns: () => [],
      reviewTurnSettled,
      messagesElement,
    });
    settle.markTurnStart();
    settle.settle();
    expect(messagesElement.querySelector(".turn-block-review")).toBeNull();
    await vi.advanceTimersByTimeAsync(SETTLE_HISTORY_LAG_MS);
    expect(messagesElement.querySelector(".turn-block-review")).not.toBeNull();
    expect(reviewTurnSettled).toHaveBeenCalledTimes(2);
  });
});
