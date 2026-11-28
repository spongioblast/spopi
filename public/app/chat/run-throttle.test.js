// ABOUTME: Tests the 10s run refresh limit with fake timers.
// ABOUTME: Covers overlap, a trailing ask, and the final call at settle.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createRunThrottle } from "./run-throttle.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("createRunThrottle", () => {
  it("runs at most once per 10s while working, then the latest skipped ask", async () => {
    vi.useFakeTimers();
    /** @type {string[]} */
    const calls = [];
    const throttle = createRunThrottle();
    throttle.noteWorking();
    throttle.request(() => calls.push("a"));
    await Promise.resolve();
    throttle.request(() => calls.push("b"));
    throttle.request(() => calls.push("c"));
    expect(calls).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(calls).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual(["a", "c"]);
  });

  it("does not start a second call while the first is in flight", async () => {
    vi.useFakeTimers();
    /** @type {string[]} */
    const calls = [];
    /** @type {(value?: unknown) => void} */
    let release = () => {};
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const throttle = createRunThrottle();
    throttle.noteWorking();
    throttle.request(() => gate);
    throttle.request(() => calls.push("next"));
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toEqual([]);
    release();
    await gate;
    await Promise.resolve();
    expect(calls).toEqual(["next"]);
  });

  it("waits out the rest of the interval when an in-flight call finishes early", async () => {
    vi.useFakeTimers();
    /** @type {string[]} */
    const calls = [];
    /** @type {(value?: unknown) => void} */
    let release = () => {};
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const throttle = createRunThrottle();
    throttle.noteWorking();
    throttle.request(() => gate);
    throttle.request(() => calls.push("later"));
    await vi.advanceTimersByTimeAsync(1_000);
    release();
    await gate;
    await Promise.resolve();
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(calls).toEqual(["later"]);
  });

  it("runs one final call at settle even inside the interval", async () => {
    vi.useFakeTimers();
    /** @type {string[]} */
    const calls = [];
    const throttle = createRunThrottle();
    throttle.noteWorking();
    throttle.request(() => calls.push("a"));
    await Promise.resolve();
    throttle.settle(() => calls.push("final"));
    expect(calls).toEqual(["a", "final"]);
  });

  it("waits for the in-flight call, then runs the settle call once", async () => {
    vi.useFakeTimers();
    /** @type {string[]} */
    const calls = [];
    /** @type {(value?: unknown) => void} */
    let release = () => {};
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const throttle = createRunThrottle();
    throttle.noteWorking();
    throttle.request(() => {
      calls.push("busy");
      return gate;
    });
    throttle.settle(() => calls.push("final"));
    expect(calls).toEqual(["busy"]);
    release();
    await gate;
    await Promise.resolve();
    expect(calls).toEqual(["busy", "final"]);
  });
});
