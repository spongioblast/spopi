// ABOUTME: Tests the Retry button on the last assistant reply.
// ABOUTME: It is shown only while idle and forks from the last user message.
import { beforeEach, describe, expect, it } from "vitest";
import { setMessageActionDispatch } from "./message-actions.js";
import { mountRetryReply, retrySource, sessionIdle } from "./retry-reply.js";

describe("retrySource", () => {
  it("uses the last user message before the last assistant reply that has text", () => {
    expect(
      retrySource([
        { role: "user", entryId: "u1", content: "first" },
        { role: "assistant", content: [{ type: "text", text: "old" }] },
        { role: "user", entryId: "u2", content: "again" },
        { role: "assistant", content: [{ type: "thinking", thinking: "…" }] },
        { role: "assistant", content: [{ type: "text", text: "done" }] },
      ]),
    ).toEqual({ entryId: "u2", text: "again", userIndex: 1 });
    expect(retrySource([{ role: "assistant", content: "only" }])).toBeNull();
  });
});

describe("mountRetryReply", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("shows Retry in a fork on the last reply only while idle", async () => {
    const messagesElement = document.createElement("div");
    messagesElement.innerHTML = `
      <div class="message user"></div>
      <div class="message assistant"><div class="message-footer"></div></div>`;
    /** @type {{ status: { running: boolean, phase: string }, transcript: { messages: object[] } }} */
    const state = {
      status: { running: false, phase: "idle" },
      transcript: {
        messages: [
          { role: "user", entryId: "u1", content: "fix the test" },
          { role: "assistant", content: "done" },
        ],
      },
    };
    /** @type {((state: unknown) => void) | null} */
    let listener = null;
    const seen = [];
    setMessageActionDispatch((action) => {
      seen.push(action);
    });
    mountRetryReply({
      messagesElement,
      getState: () => state,
      subscribe: (fn) => {
        listener = fn;
        return () => {};
      },
      t: () => "Retry in a fork",
    });
    await Promise.resolve();
    const button = messagesElement.querySelector(".message-retry-btn");
    expect(button?.textContent).toContain("Retry in a fork");
    expect(messagesElement.querySelectorAll(".message-retry-btn")).toHaveLength(1);
    button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(seen[0]).toMatchObject({ type: "message.retry", entryId: "u1", text: "fix the test" });

    state.status.running = true;
    state.status.phase = "working";
    expect(sessionIdle(state)).toBe(false);
    listener?.(state);
    await Promise.resolve();
    expect(messagesElement.querySelector(".message-retry-btn")).toBeNull();
  });
});
