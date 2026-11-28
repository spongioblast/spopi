// ABOUTME: Tests the live strip clock, Checking label, and retry countdown.
// ABOUTME: The timer is injected so a second of elapsed time does not wait on the wall clock.
import { describe, expect, it, vi } from "vitest";
import { mountLiveStrip } from "./live-strip.js";

const t = (key, params = {}) => {
  const text = {
    "chat.steer": "Steer",
    "chat.stop": "Stop",
    "chat.live.checking": "Checking…",
    "chat.live.elapsedSeconds": "{seconds}s",
    "chat.live.elapsedMinutes": "{minutes}m {seconds}s",
    "chat.live.retrying": "Retrying ({attempt}/{max})",
    "chat.live.retryIn": "Retrying ({attempt}/{max}) in {seconds}s",
  }[key];
  return String(text ?? key).replace(/\{(\w+)\}/g, (_match, name) =>
    params[name] != null ? String(params[name]) : "",
  );
};

function mount() {
  const inputArea = document.createElement("div");
  /** @type {(() => void) | null} */
  let tick = null;
  let now = 10_000;
  const live = mountLiveStrip(inputArea, {
    t,
    now: () => now,
    schedule: (fn) => {
      tick = fn;
      return 1;
    },
    clear: () => {
      tick = null;
    },
  });
  if (!live) throw new Error("strip missing");
  return {
    live,
    inputArea,
    tick: () => tick?.(),
    setNow(value) {
      now = value;
    },
  };
}

describe("mountLiveStrip", () => {
  it("counts elapsed time from the run start and stops on hide", () => {
    const strip = mount();
    strip.live.begin(10_000);
    strip.live.show("Reading app.js");
    expect(strip.inputArea.querySelector(".live-text")?.textContent).toBe("Reading app.js");
    expect(strip.inputArea.querySelector(".live-elapsed")?.textContent).toBe("0s");
    strip.setNow(12_400);
    strip.tick();
    expect(strip.inputArea.querySelector(".live-elapsed")?.textContent).toBe("2s");
    strip.live.hide();
    expect(strip.inputArea.querySelector(".live-strip")?.hidden).toBe(true);
    strip.setNow(20_000);
    strip.tick();
    expect(strip.inputArea.querySelector(".live-elapsed")?.textContent).toBe("");
  });

  it("shows Checking… without resetting the clock", () => {
    const strip = mount();
    strip.live.begin(8_000);
    strip.setNow(11_000);
    strip.live.checking();
    expect(strip.inputArea.querySelector(".live-text")?.textContent).toBe("Checking…");
    expect(strip.inputArea.querySelector(".live-elapsed")?.textContent).toBe("3s");
  });

  it("counts down a retry delay", () => {
    const strip = mount();
    strip.live.begin(10_000);
    strip.live.retrying({ attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: "overloaded" });
    expect(strip.inputArea.querySelector(".live-text")?.textContent).toBe("Retrying (1/3) in 2s");
    strip.setNow(11_100);
    strip.tick();
    expect(strip.inputArea.querySelector(".live-text")?.textContent).toBe("Retrying (1/3) in 1s");
  });

  it("keeps a historical start when the run was already going", () => {
    const onSteer = vi.fn();
    const inputArea = document.createElement("div");
    const live = mountLiveStrip(inputArea, { t, onSteer, now: () => 50_000 });
    live?.begin(20_000);
    live?.show("Working");
    expect(inputArea.querySelector(".live-elapsed")?.textContent).toBe("30s");
    inputArea.querySelector("button")?.dispatchEvent(new MouseEvent("click"));
    expect(onSteer).toHaveBeenCalledOnce();
    live?.hide();
  });
});
