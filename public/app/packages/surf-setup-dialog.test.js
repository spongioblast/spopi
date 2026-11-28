// ABOUTME: Tests the Set up Surf dialog.
// ABOUTME: Covers open paths, the three step states, and a missing Node.js.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "../i18n/i18n.js";
import { createWorkbenchPackages } from "../shell/workbench-packages.js";
import {
  GUIDED_SETUP_EVENT,
  mountGuidedSetupListener,
  openSurfSetupDialog,
} from "./surf-setup-dialog.js";

const enMessages = JSON.parse(readFileSync(join(process.cwd(), "public/locales/en.json"), "utf8"));
const ID = "eephfmagafmglkahpommaflgnepcaijl";

beforeEach(async () => {
  globalThis.fetch = vi.fn(async (input) => {
    if (String(input).includes("/locales/en.json")) {
      return new Response(JSON.stringify(enMessages));
    }
    return new Response("{}", { status: 404 });
  });
  await createI18n();
  document.body.innerHTML = `<div id="dialog-container"></div><div id="extensions-recommended-host"></div>`;
});

/**
 * @param {{ connected?: boolean, npm?: string }} [options]
 */
function controlFor({ connected = false, npm = "ok" } = {}) {
  let registered = connected;
  const browsers = [
    { id: "chrome", name: "Google Chrome", snap: true },
    { id: "edge", name: "Microsoft Edge", snap: false },
  ];
  return {
    browsers,
    control: {
      surfStatus: vi.fn(async ({ test = false } = {}) => ({
        installed: true,
        extensionId: registered ? ID : "",
        browsers,
        snap: true,
        test: test ? { ok: false, detail: "browser closed" } : null,
      })),
      surfExtensionPath: vi.fn(async () => "C:/surf/extension"),
      surfConnect: vi.fn(async () => {
        registered = true;
        return { ok: true, lines: [] };
      }),
      openBrowserExtensions: vi.fn(async () => true),
      checkDependencies: vi.fn(async () => ({ npm: { state: npm } })),
    },
  };
}

describe("Set up Surf dialog", () => {
  it("shows each step's own state and says when Node is missing", async () => {
    const { control } = controlFor({ npm: "missing" });
    const dialog = openSurfSetupDialog({ control });
    await dialog.ready;
    const root = /** @type {HTMLElement} */ (dialog.element);
    expect(root.querySelector(".pkg-setup-node")?.hidden).toBe(false);
    expect(root.querySelector(".pkg-setup-node")?.textContent).toContain("Node.js");
    expect(root.querySelector('[data-step="load"]')?.dataset.state).toBe("ready");
    expect(root.textContent).toContain("Snap");
    expect(root.querySelector('[data-step="connect"]')?.dataset.state).toBe("needed");
    expect(root.querySelector('[data-step="test"]')?.dataset.state).toBe("idle");

    const input = /** @type {HTMLInputElement} */ (root.querySelector("input"));
    input.value = "abc";
    [...root.querySelectorAll("button")]
      .find((button) => button.textContent === "Connect")
      ?.click();
    expect(control.surfConnect).not.toHaveBeenCalled();
    expect(root.textContent).toContain("32 letters");

    input.value = ID;
    [...root.querySelectorAll("button")]
      .find((button) => button.textContent === "Connect")
      ?.click();
    await vi.waitFor(() =>
      expect(root.querySelector('[data-step="connect"]')?.dataset.state).toBe("done"),
    );
    expect(control.surfConnect).toHaveBeenCalledWith(ID, "chrome");
    expect(root.textContent).toContain(ID);

    [...root.querySelectorAll("button")].find((button) => button.textContent === "Test")?.click();
    await vi.waitFor(() =>
      expect(root.querySelector('[data-step="test"]')?.dataset.state).toBe("failed"),
    );
    expect(root.textContent).toContain("browser closed");
    dialog.close();
  });

  it("shows Testing while the probe runs and always ends with an answer", async () => {
    const { control } = controlFor({ connected: true });
    /** @type {(value: unknown) => void} */
    let answer = () => {};
    control.surfStatus.mockImplementationOnce(async () => ({ installed: true }));
    control.surfStatus.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const dialog = openSurfSetupDialog({ control });
    await dialog.ready;
    const root = /** @type {HTMLElement} */ (dialog.element);
    const testButton = () =>
      /** @type {HTMLButtonElement} */ (
        [...root.querySelectorAll("button")].find((button) => button.textContent === "Test")
      );
    testButton().click();
    expect(root.querySelector('[data-step="test"]')?.dataset.state).toBe("busy");
    expect(root.textContent).toContain("Testing…");
    expect(testButton().disabled).toBe(true);
    answer({
      installed: true,
      test: { ok: false, detail: "Error: Socket not found.", reason: "browser_closed" },
    });
    await vi.waitFor(() =>
      expect(root.querySelector('[data-step="test"]')?.dataset.state).toBe("failed"),
    );
    expect(root.textContent).toContain("could not reach the browser");

    control.surfStatus.mockImplementationOnce(async () => {
      throw new Error("host went away");
    });
    testButton().click();
    await vi.waitFor(() => expect(root.textContent).toContain("host went away"));
    expect(testButton().disabled).toBe(false);
    dialog.close();
  });

  it("opens after an install and from the Recommended Set up button", async () => {
    const opened = [];
    document.addEventListener(GUIDED_SETUP_EVENT, (event) => {
      opened.push(/** @type {CustomEvent} */ (event).detail.source);
    });
    const panel = createWorkbenchPackages({
      packages: () => [],
      installPackage: async () => {},
      onDismissFirstRun: () => {},
    });
    panel.remount();
    document
      .querySelector('[data-package="surf-cli"] button')
      ?.dispatchEvent(new MouseEvent("click"));
    await vi.waitFor(() => expect(opened).toEqual(["npm:surf-cli"]));

    opened.length = 0;
    panel.remount();
    document
      .querySelector('[data-package="pi-web-access"] button')
      ?.dispatchEvent(new MouseEvent("click"));
    await vi.waitFor(() => expect(opened).toEqual([]));

    const installed = createWorkbenchPackages({
      packages: () => [{ packageName: "surf-cli", source: "npm:surf-cli" }],
      installPackage: async () => {},
      onDismissFirstRun: () => {},
    });
    installed.remount();
    [...(document.querySelector('[data-package="surf-cli"]')?.querySelectorAll("button") || [])]
      .find((button) => button.textContent === "Set up")
      ?.click();
    expect(opened).toEqual(["npm:surf-cli"]);
  });

  it("opens the dialog when a guided install is reported", async () => {
    const { control } = controlFor();
    mountGuidedSetupListener({ control });
    document.dispatchEvent(
      new CustomEvent(GUIDED_SETUP_EVENT, { detail: { source: "npm:pi-web-access" } }),
    );
    expect(document.querySelector(".pkg-setup-dialog")).toBeNull();
    document.dispatchEvent(
      new CustomEvent(GUIDED_SETUP_EVENT, { detail: { source: "npm:surf-cli" } }),
    );
    await vi.waitFor(() => expect(document.querySelector(".pkg-setup-dialog")).toBeTruthy());
  });
});
