// ABOUTME: Tests the local follow-up hold that waits for the current run to settle.
// ABOUTME: Covers public/app/chat/follow-up-hold.js.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  drainHeldFollowUps,
  heldFollowUps,
  holdFollowUp,
  loadPersistedFollowUps,
  moveHeldFollowUp,
  removeHeldFollowUp,
  restoreFollowUp,
  takeHeldFollowUpAt,
  takeNextFollowUp,
} from "./follow-up-hold.js";
import { sendQueuedNow } from "./mount-history.js";

const STORAGE_KEY = "spopi.heldFollowUps.v1";

describe("follow-up hold", () => {
  it("keeps follow-ups per session and releases one at a time", () => {
    holdFollowUp("s1", "first");
    holdFollowUp("s1", "second");
    holdFollowUp("s2", "other");

    expect(heldFollowUps("s1")).toEqual(["first", "second"]);
    expect(takeNextFollowUp("s1")?.message).toBe("first");
    expect(heldFollowUps("s1")).toEqual(["second"]);
    expect(heldFollowUps("s2")).toEqual(["other"]);
  });

  it("carries images on delivery but not in the display list", () => {
    holdFollowUp("s-img", "look", [{ data: "a" }]);
    expect(heldFollowUps("s-img")).toEqual(["look"]);
    const taken = takeNextFollowUp("s-img");
    expect(taken?.message).toBe("look");
    expect(taken?.images).toEqual([{ data: "a" }]);
  });

  it("drains every held message for a stopped run", () => {
    holdFollowUp("s-drain", "one");
    holdFollowUp("s-drain", "two");
    expect(drainHeldFollowUps("s-drain").map((entry) => entry.message)).toEqual(["one", "two"]);
    expect(heldFollowUps("s-drain")).toEqual([]);
  });

  it("removes and reorders only the held tail, after Pi's own follow-ups", () => {
    holdFollowUp("s3", "held-a");
    holdFollowUp("s3", "held-b");

    expect(removeHeldFollowUp("s3", 0, 1, "held-a")).toBe(false);
    expect(removeHeldFollowUp("s3", 1, 1, "held-a")).toBe(true);
    expect(heldFollowUps("s3")).toEqual(["held-b"]);

    holdFollowUp("s3", "held-c");
    expect(moveHeldFollowUp("s3", 2, 1, 1, "held-c")).toBe(true);
    expect(heldFollowUps("s3")).toEqual(["held-c", "held-b"]);
  });

  it("restores a failed send at the front", () => {
    holdFollowUp("s4", "later");
    restoreFollowUp("s4", { message: "now" });
    expect(takeNextFollowUp("s4")?.message).toBe("now");
  });

  it("takes one held row by its local index, images included", () => {
    holdFollowUp("s-take", "first");
    holdFollowUp("s-take", "second", [{ data: "pic" }]);
    expect(takeHeldFollowUpAt("s-take", 0, "second")).toBeUndefined();
    const taken = takeHeldFollowUpAt("s-take", 1, "second");
    expect(taken).toEqual({ message: "second", images: [{ data: "pic" }] });
    expect(heldFollowUps("s-take")).toEqual(["first"]);
  });

  it("writes the held queue to sessionStorage and restores it without releasing a row", () => {
    holdFollowUp("s-reload", "keep", [{ data: "a" }]);
    holdFollowUp("s-reload", "next");
    const saved = sessionStorage.getItem(STORAGE_KEY);
    expect(saved).toContain("keep");
    drainHeldFollowUps("s-reload");
    expect(heldFollowUps("s-reload")).toEqual([]);
    sessionStorage.setItem(STORAGE_KEY, saved ?? "");
    loadPersistedFollowUps();
    expect(heldFollowUps("s-reload")).toEqual(["keep", "next"]);
    expect(takeNextFollowUp("s-reload")?.images).toEqual([{ data: "a" }]);
  });

  it("stores the queue without images when sessionStorage rejects the full payload", () => {
    const saved = new Map();
    vi.stubGlobal("sessionStorage", {
      getItem: (key) => (saved.has(key) ? saved.get(key) : null),
      setItem: (key, value) => {
        const text = String(value);
        if (text.includes("huge")) throw new DOMException("quota", "QuotaExceededError");
        saved.set(key, text);
      },
      removeItem: (key) => saved.delete(key),
      clear: () => saved.clear(),
    });
    try {
      holdFollowUp("s-quota", "pic", [{ data: "huge" }]);
      const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "{}");
      expect(stored["s-quota"]).toEqual([{ message: "pic" }]);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(takeNextFollowUp("s-quota")?.images).toEqual([{ data: "huge" }]);
  });

  it("sends a restored row with Send now while Pi is idle", async () => {
    holdFollowUp("s-idle", "after reload", [{ data: "img" }]);
    /** @type {Array<{ type?: string, message?: string, images?: unknown[] }>} */
    const sent = [];
    const runtime = {
      request: async (/** @type {{ type?: string }} */ command) => {
        sent.push(command);
        if (command.type === "clear_queue") return { data: { steering: [], followUp: [] } };
        if (command.type === "get_state") return { data: { isStreaming: false } };
        return { success: true };
      },
    };
    await sendQueuedNow(runtime, () => ({ sessionId: "s-idle" }), {
      kind: "follow_up",
      index: 0,
      message: "after reload",
    });
    expect(sent.find((command) => command.type === "prompt")).toMatchObject({
      type: "prompt",
      message: "after reload",
      images: [{ data: "img" }],
    });
    expect(heldFollowUps("s-idle")).toEqual([]);
  });
});

afterEach(() => {
  drainHeldFollowUps("s-take");
  drainHeldFollowUps("s-reload");
  drainHeldFollowUps("s-quota");
  drainHeldFollowUps("s-idle");
});
