// ABOUTME: Tests the window close guard.
// ABOUTME: A fake __TAURI__ stands in for the host commands and the close event.

import { afterEach, describe, expect, test, vi } from "vitest";
import { confirmBeforeRestart, confirmPageLeave, mountCloseGuard } from "./close-guard.js";

const CLOSE_EVENT = "spopi-close-requested";

/**
 * @param {{ dirty?: boolean, stayDirty?: boolean }} [options]
 */
function filePanel({ dirty = false, stayDirty = false } = {}) {
  let tabs = [{ id: "file:a.txt", fileName: "a.txt", dirty }];
  /** @type {Set<() => void>} */
  const listeners = new Set();
  return {
    activeDialogCancel: /** @type {(() => void) | null} */ (null),
    state: {
      getTabs: () => tabs,
      /** @param {() => void} fn */
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
    getCloseRisk() {
      return {
        dirtyFiles: tabs
          .filter((tab) => tab.dirty)
          .map((tab) => ({ id: tab.id, name: tab.fileName })),
      };
    },
    /** @param {string} decision */
    settleCloseRisk: vi.fn(async (decision) => {
      if (decision === "discard" || (decision === "save" && !stayDirty)) {
        tabs = tabs.map((tab) => ({ ...tab, dirty: false }));
      }
      for (const listener of listeners) listener();
    }),
  };
}

/**
 * @param {Array<{ terminalId: string, label: string, status: string }>} [tabs]
 */
function terminalPanel(tabs = []) {
  /** @type {Set<() => void>} */
  const listeners = new Set();
  return {
    tabs,
    getCloseRisk() {
      const live = this.tabs.filter((tab) => tab.busy === true);
      return {
        terminalTabs: live.map((tab) => ({ terminalId: tab.terminalId, label: tab.label })),
      };
    },
    settleCloseRisk: vi.fn(async () => {}),
    /** @param {() => void} fn */
    subscribeCloseRisk(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** @param {typeof tabs} next */
    setTabs(next) {
      this.tabs = next;
      for (const listener of listeners) listener();
    },
  };
}

function installTauri() {
  /** @type {Map<string, (event: { payload?: unknown }) => void>} */
  const listeners = new Map();
  const invoke = vi.fn(async (cmd) => cmd === "confirm_other_windows_close");
  globalThis.__TAURI__ = {
    core: { invoke },
    event: {
      /** @param {string} name @param {(event: { payload?: unknown }) => void} handler */
      listen: async (name, handler) => {
        listeners.set(name, handler);
        return () => listeners.delete(name);
      },
    },
  };
  return {
    invoke,
    /** @param {string} name */
    emit(name) {
      listeners.get(name)?.({ payload: {} });
    },
  };
}

/** @param {string} label */
async function clickChoice(label) {
  await vi.waitFor(() => {
    const match = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === label,
    );
    expect(match).toBeTruthy();
  });
  const button = [...document.querySelectorAll("button")].find(
    (node) => node.textContent === label,
  );
  button?.click();
}

describe("mountCloseGuard", () => {
  /** @type {ReturnType<typeof mountCloseGuard> | null} */
  let guard = null;

  afterEach(() => {
    guard?.destroy();
    guard = null;
    document.body.replaceChildren();
    Reflect.deleteProperty(globalThis, "__TAURI__");
  });

  test("reports dirty files and a busy terminal to the host", async () => {
    const tauri = installTauri();
    const files = filePanel({ dirty: true });
    const terminal = terminalPanel();
    guard = mountCloseGuard({ filePanel: files, terminalPanel: terminal });
    await vi.waitFor(() =>
      expect(tauri.invoke).toHaveBeenCalledWith("set_close_risk", {
        dirtyFiles: 1,
        busyTerminals: 0,
      }),
    );

    terminal.setTabs([{ terminalId: "t1", label: "shell", status: "running", busy: true }]);
    await vi.waitFor(() =>
      expect(tauri.invoke).toHaveBeenCalledWith("set_close_risk", {
        dirtyFiles: 1,
        busyTerminals: 1,
      }),
    );
  });

  test("save settles both panels and closes; cancel keeps the window", async () => {
    const tauri = installTauri();
    const files = filePanel({ dirty: true });
    const terminal = terminalPanel([
      { terminalId: "t1", label: "shell", status: "running", busy: true },
    ]);
    guard = mountCloseGuard({ filePanel: files, terminalPanel: terminal });
    await vi.waitFor(() =>
      expect(tauri.invoke).toHaveBeenCalledWith("set_close_risk", expect.any(Object)),
    );

    tauri.emit(CLOSE_EVENT);
    await clickChoice("files.unsaved.cancel");
    await vi.waitFor(() => expect(tauri.invoke).toHaveBeenCalledWith("cancel_close_request"));
    expect(tauri.invoke).not.toHaveBeenCalledWith("close_window_confirmed");
    expect(files.settleCloseRisk).not.toHaveBeenCalled();

    tauri.emit(CLOSE_EVENT);
    await clickChoice("files.unsaved.save");
    await vi.waitFor(() => expect(tauri.invoke).toHaveBeenCalledWith("close_window_confirmed"));
    expect(files.settleCloseRisk).toHaveBeenCalledWith("save");
    expect(terminal.settleCloseRisk).toHaveBeenCalledWith("save");
  });

  test("discard closes, and a failed save does not", async () => {
    const tauri = installTauri();
    const files = filePanel({ dirty: true, stayDirty: true });
    const terminal = terminalPanel();
    guard = mountCloseGuard({ filePanel: files, terminalPanel: terminal });
    await vi.waitFor(() => expect(tauri.invoke).toHaveBeenCalled());

    tauri.emit(CLOSE_EVENT);
    await clickChoice("files.unsaved.save");
    await vi.waitFor(() => expect(tauri.invoke).toHaveBeenCalledWith("cancel_close_request"));
    expect(tauri.invoke).not.toHaveBeenCalledWith("close_window_confirmed");

    files.stayDirty = false;
    files.settleCloseRisk.mockImplementation(async (decision) => {
      if (decision === "discard") {
        files.getCloseRisk = () => ({ dirtyFiles: [] });
        files.state.getTabs = () => [{ id: "file:a.txt", fileName: "a.txt", dirty: false }];
      }
    });
    tauri.emit(CLOSE_EVENT);
    await clickChoice("files.unsaved.discard");
    await vi.waitFor(() => expect(tauri.invoke).toHaveBeenCalledWith("close_window_confirmed"));
    expect(terminal.settleCloseRisk).toHaveBeenCalledWith("discard");
  });

  test("beforeunload asks only for a dirty file or a terminal with a running command", () => {
    const files = filePanel({ dirty: true });
    guard = mountCloseGuard({ filePanel: files, terminalPanel: terminalPanel() });
    const dirtyUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);

    guard.destroy();
    guard = mountCloseGuard({
      filePanel: filePanel(),
      terminalPanel: terminalPanel([
        { terminalId: "t1", label: "shell", status: "running", busy: true },
      ]),
    });
    const terminalUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(terminalUnload);
    expect(terminalUnload.defaultPrevented).toBe(true);

    guard.destroy();
    guard = mountCloseGuard({
      filePanel: filePanel(),
      terminalPanel: terminalPanel([
        { terminalId: "t1", label: "shell", status: "running", busy: false },
        { terminalId: "t2", label: "shell", status: "creating" },
      ]),
    });
    const idleUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(idleUnload);
    expect(idleUnload.defaultPrevented).toBe(false);

    guard.destroy();
    guard = mountCloseGuard({ filePanel: filePanel(), terminalPanel: terminalPanel() });
    const cleanUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(cleanUnload);
    expect(cleanUnload.defaultPrevented).toBe(false);
  });

  test("a running command asks to close anyway, and an idle shell does not ask", async () => {
    const tauri = installTauri();
    const terminal = terminalPanel([
      { terminalId: "idle", label: "zsh", status: "running", busy: false },
    ]);
    guard = mountCloseGuard({ filePanel: filePanel(), terminalPanel: terminal });
    await vi.waitFor(() =>
      expect(tauri.invoke).toHaveBeenCalledWith("set_close_risk", {
        dirtyFiles: 0,
        busyTerminals: 0,
      }),
    );

    tauri.emit(CLOSE_EVENT);
    await vi.waitFor(() => expect(tauri.invoke).toHaveBeenCalledWith("close_window_confirmed"));
    expect(document.querySelector(".file-preview-dialog")).toBeNull();

    guard.destroy();
    tauri.invoke.mockClear();
    const busy = terminalPanel([{ terminalId: "t1", label: "zsh", status: "running", busy: true }]);
    guard = mountCloseGuard({ filePanel: filePanel(), terminalPanel: busy });
    await vi.waitFor(() =>
      expect(tauri.invoke).toHaveBeenCalledWith("set_close_risk", {
        dirtyFiles: 0,
        busyTerminals: 1,
      }),
    );
    tauri.emit(CLOSE_EVENT);
    await vi.waitFor(() => {
      expect(document.querySelector(".file-preview-dialog h3")?.textContent).toBe(
        "shell.stopCommandTitle",
      );
    });
    expect(document.querySelector(".file-preview-dialog p")?.textContent).toBe(
      "shell.closeBusyTerminal",
    );
    const buttons = [...document.querySelectorAll(".file-preview-dialog-button")];
    expect(buttons.map((button) => button.textContent)).toEqual([
      "shell.closeAnyway",
      "files.unsaved.cancel",
    ]);
    expect(buttons[0].classList.contains("danger")).toBe(true);
    expect(document.querySelector(".file-preview-dialog-button.primary")).toBeNull();

    await clickChoice("files.unsaved.cancel");
    await vi.waitFor(() => expect(tauri.invoke).toHaveBeenCalledWith("cancel_close_request"));
    expect(tauri.invoke).not.toHaveBeenCalledWith("close_window_confirmed");

    tauri.emit(CLOSE_EVENT);
    await clickChoice("shell.closeAnyway");
    await vi.waitFor(() => expect(tauri.invoke).toHaveBeenCalledWith("close_window_confirmed"));
    expect(busy.settleCloseRisk).toHaveBeenCalledWith("discard");
  });

  test("dirty files keep save, discard, and cancel, and mention the running command", async () => {
    const tauri = installTauri();
    const files = filePanel({ dirty: true });
    const terminal = terminalPanel([
      { terminalId: "t1", label: "zsh", status: "running", busy: true },
      { terminalId: "t2", label: "bash", status: "running", busy: true },
    ]);
    guard = mountCloseGuard({ filePanel: files, terminalPanel: terminal });
    tauri.emit(CLOSE_EVENT);
    await vi.waitFor(() => {
      expect(document.querySelector(".file-preview-dialog h3")?.textContent).toBe(
        "files.unsaved.title",
      );
    });
    const message = document.querySelector(".file-preview-dialog p")?.textContent ?? "";
    expect(message).toContain("files.unsaved.description");
    expect(message).toContain("shell.closeTerminalsAlso");
    expect(
      [...document.querySelectorAll(".file-preview-dialog-button")].map(
        (button) => button.textContent,
      ),
    ).toEqual(["files.unsaved.save", "files.unsaved.discard", "files.unsaved.cancel"]);
    await clickChoice("files.unsaved.cancel");
  });

  test("leaving the page uses the command dialog, then allows the unload", async () => {
    installTauri();
    const terminal = terminalPanel([
      { terminalId: "t1", label: "zsh", status: "running", busy: true },
    ]);
    guard = mountCloseGuard({ filePanel: filePanel(), terminalPanel: terminal });
    const cancelled = confirmPageLeave();
    await vi.waitFor(() => {
      expect(document.querySelector(".file-preview-dialog p")?.textContent).toBe(
        "shell.closeBusyTerminalLeave",
      );
    });
    await clickChoice("files.unsaved.cancel");
    await expect(cancelled).resolves.toBe(false);
    const blocked = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(blocked);
    expect(blocked.defaultPrevented).toBe(true);

    const agreed = confirmPageLeave();
    await clickChoice("shell.closeAnyway");
    await expect(agreed).resolves.toBe(true);
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(false);
  });

  test("restart asks once about other windows and can be cancelled", async () => {
    const tauri = installTauri();
    const files = filePanel({ dirty: true });
    guard = mountCloseGuard({ filePanel: files, terminalPanel: terminalPanel() });
    const restart = confirmBeforeRestart();
    await clickChoice("files.unsaved.save");
    await expect(restart).resolves.toBe(true);
    expect(tauri.invoke).toHaveBeenCalledWith("confirm_other_windows_close");

    tauri.invoke.mockImplementation(async (cmd) => cmd !== "confirm_other_windows_close");
    files.getCloseRisk = () => ({ dirtyFiles: [{ id: "file:a.txt", name: "a.txt" }] });
    files.state.getTabs = () => [{ id: "file:a.txt", fileName: "a.txt", dirty: true }];
    const blocked = confirmBeforeRestart();
    await clickChoice("files.unsaved.discard");
    await expect(blocked).resolves.toBe(false);
  });
});
