// ABOUTME: Tests the live-strip clock, verify label, and retry countdown.
// ABOUTME: Pi's snapshot has no run start, so the last user message time is used.
import { describe, expect, it } from "vitest";
import {
  formatElapsed,
  formatRetry,
  runClockFromSnapshot,
  VERIFY_STATUS_KEY,
  verifyRunning,
} from "./live-clock.js";

const t = (key, params = {}) => {
  const text = {
    "chat.live.elapsedSeconds": "{seconds}s",
    "chat.live.elapsedMinutes": "{minutes}m {seconds}s",
    "chat.live.retrying": "Retrying ({attempt}/{max})",
    "chat.live.retryIn": "Retrying ({attempt}/{max}) in {seconds}s",
  }[key];
  return String(text ?? key).replace(/\{(\w+)\}/g, (_match, name) =>
    params[name] != null ? String(params[name]) : "",
  );
};

describe("formatElapsed", () => {
  it("counts whole seconds and minutes", () => {
    expect(formatElapsed(0, t)).toBe("0s");
    expect(formatElapsed(1500, t)).toBe("1s");
    expect(formatElapsed(61_000, t)).toBe("1m 01s");
  });
});

describe("verifyRunning", () => {
  it("is true only while the verify gate's check is in progress", () => {
    expect(VERIFY_STATUS_KEY).toBe("spopi-verify");
    expect(verifyRunning("check: bun test")).toBe(true);
    expect(verifyRunning("check: passed")).toBe(false);
    expect(verifyRunning("check: failed")).toBe(false);
    expect(verifyRunning("check: could not run")).toBe(false);
    expect(verifyRunning("check: failed outside this change")).toBe(false);
    expect(verifyRunning("check: failed, repair 1/2")).toBe(false);
    expect(verifyRunning("")).toBe(false);
  });
});

describe("formatRetry", () => {
  it("counts down delayMs and omits the countdown when there is no delay", () => {
    expect(formatRetry({ attempt: 1, maxAttempts: 3, until: 5_000 }, 3_200, t)).toBe(
      "Retrying (1/3) in 2s",
    );
    expect(formatRetry({ attempt: 2, maxAttempts: 3, until: null }, 0, t)).toBe("Retrying (2/3)");
  });
});

describe("runClockFromSnapshot", () => {
  const now = 1_700_000_000_000;

  it("uses the last user message time when the session is still running", () => {
    const clock = runClockFromSnapshot(
      {
        state: {
          lifecycle: "working",
          pi: { isStreaming: true },
          messages: [
            { role: "user", timestamp: now - 40_000 },
            { role: "assistant", timestamp: now - 39_000 },
            { role: "user", timestamp: now - 12_000 },
          ],
        },
      },
      now,
    );
    expect(clock).toEqual({ running: true, startedAt: now - 12_000 });
  });

  it("stays running during the verify gap, when streaming has stopped but the host has not settled", () => {
    const clock = runClockFromSnapshot(
      {
        state: {
          lifecycle: "working",
          pi: { isStreaming: false },
          messages: [{ role: "user", timestamp: now - 8_000 }],
        },
      },
      now,
    );
    expect(clock).toEqual({ running: true, startedAt: now - 8_000 });
  });

  it("has no start time when the snapshot does not carry one", () => {
    expect(
      runClockFromSnapshot(
        { state: { pi: { isStreaming: true }, messages: [{ role: "user" }] } },
        now,
      ),
    ).toEqual({ running: true, startedAt: null });
    expect(
      runClockFromSnapshot({ state: { pi: { isStreaming: false }, lifecycle: "idle" } }, now),
    ).toEqual({
      running: false,
      startedAt: null,
    });
  });
});
