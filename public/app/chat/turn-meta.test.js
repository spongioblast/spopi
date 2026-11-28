// ABOUTME: Tests userTurnActions.
// ABOUTME: Includes "exposes Restore and Fork; Fork is Pi".
import { afterEach, describe, expect, it } from "vitest";
import { setMessageActionDispatch } from "./message-actions.js";
import {
  appendAssistantTurnMeta,
  appendUserTurnActions,
  assistantTurnMeta,
  ensureNewestRestore,
  noteRunWorking,
  setRestoreMessages,
  shouldHideTurnMeta,
  userTurnActions,
} from "./turn-meta.js";

describe("userTurnActions", () => {
  it("exposes Restore and Fork; Fork is Pi's fork, not /tree", () => {
    const actions = userTurnActions();
    expect(actions.map((item) => item.id)).toEqual(["restore", "fork"]);
    expect(actions[0].command).toBe("/undo");
    expect(actions[1].command).toBeUndefined();
    expect(actions[1].type).toBe("message.fork");
  });
});

describe("assistantTurnMeta", () => {
  it("formats Tier 0 chips", () => {
    const meta = assistantTurnMeta({
      ttftMs: 210,
      cacheHit: true,
      outputTokens: 80,
      tokensPerSec: 120.4,
      model: "vllm:qwen",
    });
    expect(meta.ttft).toBe("210 ms");
    expect(meta.cache).toBe("cache hit");
    expect(meta.tps).toBe("120.4 t/s");
  });

  it("reads the cache state from Pi's usage for any provider", () => {
    expect(assistantTurnMeta({ cacheHit: false }).cache).toBe("cache miss");
    expect(assistantTurnMeta({}).cache).toBe("cache: —");
  });
});

describe("append turn meta", () => {
  it("writes assistant chips and user Restore/Fork", () => {
    const assistant = document.createElement("div");
    appendAssistantTurnMeta(assistant, { ttftMs: 200, cacheHit: true, outputTokens: 3 });
    expect(assistant.querySelector(".turn-meta")?.textContent).toContain("cache hit");
    const user = document.createElement("div");
    const label = (key) =>
      key === "chat.turnAction.restore"
        ? "Undo last turn"
        : key === "chat.turnAction.fork"
          ? "Fork from here"
          : key;
    appendUserTurnActions(user, undefined, label);
    const buttons = [...user.querySelectorAll("button")];
    expect(buttons.map((node) => node.textContent)).toEqual(["Undo last turn", "Fork from here"]);
    expect(buttons.map((node) => node.title)).toEqual(["Undo last turn", "Fork from here"]);
  });

  it("restore sends /undo; fork raises message.fork instead of a slash command", () => {
    const user = document.createElement("div");
    user.className = "message user";
    user.dataset.entryId = "u-9";
    const content = document.createElement("div");
    content.className = "message-content";
    content.textContent = "make it pink";
    user.appendChild(content);
    document.body.appendChild(user);
    const sent = [];
    const forks = [];
    const unbind = setMessageActionDispatch((action) => {
      if (action.type === "message.fork") forks.push(action);
    });
    appendUserTurnActions(
      user,
      (command) => sent.push(command),
      (key) => key,
    );
    const [restore, fork] = user.querySelectorAll("button");
    restore.click();
    fork.click();
    unbind();
    expect(sent).toEqual(["/undo"]);
    expect(forks).toEqual([
      { type: "message.fork", entryId: "u-9", text: "make it pink", messageEl: user },
    ]);
    user.remove();
  });
});

describe("restore button", () => {
  afterEach(() => {
    setRestoreMessages(null);
    noteRunWorking(false);
  });

  it("keeps Undo last turn only on the newest user message and disables it while Pi works", () => {
    const root = document.createElement("div");
    const first = document.createElement("div");
    first.className = "message user";
    const second = document.createElement("div");
    second.className = "message user";
    root.append(first, second);
    const label = (key) =>
      key === "chat.turnAction.restore"
        ? "Undo last turn"
        : key === "chat.turnAction.fork"
          ? "Fork from here"
          : key;
    setRestoreMessages(root);
    noteRunWorking(true);
    appendUserTurnActions(first, () => {}, label);
    appendUserTurnActions(second, () => {}, label);
    expect(first.querySelector(".turn-action-restore")).toBeNull();
    expect(first.querySelector("button")?.textContent).toBe("Fork from here");
    const restore = second.querySelector(".turn-action-restore");
    expect(restore?.textContent).toBe("Undo last turn");
    expect(/** @type {HTMLButtonElement} */ (restore).disabled).toBe(true);
    expect(root.querySelectorAll(".turn-action-restore")).toHaveLength(1);
    noteRunWorking(false);
    expect(/** @type {HTMLButtonElement} */ (restore).disabled).toBe(false);
  });

  it("places one enabled button after a full history render, disabled when the run is still going", () => {
    const root = document.createElement("div");
    const first = document.createElement("div");
    first.className = "message user";
    const second = document.createElement("div");
    second.className = "message user";
    root.append(first, second);
    noteRunWorking(false);
    ensureNewestRestore(root, (key) =>
      key === "chat.turnAction.restore" ? "Undo last turn" : key,
    );
    expect(root.querySelectorAll(".turn-action-restore")).toHaveLength(1);
    expect(second.querySelector(".turn-action-restore")?.textContent).toBe("Undo last turn");
    expect(
      /** @type {HTMLButtonElement} */ (second.querySelector(".turn-action-restore")).disabled,
    ).toBe(false);
    noteRunWorking(true);
    ensureNewestRestore(root, (key) => key);
    expect(
      /** @type {HTMLButtonElement} */ (second.querySelector(".turn-action-restore")).disabled,
    ).toBe(true);
  });
});

describe("shouldHideTurnMeta", () => {
  it("hides below the 380px chat column", () => {
    expect(shouldHideTurnMeta(360)).toBe(true);
    expect(shouldHideTurnMeta(420)).toBe(false);
  });
});
