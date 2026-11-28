// ABOUTME: Tests the banner shown when Pi exits mid-run.
// ABOUTME: Restart uses the same action as the not-responding notice.
import { describe, expect, it, vi } from "vitest";
import { mountPiExitBanner } from "./pi-exit-banner.js";

describe("mountPiExitBanner", () => {
  it("shows Pi stopped and restarts from its button", async () => {
    const inputArea = document.createElement("div");
    const onRestart = vi.fn(() => Promise.resolve());
    const t = (key) =>
      ({
        "chat.piExit.message": "Pi stopped.",
        "chat.piExit.restart": "Restart",
        "chat.piHung.restarting": "Restarting Pi…",
      })[key] ?? key;
    const banner = mountPiExitBanner(inputArea, { t, onRestart });
    const element = /** @type {HTMLElement} */ (inputArea.firstElementChild);
    expect(element.classList.contains("hidden")).toBe(true);

    banner.show("session-a");
    expect(element.classList.contains("hidden")).toBe(false);
    expect(element.textContent).toContain("Pi stopped.");
    expect(element.textContent).toContain("Restart");

    banner.sync("session-b");
    expect(element.classList.contains("hidden")).toBe(true);
    banner.sync("session-a");
    expect(element.classList.contains("hidden")).toBe(false);

    const restart = /** @type {HTMLButtonElement} */ (element.querySelector("button"));
    restart.click();
    expect(onRestart).toHaveBeenCalledOnce();
    expect(element.textContent).toContain("Restarting Pi…");
    expect(restart.disabled).toBe(true);
    await vi.waitFor(() => expect(restart.disabled).toBe(false));
    banner.hide();
    expect(element.classList.contains("hidden")).toBe(true);
    banner.sync("session-a");
    expect(element.classList.contains("hidden")).toBe(true);
  });
});
