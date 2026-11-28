// ABOUTME: Tests the preview Diff button: it opens Review and does not change the tab mode.
// ABOUTME: The module under test is file-preview-toolbar.js.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { createI18n } from "../i18n/i18n.js";
import { mountFilePreviewToolbar, renderFilePreviewToolbar } from "./file-preview-toolbar.js";

/**
 * @param {string} text
 */
function utf8Base64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary);
}

describe("file preview Diff button", () => {
  /** @type {HTMLButtonElement} */
  let diff;
  /** @type {HTMLElement} */
  let status;
  /** @type {{ filePath: string, mode: string, content: string, isBinary: boolean, dirty: boolean, loading: boolean, saving: boolean, conflict: boolean, saveError: null, lossy: boolean }} */
  let tab;

  beforeEach(async () => {
    document.body.replaceChildren();
    global.fetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: async () => ({
          files: {
            preview: {
              diff: "Diff",
              noDiff: "No git diff for this file",
              saved: "Saved",
              preview: "Preview",
              edit: "Edit",
            },
          },
        }),
      }),
    );
    await createI18n();
    diff = document.createElement("button");
    status = document.createElement("span");
    tab = {
      filePath: "D:\\proj\\src\\ä.js",
      mode: "edit",
      content: "let n = 1;\n",
      isBinary: false,
      dirty: false,
      loading: false,
      saving: false,
      conflict: false,
      saveError: null,
      lossy: false,
    };
  });

  /**
   * @param {Partial<{ workspaceRoot: string }>} [extra]
   */
  function mount(extra = {}) {
    const listeners = [];
    const panel = {
      controls: { diff, status },
      state: { getActiveTab: () => tab },
      workspaceRoot: "D:\\proj",
      toolbarOpen: true,
      transientStatus: "",
      wrapLines: false,
      autoSaveEnabled: false,
      autoSaveTimers: new Map(),
      ...extra,
      /** @param {EventTarget | null | undefined} target @param {string} eventName @param {EventListener} listener */
      _listen(target, eventName, listener) {
        if (!target) return;
        target.addEventListener(eventName, listener);
        listeners.push(() => target.removeEventListener(eventName, listener));
      },
      _renderToolbar() {
        renderFilePreviewToolbar(/** @type {never} */ (panel));
      },
      _savePreferences() {},
      _clearAutoSave() {},
      _scheduleAutoSave() {},
    };
    mountFilePreviewToolbar(/** @type {never} */ (panel));
    return {
      panel,
      destroy() {
        for (const remove of listeners) remove();
      },
    };
  }

  test("sends the file's uncommitted diff to Review and does not change the tab mode", () => {
    /** @type {unknown[]} */
    const opened = [];
    const onOpen = (/** @type {Event} */ event) => {
      opened.push(/** @type {CustomEvent} */ (event).detail);
    };
    document.addEventListener("spopi-review-git-file", onOpen);
    const mounted = mount();
    expect(diff.disabled).toBe(false);
    expect(diff.getAttribute("aria-pressed")).toBeNull();
    diff.click();
    document.removeEventListener("spopi-review-git-file", onOpen);
    mounted.destroy();
    expect(tab.mode).toBe("edit");
    expect(opened).toEqual([
      {
        path: "src/ä.js",
        group: "head",
        pathBytesBase64: utf8Base64("src/ä.js"),
      },
    ]);
    expect(opened[0]).not.toMatchObject({ pathBytesBase64: btoa("src/ä.js") });
  });

  test("stays enabled for a text file before the Git tab has loaded", () => {
    const opened = [];
    const onOpen = (/** @type {Event} */ event) => {
      opened.push(/** @type {CustomEvent} */ (event).detail);
    };
    document.addEventListener("spopi-review-git-file", onOpen);
    const mounted = mount();
    expect(diff.disabled).toBe(false);
    diff.click();
    document.removeEventListener("spopi-review-git-file", onOpen);
    mounted.destroy();
    expect(opened).toEqual([
      {
        path: "src/ä.js",
        group: "head",
        pathBytesBase64: utf8Base64("src/ä.js"),
      },
    ]);
  });

  test("shows the no-diff notice beside the button and does not require a mode change", () => {
    const mounted = mount();
    document.dispatchEvent(
      new CustomEvent("spopi-preview-no-diff", { detail: { path: "src/ä.js" } }),
    );
    expect(status.textContent).toMatch(/No git diff for this file|files\.preview\.noDiff/);
    expect(diff.title).toMatch(/No git diff for this file|files\.preview\.noDiff/);
    expect(tab.mode).toBe("edit");
    mounted.destroy();
  });
});
