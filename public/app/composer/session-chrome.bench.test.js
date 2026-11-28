// ABOUTME: Times paintSessionChrome on a working-turn DOM, the per-token path.
// ABOUTME: The median decides whether identical paints can be skipped.

import { afterEach, describe, expect, it, vi } from "vitest";
import { registerRetryBanner } from "../chat/retry-banner.js";
import { registerStatusFooter } from "../shell/status-footer.js";
import { paintSessionChrome } from "./session-chrome.js";

describe("paintSessionChrome cost", () => {
  /** @type {Array<() => void>} */
  let stop = [];

  afterEach(() => {
    for (const fn of stop) fn();
    stop = [];
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
    delete document.body.dataset.centerMode;
  });

  it("measures a working turn whose fields do not change", () => {
    document.body.innerHTML = `
      <header class="session-header">
        <span id="workspace-indicator">demo</span>
        <span id="git-branch-indicator">main</span>
      </header>
      <div id="sidebar">
        <button id="new-session-btn" type="button"></button>
        <button id="open-folder-btn" type="button"></button>
      </div>
      <div id="pane-center">
        <div id="file-preview-panel" class="collapsed"></div>
        <div id="spopi-home"></div>
      </div>
      <div id="retry-banner"></div>
      <div id="status-footer"></div>
      <button id="guard-chip" type="button"></button>
    `;
    const banner = document.getElementById("retry-banner");
    const footer = document.getElementById("status-footer");
    if (!(banner instanceof HTMLElement) || !(footer instanceof HTMLElement)) {
      throw new Error("bench DOM missing");
    }
    stop.push(registerRetryBanner(banner, (key) => key));
    const unregisterFooter = registerStatusFooter(footer);
    if (unregisterFooter) stop.push(unregisterFooter);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false })),
    );
    const state = {
      status: { phase: "working", running: true, keys: { "pi-permission-system": "ask" } },
      session: { title: "Stream" },
      transcript: { turns: [{ files: [] }] },
    };
    paintSessionChrome(state);
    const home = document.getElementById("spopi-home");
    const painted = home?.firstChild ?? null;
    const samples = [];
    for (let i = 0; i < 40; i += 1) {
      const started = performance.now();
      paintSessionChrome(state);
      samples.push(performance.now() - started);
    }
    samples.sort((a, b) => a - b);
    const median = samples[Math.floor(samples.length / 2)] ?? 0;
    // An unchanged working turn used to rebuild the center on every token.
    // That measured about 1.0 ms in jsdom; skipping it stays under 1 ms.
    expect(median).toBeLessThan(1);
    expect(home?.firstChild).toBe(painted);
    expect(home?.dataset.mode).toBe("work");
    paintSessionChrome({ ...state, session: { title: "After" } });
    expect(document.getElementById("header-breadcrumb")?.textContent).toContain("After");
  });
});
