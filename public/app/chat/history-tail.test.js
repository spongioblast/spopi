// ABOUTME: Tests the mounted tail of a long transcript: earlier rows, anchoring, and the same-chain skip.
// ABOUTME: The module under test is history-render.js.
import { describe, expect, it, vi } from "vitest";
import { createHistoryRenderer } from "./history-render.js";
import { TAIL_MAX_TURNS } from "./history-window.js";
import { revealHistoryEntry } from "./history-window-host.js";

/**
 * @param {HTMLElement} messagesElement
 * @param {{ clear?: ReturnType<typeof vi.fn> }} [spies]
 */
function renderer(messagesElement, spies = {}, loadHistoryPage = null) {
  return createHistoryRenderer({
    loadHistoryPage,
    workbench: {},
    messagesElement,
    extensionUi: { requeueForegroundPrompt: () => false },
    messageRenderer: {
      clear: spies.clear || (() => messagesElement.replaceChildren()),
      renderWelcome() {},
      renderUserMessage(message) {
        const node = document.createElement("div");
        node.className = "message user";
        node.dataset.entryId = String(message.entryId || "");
        node.textContent = String(message.content);
        messagesElement.append(node);
        return node;
      },
      renderAssistantMessage() {
        return null;
      },
      renderError() {},
      forceScrollToBottom() {},
    },
    toolRenderer: { clear() {}, createHistoryCard() {}, addHistoryResult() {} },
    captureExpandedProcessGroups: () => new Set(),
    createProcessDetailsGroup: () => {
      const wrapper = document.createElement("div");
      const body = document.createElement("div");
      wrapper.append(body);
      return {
        wrapper,
        body,
        setLabel() {},
        setStreaming() {},
        markDone() {},
        flagThinkingOnly() {},
      };
    },
    summarizeProcessGroup: () => "",
    logMessagesDom() {},
    t: (key) => key,
    getSessionId: () => "s",
    applyActiveSearchHighlight: () => 0,
    extractAssistantError: () => null,
    getLiveProcessGroup: () => null,
    setLiveProcessGroup: () => {},
  });
}

/**
 * @param {number} count
 */
function users(count) {
  return Array.from({ length: count }, (_, index) => ({
    role: "user",
    entryId: `u${index}`,
    content: `ask ${index}`,
  }));
}

describe("history tail", () => {
  it("mounts the newest turns and loads the older ones above without a jump", () => {
    const messagesElement = document.createElement("div");
    Object.defineProperty(messagesElement, "scrollHeight", {
      configurable: true,
      get: () => 400 + messagesElement.querySelectorAll(".message.user").length * 10,
    });
    Object.defineProperty(messagesElement, "clientHeight", { configurable: true, get: () => 100 });
    messagesElement.scrollTop = 20;
    const { renderHistory } = renderer(messagesElement);
    renderHistory(users(TAIL_MAX_TURNS + 4));
    const button = messagesElement.querySelector(".earlier-messages");
    expect(button?.textContent).toBe("chat.earlierMessages");
    expect(messagesElement.querySelectorAll(".message.user")).toHaveLength(TAIL_MAX_TURNS);
    expect(messagesElement.querySelector(".message.user")?.textContent).toBe(`ask ${4}`);
    /** @type {HTMLButtonElement} */ (button).click();
    expect(messagesElement.querySelector(".earlier-messages")).toBeNull();
    expect(messagesElement.querySelector(".message.user")?.textContent).toBe("ask 0");
    expect(messagesElement.querySelectorAll(".message.user")).toHaveLength(TAIL_MAX_TURNS + 4);
    expect(messagesElement.scrollTop).toBe(60);
    expect(messagesElement.querySelector('[data-entry-id="u0"]')?.dataset.userIndex).toBe("0");
    expect(
      messagesElement.querySelector(`[data-entry-id="u${TAIL_MAX_TURNS + 3}"]`)?.dataset.userIndex,
    ).toBe(String(TAIL_MAX_TURNS + 3));
  });

  it("renders up to an older entry when something asks for it", () => {
    const messagesElement = document.createElement("div");
    const { renderHistory } = renderer(messagesElement);
    renderHistory(users(TAIL_MAX_TURNS + 6));
    expect(messagesElement.querySelector('[data-entry-id="u0"]')).toBeNull();
    expect(revealHistoryEntry("u0")).toBe(true);
    expect(messagesElement.querySelector('[data-entry-id="u0"]')).not.toBeNull();
  });

  it("fetches the previous batch from the host when the prefix is not in memory", async () => {
    const messagesElement = document.createElement("div");
    Object.defineProperty(messagesElement, "scrollHeight", {
      configurable: true,
      get: () => 400 + messagesElement.querySelectorAll(".message.user").length * 10,
    });
    Object.defineProperty(messagesElement, "clientHeight", { configurable: true, get: () => 100 });
    const loadHistoryPage = vi.fn(async () => ({
      messages: users(4),
      usersBefore: 0,
      turnsBefore: 0,
      paged: true,
    }));
    const { renderHistory } = renderer(messagesElement, {}, loadHistoryPage);
    renderHistory(users(TAIL_MAX_TURNS + 4));
    expect(messagesElement.querySelectorAll(".message.user")).toHaveLength(TAIL_MAX_TURNS);
    expect(messagesElement.querySelector('[data-entry-id="u0"]')).toBeNull();
    /** @type {HTMLButtonElement} */ (messagesElement.querySelector(".earlier-messages")).click();
    await loadHistoryPage.mock.results[0]?.value;
    expect(loadHistoryPage).toHaveBeenCalledWith({ beforeEntryId: "u4" });
    expect(messagesElement.querySelector('[data-entry-id="u0"]')?.textContent).toBe("ask 0");
    expect(messagesElement.querySelector(".earlier-messages")).toBeNull();
  });

  it("skips a second render when the message ids are unchanged", () => {
    const messagesElement = document.createElement("div");
    const clear = vi.fn(() => messagesElement.replaceChildren());
    const { renderHistory } = renderer(messagesElement, { clear });
    const messages = users(3);
    renderHistory(messages);
    renderHistory(messages.map((message) => ({ ...message })));
    expect(clear).toHaveBeenCalledOnce();
    expect(messagesElement.querySelectorAll(".message.user")).toHaveLength(3);
  });
});
