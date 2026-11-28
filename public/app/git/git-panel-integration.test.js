// ABOUTME: Regression test for the Git panel integration module.
// ABOUTME: A failed host command must reach the panel and clear its busy state.

import { describe, expect, it, vi } from "vitest";
import { t } from "../i18n/i18n.js";

// Minimal stubs — the integration only needs DOM IDs and runtime.git().
function setupDom() {
  document.body.replaceChildren();
  const els = {
    "file-sidebar-close": "button",
    "file-sidebar-path": "div",
    "file-sidebar-up": "button",
    "file-sidebar-refresh": "button",
    "file-sidebar-toggle-hidden": "button",
    "git-panel-refresh": "button",
    "file-sidebar-finder": "button",
    "git-panel": "div",
    "file-list": "div",
  };
  for (const [id, tag] of Object.entries(els)) {
    const el = document.createElement(tag);
    el.id = id;
    document.body.append(el);
  }
  return {
    container: document.getElementById("git-panel"),
    fileList: document.getElementById("file-list"),
    closeBtn: document.getElementById("file-sidebar-close"),
    up: document.getElementById("file-sidebar-up"),
    finder: document.getElementById("file-sidebar-finder"),
    path: document.getElementById("file-sidebar-path"),
  };
}

function createRuntime() {
  const sent = [];
  const listeners = new Set();
  return {
    sent,
    git(message) {
      sent.push(message);
      return Promise.resolve(null);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(frame) {
      for (const listener of listeners) listener(frame);
    },
  };
}

async function mountPanel(runtime, options = {}) {
  const { mountGitPanel } = await import("./git-panel-integration.js");
  const dom = setupDom();
  const onError = options.onError || vi.fn();
  const result = mountGitPanel({
    runtime,
    getTarget: () => ({ workspaceId: "ws-1" }),
    container: dom.container,
    fileList: dom.fileList,
    onError,
  });
  if (!result) throw new Error("mountGitPanel returned null");
  return { ...dom, result, onError };
}

function repoSnapshot(overrides = {}) {
  return {
    headState: "attached",
    headOid: "head",
    indexTreeOid: "tree",
    branch: "main",
    upstream: "origin/main",
    entries: [],
    counts: { staged: 0, changes: 0, untracked: 0, conflicted: 0 },
    ...overrides,
  };
}

describe("mountGitPanel integration", () => {
  it("sends a status command when the Git view opens, with no stored generation", async () => {
    const { mountGitPanel } = await import("./git-panel-integration.js");
    const { container, fileList } = setupDom();
    const runtime = createRuntime();

    const result = mountGitPanel({
      runtime,
      getTarget: () => ({ workspaceId: "ws-1" }),
      container,
      fileList,
      onError: vi.fn(),
    });

    expect(result).not.toBeNull();
    result.setTab("git");
    await Promise.resolve();
    const statusCommand = runtime.sent.find((message) => message.type === "status");
    expect(statusCommand).toBeDefined();
    expect(statusCommand).not.toHaveProperty("generation");
  });

  it("sends a git status command when the Git view is activated", async () => {
    const { mountGitPanel } = await import("./git-panel-integration.js");
    const { container, fileList } = setupDom();
    const runtime = createRuntime();

    const result = mountGitPanel({
      runtime,
      getTarget: () => ({ workspaceId: "ws-1" }),
      container,
      fileList,
      onError: vi.fn(),
    });

    // Switching to the Git view triggers panel.refresh() → client.command({type:"status"})
    result.setTab("git");

    // Allow the microtask queue to flush (send is called synchronously inside command)
    await Promise.resolve();

    // After the unwrap fix, the integration passes the inner command payload
    // ({type:"status"}) to runtime.git(), not the wrapped GitClient message.
    const statusCommand = runtime.sent.find((m) => m.type === "status");
    expect(statusCommand).toBeDefined();
    expect(statusCommand.requestId).toMatch(/^git-\d+$/);
  });

  it("toggles sidebar header controls with the Files/Git tab", async () => {
    const { mountGitPanel } = await import("./git-panel-integration.js");
    const { container, fileList } = setupDom();
    const runtime = createRuntime();

    const result = mountGitPanel({
      runtime,
      getTarget: () => ({ workspaceId: "ws-1" }),
      container,
      fileList,
      onError: vi.fn(),
    });

    const refresh = document.getElementById("file-sidebar-refresh");
    const toggleHidden = document.getElementById("file-sidebar-toggle-hidden");
    const gitRefresh = document.getElementById("git-panel-refresh");
    // Files tab: file controls visible, git refresh hidden.
    expect(refresh.classList.contains("hidden")).toBe(false);
    expect(toggleHidden.classList.contains("hidden")).toBe(false);
    expect(gitRefresh.classList.contains("hidden")).toBe(true);

    result.setTab("git");
    expect(refresh.classList.contains("hidden")).toBe(true);
    expect(toggleHidden.classList.contains("hidden")).toBe(true);
    expect(gitRefresh.classList.contains("hidden")).toBe(false);

    result.setTab("files");
    expect(refresh.classList.contains("hidden")).toBe(false);
    expect(gitRefresh.classList.contains("hidden")).toBe(true);
  });

  it("marks the panel not-a-repo when the status probe fails with git's not-a-repository error", async () => {
    const { mountGitPanel } = await import("./git-panel-integration.js");
    const { container, fileList } = setupDom();
    const runtime = createRuntime();
    runtime.git = vi.fn(() =>
      Promise.reject(
        new Error("fatal: not a git repository (or any of the parent directories): .git"),
      ),
    );

    const result = mountGitPanel({
      runtime,
      getTarget: () => ({ workspaceId: "ws-1" }),
      container,
      fileList,
      onError: vi.fn(),
    });

    result.setTab("git");
    await vi.waitFor(() => expect(result.panel.notGitRepo).toBe(true));
    // The commit-failure path must NOT run for a status-probe failure.
    expect(result.panel.aiError).toBeNull();
  });

  it("hides the header git pill once a status probe proves the workspace is not a repository", async () => {
    const { mountGitPanel } = await import("./git-panel-integration.js");
    const { container, fileList } = setupDom();
    // The header pill lives outside the panel fixture (app header chrome).
    const pill = document.createElement("button");
    pill.id = "diff-sidebar-toggle";
    document.body.append(pill);
    const runtime = createRuntime();
    runtime.git = vi.fn(() =>
      Promise.reject(
        new Error("fatal: not a git repository (or any of the parent directories): .git"),
      ),
    );

    const result = mountGitPanel({
      runtime,
      getTarget: () => ({ workspaceId: "ws-1" }),
      container,
      fileList,
      onError: vi.fn(),
    });

    result.setTab("git");
    await vi.waitFor(() => {
      expect(result.panel.notGitRepo).toBe(true);
      expect(pill.classList.contains("hidden")).toBe(true);
    });
  });

  it("routes non-repository status failures to commit failure handling, not not-a-repo", async () => {
    const { mountGitPanel } = await import("./git-panel-integration.js");
    const { container, fileList } = setupDom();
    const runtime = createRuntime();
    const onError = vi.fn();
    runtime.git = vi.fn(() => Promise.reject(new Error("git binary not found")));

    const result = mountGitPanel({
      runtime,
      getTarget: () => ({ workspaceId: "ws-1" }),
      container,
      fileList,
      onError,
    });

    result.setTab("git");
    await vi.waitFor(() => expect(result.panel.aiError).toBe("git binary not found"));
    expect(result.panel.notGitRepo).toBe(false);
    expect(onError).not.toHaveBeenCalled();
  });

  it("hides file-browser chrome for the Git view without a Files/Git title", async () => {
    const { mountGitPanel } = await import("./git-panel-integration.js");
    const { container, fileList, closeBtn, up, finder, path } = setupDom();
    const result = mountGitPanel({
      runtime: createRuntime(),
      getTarget: () => ({ workspaceId: "ws-1" }),
      container,
      fileList,
    });

    result.setTab("git");
    expect(result.getTab()).toBe("git");
    expect(closeBtn.getAttribute("aria-label")).toBe("git.closeChanges");
    expect(document.getElementById("file-sidebar-title")).toBeNull();
    expect(container.classList.contains("hidden")).toBe(false);
    expect(fileList.classList.contains("hidden")).toBe(true);
    expect(path.classList.contains("hidden")).toBe(true);
    expect(up.classList.contains("hidden")).toBe(true);
    expect(finder.classList.contains("hidden")).toBe(true);

    result.setTab("files");
    expect(result.getTab()).toBe("files");
    expect(closeBtn.getAttribute("aria-label")).toBe("files.close");
    expect(container.classList.contains("hidden")).toBe(true);
    expect(fileList.classList.contains("hidden")).toBe(false);
    expect(up.classList.contains("hidden")).toBe(false);
  });

  it("ignores stale AI and commit responses", async () => {
    const { mountGitPanel } = await import("./git-panel-integration.js");
    const { container, fileList } = setupDom();
    const runtime = createRuntime();
    const result = mountGitPanel({
      runtime,
      getTarget: () => ({ workspaceId: "ws-1" }),
      container,
      fileList,
      onError: vi.fn(),
    });

    result.panel.setSnapshot({
      entries: [],
      counts: { staged: 1, conflicted: 0 },
    });
    result.panel.requestAiCommitMessage();
    result.panel.requestAiCommitMessage();
    const aiRequestId = result.panel.pendingAiRequestId;
    runtime.emit({
      type: "git_ai_commit_message",
      requestId: "git-1",
      snapshot: { headOid: "stale" },
      message: "stale",
    });
    expect(result.panel.commitDialog).toBeNull();

    runtime.emit({
      type: "git_ai_commit_message",
      requestId: aiRequestId,
      snapshot: { headOid: "current", indexTreeOid: "tree", headState: "attached" },
      message: "current",
    });
    expect(result.panel.commitMessage).toBe("current");
    result.panel.closeCommitDialog();

    result.panel.aiSnapshot = {
      headState: "attached",
      headOid: "commit-head",
      indexTreeOid: "commit-tree",
    };
    result.panel.commitMessage = "commit";
    const oldCommitRequestId = result.panel.commit();
    const commitRequestId = result.panel.commit();
    expect(oldCommitRequestId).not.toBe(commitRequestId);
    runtime.emit({
      type: "git_commit_confirmation_required",
      requestId: oldCommitRequestId,
    });
    expect(result.panel.pendingConfirmPartial).toBe(false);
    runtime.emit({
      type: "git_commit_result",
      requestId: oldCommitRequestId,
      status: "succeeded",
    });
    expect(result.panel.pendingCommitRequestId).toBe(commitRequestId);
    expect(result.panel.aiSnapshot).toEqual({
      headState: "attached",
      headOid: "commit-head",
      indexTreeOid: "commit-tree",
    });
  });

  it("does not surface a missing git binary as a host error", async () => {
    const { mountGitPanel, isGitUnavailableError } = await import("./git-panel-integration.js");
    const { container, fileList } = setupDom();
    const onError = vi.fn();
    const runtime = {
      sent: [],
      git() {
        return Promise.reject(new Error("program not found"));
      },
      subscribe() {
        return () => {};
      },
    };

    const result = mountGitPanel({
      runtime,
      getTarget: () => ({ workspaceId: "ws-1" }),
      container,
      fileList,
      onError,
    });

    result.setTab("git");
    await vi.waitFor(() => expect(container.querySelector("p")).not.toBeNull());
    expect(onError).not.toHaveBeenCalled();
    expect(isGitUnavailableError(new Error("program not found"))).toBe(true);
    expect(isGitUnavailableError(new Error("hook says no"))).toBe(false);
  });

  it("treats a not-a-repository rejection as panel state, never onError", async () => {
    const { mountGitPanel } = await import("./git-panel-integration.js");
    const { container, fileList } = setupDom();
    const onError = vi.fn();
    const runtime = {
      sent: [],
      git() {
        return Promise.reject(
          new Error("fatal: not a git repository (or any of the parent directories): .git"),
        );
      },
      subscribe() {
        return () => {};
      },
    };
    const result = mountGitPanel({
      runtime,
      getTarget: () => ({ workspaceId: "ws-1" }),
      container,
      fileList,
      onError,
    });
    result.setTab("git");
    await vi.waitFor(() => expect(result.panel.notGitRepo).toBe(true));
    expect(onError).not.toHaveBeenCalled();
  });

  it("forwards git_status snapshots to onSnapshot", async () => {
    const { mountGitPanel } = await import("./git-panel-integration.js");
    const { container, fileList } = setupDom();
    const runtime = createRuntime();
    const onSnapshot = vi.fn();
    mountGitPanel({
      runtime,
      getTarget: () => ({ workspaceId: "ws-1" }),
      container,
      fileList,
      onSnapshot,
    });
    runtime.emit({
      type: "git_status",
      snapshot: { entries: [{ displayPath: "src/app.js" }] },
    });
    expect(onSnapshot).toHaveBeenCalledWith({ entries: [{ displayPath: "src/app.js" }] });
  });

  it("marks the panel git-missing when status reports gitUnavailable", async () => {
    const { mountGitPanel } = await import("./git-panel-integration.js");
    const { container, fileList } = setupDom();
    const runtime = createRuntime();
    const result = mountGitPanel({
      runtime,
      getTarget: () => ({ workspaceId: "ws-1" }),
      container,
      fileList,
    });
    runtime.emit({ type: "git_status", gitUnavailable: true, snapshot: null });
    expect(result.panel.gitMissing).toBe(true);
    expect(result.panel.container.textContent).toMatch(/Git was not found|git\.missing/);
  });

  it("names the project folder in the Git view, also before the repository exists", async () => {
    const { mountGitPanel } = await import("./git-panel-integration.js");
    const { container, fileList } = setupDom();
    const runtime = createRuntime();
    const result = mountGitPanel({
      runtime,
      getTarget: () => ({ workspaceId: "ws-1" }),
      container,
      fileList,
      getProjectPath: async () => "D:\\work\\my-project",
    });
    result.setTab("git");
    result.panel.setNotGitRepo(true);
    await vi.waitFor(() =>
      expect(result.panel.container.querySelector(".git-panel-project")?.textContent).toBe(
        "my-project",
      ),
    );
    runtime.emit({ type: "git_status", snapshot: { headOid: "s1", branch: "main" } });
    expect(result.panel.container.querySelector(".git-panel-project")?.title).toBe(
      "D:\\work\\my-project",
    );
  });

  it("reports a repository that appears after the not-a-repo state, once", async () => {
    const { mountGitPanel } = await import("./git-panel-integration.js");
    const { container, fileList } = setupDom();
    const runtime = createRuntime();
    const onRepositoryFound = vi.fn();
    const result = mountGitPanel({
      runtime,
      getTarget: () => ({ workspaceId: "ws-1" }),
      container,
      fileList,
      onRepositoryFound,
    });
    runtime.emit({ type: "git_status", snapshot: { headOid: "s0", branch: "main" } });
    expect(onRepositoryFound).not.toHaveBeenCalled();
    result.panel.setNotGitRepo(true);
    runtime.emit({ type: "git_status", snapshot: { headOid: "s1", branch: "main" } });
    runtime.emit({ type: "git_status", snapshot: { headOid: "s2", branch: "main" } });
    expect(onRepositoryFound).toHaveBeenCalledTimes(1);
  });

  it("a rejected commit leaves the dialog editable and shows the error", async () => {
    const runtime = createRuntime();
    runtime.git = vi.fn(() => Promise.reject(new Error("stale snapshot")));
    const { result, onError } = await mountPanel(runtime);
    result.panel.setSnapshot(repoSnapshot({ counts: { staged: 1, conflicted: 0 } }));
    result.panel.applyAiResult(
      { headState: "attached", headOid: "h", indexTreeOid: "t" },
      "keep this message",
    );
    result.panel.pendingConfirmPartial = true;
    result.panel.commit();
    expect(result.panel.commitInProgress).toBe(true);
    await vi.waitFor(() => expect(result.panel.commitInProgress).toBe(false));
    expect(document.body.querySelector(".git-commit-dialog")).not.toBeNull();
    expect(document.body.querySelector(".git-commit-error")?.textContent).toContain(
      "stale snapshot",
    );
    const textarea = /** @type {HTMLTextAreaElement} */ (
      document.body.querySelector(".git-commit-textarea")
    );
    expect(textarea.disabled).toBe(false);
    expect(textarea.value).toBe("keep this message");
    expect(result.panel.commitMessage).toBe("keep this message");
    expect(document.body.querySelector(".git-commit-submit").disabled).toBe(false);
    expect(result.panel.pendingCommitRequestId).toBeNull();
    expect(result.panel.pendingConfirmPartial).toBe(false);
    expect(onError).not.toHaveBeenCalled();
    result.panel.closeCommitDialog();
  });

  it("a commit rejected as not a repository leaves the dialog editable", async () => {
    const runtime = createRuntime();
    runtime.git = vi.fn(() =>
      Promise.reject(
        new Error("fatal: not a git repository (or any of the parent directories): .git"),
      ),
    );
    const { result } = await mountPanel(runtime);
    result.panel.applyAiResult(
      { headState: "attached", headOid: "h", indexTreeOid: "t" },
      "keep this message",
    );
    result.panel.commit();
    expect(result.panel.commitInProgress).toBe(true);
    await vi.waitFor(() => expect(result.panel.commitInProgress).toBe(false));
    const submit = document.body.querySelector(".git-commit-submit");
    expect(submit.disabled).toBe(false);
    expect(submit.textContent).not.toMatch(/Committing/);
    expect(document.body.querySelector(".git-commit-error")?.textContent).toContain(
      "not a git repository",
    );
    result.panel.closeCommitDialog();
  });

  it("a commit rejected because git is missing leaves the dialog editable", async () => {
    const runtime = createRuntime();
    runtime.git = vi.fn(() => Promise.reject(new Error("program not found")));
    const { result } = await mountPanel(runtime);
    result.panel.applyAiResult(
      { headState: "attached", headOid: "h", indexTreeOid: "t" },
      "keep this message",
    );
    result.panel.commit();
    await vi.waitFor(() => expect(result.panel.commitInProgress).toBe(false));
    expect(document.body.querySelector(".git-commit-submit").textContent).not.toMatch(/Committing/);
    expect(result.panel.gitMissing).toBe(true);
    result.panel.closeCommitDialog();
  });

  it("a pull rejected as not a repository clears the remote busy state", async () => {
    const runtime = createRuntime();
    runtime.git = vi.fn(() =>
      Promise.reject(
        new Error("fatal: not a git repository (or any of the parent directories): .git"),
      ),
    );
    const { result } = await mountPanel(runtime);
    result.panel.setSnapshot(repoSnapshot());
    result.panel.pull();
    expect(result.panel.remoteInProgress).toBe(true);
    await vi.waitFor(() => expect(result.panel.remoteInProgress).toBe(false));
    expect(result.panel.notGitRepo).toBe(true);
  });

  it("an init rejected because git is missing clears the init busy state", async () => {
    const runtime = createRuntime();
    runtime.git = vi.fn(() => Promise.reject(new Error("program not found")));
    const { result } = await mountPanel(runtime);
    result.panel.initializeRepository();
    expect(result.panel.initInProgress).toBe(true);
    await vi.waitFor(() => expect(result.panel.initInProgress).toBe(false));
    expect(result.panel.pendingInitRequestId).toBeNull();
    expect(result.panel.gitMissing).toBe(true);
  });

  it("a commit refused because the stage changed shows the notice and the next click uses the new ids", async () => {
    const runtime = createRuntime();
    runtime.git = vi.fn((command) => {
      if (command?.type === "status") {
        return Promise.resolve({
          type: "git_status",
          requestId: command.requestId,
          snapshot: {
            headState: "attached",
            headOid: "new-head",
            indexTreeOid: "new-tree",
            entries: [],
            counts: { staged: 1, conflicted: 0 },
          },
        });
      }
      if (command?.type === "commit") return Promise.reject(new Error("staged changed"));
      return Promise.resolve(null);
    });
    const { result } = await mountPanel(runtime);
    result.panel.setSnapshot(
      repoSnapshot({ counts: { staged: 1, conflicted: 0 }, headOid: "old-head" }),
    );
    result.panel.applyAiResult(
      { headState: "attached", headOid: "old-head", indexTreeOid: "old-tree" },
      "keep this message",
    );
    result.panel.commit();
    await vi.waitFor(() =>
      expect(document.body.querySelector(".git-commit-error")?.textContent).toBe(
        t("git.stagedChanged"),
      ),
    );
    const commitsAfterNotice = runtime.git.mock.calls.filter(
      ([command]) => command?.type === "commit",
    );
    expect(commitsAfterNotice).toHaveLength(1);
    expect(result.panel.aiSnapshot).toMatchObject({
      headOid: "new-head",
      indexTreeOid: "new-tree",
    });
    result.panel.commit();
    const commits = runtime.git.mock.calls.filter(([command]) => command?.type === "commit");
    expect(commits).toHaveLength(2);
    expect(commits[1][0]).toMatchObject({
      message: "keep this message",
      expectedHeadOid: "new-head",
      expectedIndexTreeOid: "new-tree",
      confirmPartial: false,
    });
    result.panel.closeCommitDialog();
  });

  it("a rejected pull ends remoteInProgress and shows the pull text", async () => {
    const runtime = createRuntime();
    runtime.git = vi.fn(() => Promise.reject(new Error("pull_no_upstream")));
    const { result, onError } = await mountPanel(runtime);
    result.panel.setSnapshot(repoSnapshot());
    result.panel.pull();
    expect(result.panel.remoteInProgress).toBe(true);
    await vi.waitFor(() => expect(result.panel.remoteInProgress).toBe(false));
    expect(result.panel.remoteError).toBe(t("git.pullNoUpstream"));
    expect(result.panel.container.querySelector(".git-panel-push-error")?.textContent).toBe(
      t("git.pullNoUpstream"),
    );
    expect(result.panel.container.querySelector(".git-panel-fetch").disabled).toBe(false);
    expect(onError).not.toHaveBeenCalled();
  });

  it("a rejected stage shows the error and refreshes the list", async () => {
    const runtime = createRuntime();
    const { result, onError } = await mountPanel(runtime);
    const entry = {
      entryKind: "ordinary",
      xy: ".M",
      displayPath: "a.js",
      pathBytesBase64: "YS5qcw==",
    };
    result.panel.setSnapshot(
      repoSnapshot({
        entries: [entry],
        counts: { staged: 0, changes: 1, untracked: 0, conflicted: 0 },
      }),
    );
    runtime.git = vi.fn((command) =>
      command?.type === "status" ? Promise.resolve(null) : Promise.reject(new Error("stale path")),
    );
    const refresh = vi.spyOn(result.panel, "refresh");
    result.panel.write("stage", [entry], "changes");
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(result.panel.remoteError).toBe(t("git.stalePath"));
    expect(onError).not.toHaveBeenCalled();
  });

  it("a rejected init ends initInProgress", async () => {
    const runtime = createRuntime();
    runtime.git = vi.fn(() => Promise.reject(new Error("fatal: cannot lock ref")));
    const { result, onError } = await mountPanel(runtime);
    result.panel.initializeRepository();
    expect(result.panel.initInProgress).toBe(true);
    await vi.waitFor(() => expect(result.panel.initInProgress).toBe(false));
    expect(result.panel.initError).toBe("fatal: cannot lock ref");
    expect(result.panel.pendingInitRequestId).toBeNull();
    expect(onError).not.toHaveBeenCalled();
  });

  it("a rejected push ends pushInProgress and shows the busy text", async () => {
    const runtime = createRuntime();
    runtime.git = vi.fn(() => Promise.reject(new Error("busy")));
    const { result, onError } = await mountPanel(runtime);
    result.panel.setSnapshot(repoSnapshot());
    result.panel.push();
    expect(result.panel.pushInProgress).toBe(true);
    await vi.waitFor(() => expect(result.panel.pushInProgress).toBe(false));
    expect(result.panel.pendingPushRequestId).toBeNull();
    expect(result.panel.pushError).toBe(t("git.pushBusy"));
    expect(result.panel.container.querySelector(".git-panel-push").disabled).toBe(false);
    expect(onError).not.toHaveBeenCalled();
  });

  it("a rejected AI commit message still opens the dialog with the error", async () => {
    const runtime = createRuntime();
    runtime.git = vi.fn(() => Promise.reject(new Error("stale snapshot")));
    const { result, onError } = await mountPanel(runtime);
    result.panel.setSnapshot(repoSnapshot({ counts: { staged: 1, conflicted: 0 } }));
    result.panel.requestAiCommitMessage();
    await vi.waitFor(() =>
      expect(document.body.querySelector(".git-commit-dialog")).not.toBeNull(),
    );
    expect(document.body.querySelector(".git-commit-error")?.textContent).toContain(
      "stale snapshot",
    );
    expect(onError).not.toHaveBeenCalled();
    result.panel.closeCommitDialog();
  });

  it("a rejected branches command resolves the menu at once", async () => {
    const { openGitBranchMenu } = await import("./git-branch-menu.js");
    const runtime = createRuntime();
    runtime.git = vi.fn(() => Promise.reject(new Error("busy")));
    const { result, onError } = await mountPanel(runtime);
    result.client.timeoutMs = 5000;
    const menuError = vi.fn();
    const done = openGitBranchMenu({
      event: { preventDefault() {}, clientX: 0, clientY: 0 },
      client: result.client,
      onError: menuError,
    });
    try {
      const outcome = await Promise.race([
        done.then(() => "done"),
        new Promise((resolve) => setTimeout(() => resolve("timeout"), 200)),
      ]);
      expect(outcome).toBe("done");
      expect(menuError).toHaveBeenCalledWith("busy");
      expect(onError).not.toHaveBeenCalled();
    } finally {
      result.client.reset();
    }
  });

  it("a rejected remote save shows the host message at once", async () => {
    const { openRemoteDialog } = await import("./git-remote-dialog.js");
    const runtime = createRuntime();
    runtime.git = vi.fn(() => Promise.reject(new Error("a remote named origin already exists")));
    const { result } = await mountPanel(runtime);
    const dialogs = document.createElement("div");
    dialogs.id = "dialog-container";
    document.body.append(dialogs);
    result.client.timeoutMs = 5000;
    const closed = openRemoteDialog({ client: result.client });
    const dialog = /** @type {HTMLElement} */ (document.querySelector(".git-remote-dialog"));
    /** @type {HTMLInputElement} */ (dialog.querySelector(".git-remote-url")).value =
      "https://github.com/you/repo.git";
    /** @type {HTMLButtonElement} */ (dialog.querySelector(".git-remote-save")).click();
    try {
      await vi.waitFor(
        () => {
          const error = /** @type {HTMLElement} */ (dialog.querySelector(".git-remote-error"));
          expect(error.hidden).toBe(false);
          expect(error.textContent).toContain("already exists");
        },
        { timeout: 300 },
      );
      expect(document.querySelector(".git-remote-dialog")).not.toBeNull();
    } finally {
      result.client.reset();
      await Promise.resolve();
      const cancel = /** @type {HTMLButtonElement | null} */ (
        dialog.querySelector(".ui-button--secondary")
      );
      if (cancel) cancel.disabled = false;
      cancel?.click();
      await closed;
    }
  });

  it("rejects fileAtHeadText at once with the host message", async () => {
    const runtime = createRuntime();
    runtime.git = vi.fn(() => Promise.reject(new Error("stale path")));
    const { result } = await mountPanel(runtime);
    result.client.timeoutMs = 5000;
    const pending = result.client.fileAtHeadText("YS50eHQ=");
    try {
      const outcome = await Promise.race([
        pending.then(
          () => ({ kind: "resolved" }),
          (error) => ({
            kind: "rejected",
            message: error instanceof Error ? error.message : String(error),
          }),
        ),
        new Promise((resolve) => setTimeout(() => resolve({ kind: "timeout" }), 200)),
      ]);
      expect(outcome).toEqual({ kind: "rejected", message: "stale path" });
    } finally {
      result.client.reset();
    }
  });

  it("rejects fileAtHeadText at once when the host says it is not a repository", async () => {
    const runtime = createRuntime();
    const message = "fatal: not a git repository (or any of the parent directories): .git";
    runtime.git = vi.fn(() => Promise.reject(new Error(message)));
    const { result } = await mountPanel(runtime);
    result.client.timeoutMs = 5000;
    const pending = result.client.fileAtHeadText("YS50eHQ=");
    try {
      const outcome = await Promise.race([
        pending.then(
          () => ({ kind: "resolved" }),
          (error) => ({
            kind: "rejected",
            message: error instanceof Error ? error.message : String(error),
          }),
        ),
        new Promise((resolve) => setTimeout(() => resolve({ kind: "timeout" }), 200)),
      ]);
      expect(outcome).toEqual({ kind: "rejected", message });
      expect(result.panel.notGitRepo).toBe(true);
    } finally {
      result.client.reset();
    }
  });
});
