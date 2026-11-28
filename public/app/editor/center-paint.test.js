// ABOUTME: Tests the adaptive center paint.
// ABOUTME: A running turn with no touched files keeps the home actions.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountHomeWorktree, unmountHomeWorktree } from "../session/session-sidebar-menus.js";
import { isLoopbackPage, paintAdaptiveCenter } from "./center-paint.js";

describe("isLoopbackPage", () => {
  it("probes local model servers only from the desktop window", () => {
    expect(isLoopbackPage("127.0.0.1")).toBe(true);
    expect(isLoopbackPage("localhost")).toBe(true);
    expect(isLoopbackPage("192.168.80.57")).toBe(false);
  });
});

describe("paintAdaptiveCenter", () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="spopi-home" class="spopi-home"></div>';
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false })),
    );
  });

  afterEach(() => {
    unmountHomeWorktree();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("keeps the home actions while a turn runs before any file is touched", () => {
    paintAdaptiveCenter({ status: { phase: "working" }, transcript: { turns: [] } });
    const home = document.getElementById("spopi-home");
    expect(home.dataset.mode).toBe("work");
    expect(home.querySelector(".spopi-home-actions")).not.toBeNull();
    expect(home.querySelector("[data-i18n='home.newSession']")).not.toBeNull();
    expect(home.querySelector("[data-i18n='home.worktree']")).toBeNull();
  });

  it("shows New worktree for a git project and opens the shared dialog", async () => {
    const dialogs = document.createElement("div");
    dialogs.id = "dialog-container";
    dialogs.className = "hidden";
    document.body.append(dialogs);
    const createWorktree = vi.fn(async () => ({ projectPath: "D:/.worktrees/repo/feat" }));
    mountHomeWorktree(
      /** @type {import("../session/session-sidebar.js").SessionSidebar} */ ({
        openProject: {
          workspaceId: "ws",
          projectPath: "D:/repo",
          projectName: "repo",
          isGit: true,
          worktreeOf: "",
        },
        control: { createWorktree },
        load: vi.fn(async () => {}),
      }),
    );
    paintAdaptiveCenter({ status: { phase: "idle" } });
    const button = document.querySelector("[data-i18n='home.worktree']");
    expect(button).toBeInstanceOf(HTMLButtonElement);
    expect(button?.getAttribute("title")).toBe("home.worktreeHint");
    if (!(button instanceof HTMLButtonElement)) return;
    button.click();
    const input = await vi.waitFor(() => {
      const field = document.querySelector("[role='dialog'] input");
      if (!(field instanceof HTMLInputElement)) throw new Error("waiting");
      return field;
    });
    expect(document.querySelector(".dialog-title")?.textContent).toBe("sidebar.newWorktree");
    input.value = "feat";
    const confirm = document.querySelector("[role='dialog'] .ui-button--primary");
    if (confirm instanceof HTMLButtonElement) confirm.click();
    await vi.waitFor(() => {
      expect(createWorktree).toHaveBeenCalledWith("D:/repo", "feat");
    });
  });

  it("hides New worktree when the open project is a linked worktree or not git", () => {
    mountHomeWorktree(
      /** @type {import("../session/session-sidebar.js").SessionSidebar} */ ({
        openProject: {
          workspaceId: "ws",
          projectPath: "D:/.worktrees/repo/feat",
          projectName: "feat",
          isGit: true,
          worktreeOf: "D:/repo",
        },
      }),
    );
    paintAdaptiveCenter({ status: { phase: "idle" } });
    expect(document.querySelector("[data-i18n='home.worktree']")).toBeNull();
    mountHomeWorktree(
      /** @type {import("../session/session-sidebar.js").SessionSidebar} */ ({
        openProject: {
          workspaceId: "ws",
          projectPath: "D:/notes",
          projectName: "notes",
          isGit: false,
          worktreeOf: "",
        },
      }),
    );
    paintAdaptiveCenter({ status: { phase: "idle" } });
    expect(document.querySelector("[data-i18n='home.worktree']")).toBeNull();
  });

  it("lists touched files once the turn writes one", () => {
    paintAdaptiveCenter({
      status: { phase: "working" },
      transcript: { turns: [{ files: [{ path: "app.js" }] }] },
    });
    const home = document.getElementById("spopi-home");
    expect(home.querySelector(".spopi-home-actions")).toBeNull();
    expect(home.textContent).toContain("app.js");
  });
});
