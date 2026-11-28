// ABOUTME: Tests Review as a viewer: one file at a time, scopes, comments, and Pi's /undo.
// ABOUTME: Nothing in Review writes files; undo goes through Pi and git discards to the Git panel.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setFileActionDispatch } from "../chat/file-actions.js";
import { setComposerInsert } from "../composer/composer-actions.js";
import { centerReviewOpen } from "./center-mode.js";
import { paintAdaptiveCenter } from "./center-paint.js";
import { leadTab, leaveLeadTab } from "./lead-tab.js";
import { createReviewDrafts } from "./review/review-drafts.js";
import {
  ensureReviewHosts,
  mountReviewPane,
  openCommitFile,
  openReview,
  openTurnReview,
  paintReview,
  resetReview,
  reviewListElement,
  reviewPaneElement,
  reviewTurnSettled,
  setReviewCommands,
  setReviewDrafts,
  setReviewGit,
  setReviewPackageSend,
  setReviewSend,
  setReviewSources,
  showPiReview,
} from "./review-pane.js";

/** @param {string} text */
function addDraft(text) {
  reviewPaneElement()
    ?.querySelector(".spopi-review-comment")
    ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  const note = /** @type {HTMLTextAreaElement} */ (
    reviewPaneElement()?.querySelector(".review-comment-note")
  );
  note.value = text;
  reviewPaneElement()
    ?.querySelector("[data-i18n='review.comments.addToReview']")
    ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

const payload = {
  label: "Turn 14",
  files: [
    { path: "a.js", before: "one\n", after: "two\n" },
    { path: "b.js", before: "old\n", after: "new\n" },
  ],
};

mountReviewPane();

describe("review pane", () => {
  beforeEach(() => {
    resetReview();
    document.body.replaceChildren();
    const sidebar = document.createElement("div");
    sidebar.id = "sidebar";
    const reviewSidebar = document.createElement("aside");
    reviewSidebar.id = "review-sidebar";
    const center = document.createElement("div");
    document.body.append(sidebar, reviewSidebar, center);
    setReviewSources(null);
    setReviewGit(null);
    setReviewSend(null);
    setReviewDrafts(null);
    setReviewPackageSend(null);
    setReviewCommands(null);
    ensureReviewHosts(center);
    openReview(payload);
  });

  it("keeps the diff's scroll position while a turn streams", () => {
    paintAdaptiveCenter({ status: { phase: "working" }, transcript: { turns: [] } });
    const body = reviewPaneElement()?.querySelector(".review-body");
    expect(body).toBeTruthy();
    if (body) body.dataset.scrollMark = "kept";
    paintAdaptiveCenter({
      status: { phase: "working" },
      transcript: { turns: [{ text: "still thinking" }] },
    });
    expect(reviewPaneElement()?.querySelector(".review-body")).toBe(body);
    expect(body?.dataset.scrollMark).toBe("kept");
  });

  it("shows one file and lists the changes in the Review panel, not Sessions", () => {
    const article = reviewPaneElement()?.querySelector(".review-file");
    expect(article?.textContent).toContain("a.js");
    expect(article?.textContent).not.toContain("b.js");
    expect(reviewListElement()?.parentElement?.id).toBe("review-sidebar");
    expect(document.getElementById("sidebar")?.contains(reviewListElement() || document.body)).toBe(
      false,
    );
  });

  it("steps to the next file and has no approve buttons", () => {
    const steps = reviewPaneElement()?.querySelectorAll(".spopi-review-step");
    steps?.[1]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(reviewPaneElement()?.querySelector(".review-file")?.textContent).toContain("b.js");
    expect(reviewPaneElement()?.textContent).not.toMatch(/review\.(keep|undoAll|markReviewed)/);
  });

  it("runs Pi's /undo from the newest turn and closes Review", async () => {
    const run = vi.fn();
    setReviewCommands({ has: (name) => name === "undo", run });
    setReviewSources({ load: async () => ({ files: payload.files, turn: { latest: true } }) });
    openTurnReview({ files: payload.files, userEntryId: "u9" });
    await vi.waitFor(() =>
      expect(reviewPaneElement()?.querySelector(".review-undo-turn")).not.toBeNull(),
    );
    reviewPaneElement()
      ?.querySelector(".review-undo-turn")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(run).toHaveBeenCalledWith("/undo");
    expect(centerReviewOpen()).toBe(false);
  });

  it("offers no undo on an older turn, since /undo only rolls back the newest", async () => {
    const load = vi.fn(async () => ({ files: payload.files, turn: { latest: false } }));
    setReviewCommands({ has: (name) => name === "undo", run: vi.fn() });
    setReviewSources({ load });
    openTurnReview({ files: payload.files, userEntryId: "u1" });
    await vi.waitFor(() =>
      expect(load).toHaveBeenCalledWith("turn:u1", { extraPaths: ["a.js", "b.js"] }),
    );
    await Promise.resolve();
    expect(reviewPaneElement()?.querySelector(".review-undo-turn")).toBeNull();
  });

  it("keeps the chat card's files when the history has no record of the project", async () => {
    setReviewCommands({ has: () => true, historyInstalled: () => true, run: vi.fn() });
    setReviewSources({ load: async () => ({ files: [], unavailable: "noHistory" }) });
    openTurnReview({
      files: [{ path: "D:/proj/list_dir.py", add: 26, del: 0 }],
      userEntryId: "u2",
    });
    await vi.waitFor(() =>
      expect(reviewPaneElement()?.textContent).toContain("review.notice.notRecorded"),
    );
    const file = reviewPaneElement()?.querySelector(".review-file");
    expect(file?.textContent).toContain("list_dir.py");
    expect(file?.textContent).toContain("+26");
    expect(reviewPaneElement()?.querySelector(".review-undo-turn")).toBeNull();
  });

  it("offers no undo when pi-workspace-history is missing", () => {
    setReviewCommands({ has: () => false, run: vi.fn() });
    openReview(payload);
    expect(reviewPaneElement()?.querySelector(".review-undo-turn")).toBeNull();
  });

  it("sends a hunk comment to the chat", () => {
    const send = vi.fn();
    setReviewSend(send);
    reviewPaneElement()
      ?.querySelector(".spopi-review-comment")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const note = /** @type {HTMLTextAreaElement} */ (
      reviewPaneElement()?.querySelector(".review-comment-note")
    );
    note.value = "keep the old name";
    reviewPaneElement()
      ?.querySelector("[data-i18n='review.comments.sendNow']")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(String(send.mock.calls[0][0])).toContain("keep the old name");
  });

  it("sends now into the message box when nothing can send", () => {
    /** @type {Record<string, unknown>[]} */
    const inserted = [];
    setComposerInsert((detail) => inserted.push(detail));
    reviewPaneElement()
      ?.querySelector(".spopi-review-comment")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    reviewPaneElement()
      ?.querySelector("[data-i18n='review.comments.sendNow']")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(String(inserted[0]?.text || "")).toContain("+");
  });

  it("keeps a hunk comment as a draft and does not send it", async () => {
    const send = vi.fn();
    const load = vi.fn(async () => []);
    setReviewSend(send);
    setReviewDrafts(
      createReviewDrafts({
        load,
        save: async (_id, list) => list,
        onChange: () => paintReview(),
      }),
      () => "proj",
    );
    openReview(payload);
    await vi.waitFor(() => expect(load).toHaveBeenCalled());
    await Promise.resolve();
    reviewPaneElement()
      ?.querySelector(".spopi-review-comment")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const note = /** @type {HTMLTextAreaElement} */ (
      reviewPaneElement()?.querySelector(".review-comment-note")
    );
    note.value = "keep the old name";
    reviewPaneElement()
      ?.querySelector("[data-i18n='review.comments.addToReview']")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(send).not.toHaveBeenCalled();
    expect(reviewPaneElement()?.querySelector(".review-draft-note")?.textContent).toContain(
      "keep the old name",
    );
  });

  it("sends every draft as one review and then clears them", async () => {
    const sent = vi.fn(async () => {});
    const load = vi.fn(async () => []);
    setReviewDrafts(
      createReviewDrafts({
        load,
        save: async (_id, list) => list,
        onChange: () => paintReview(),
      }),
      () => "proj",
    );
    setReviewPackageSend(sent);
    openReview(payload);
    await vi.waitFor(() => expect(load).toHaveBeenCalled());
    await Promise.resolve();
    addDraft("first");
    addDraft("second");
    reviewPaneElement()
      ?.querySelector(".review-drafts-send")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(String(sent.mock.calls[0][0])).toContain("### 1.");
    expect(String(sent.mock.calls[0][0])).toContain("### 2.");
    expect(reviewPaneElement()?.querySelector(".review-draft-note")).toBeNull();
  });

  it("keeps the drafts when sending the review fails", async () => {
    const load = vi.fn(async () => []);
    setReviewDrafts(
      createReviewDrafts({
        load,
        save: async (_id, list) => list,
        onChange: () => paintReview(),
      }),
      () => "proj",
    );
    setReviewPackageSend(async () => {
      throw new Error("down");
    });
    openReview(payload);
    await vi.waitFor(() => expect(load).toHaveBeenCalled());
    await Promise.resolve();
    addDraft("still here");
    reviewPaneElement()
      ?.querySelector(".review-drafts-send")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() =>
      expect(reviewPaneElement()?.querySelector(".review-draft-error")).not.toBeNull(),
    );
    expect(reviewPaneElement()?.querySelector(".review-draft-note")?.textContent).toContain(
      "still here",
    );
  });

  it("lists only Pi's scopes and loads the session from the sources", async () => {
    const load = vi.fn(async (/** @type {string} */ key) => ({
      files: [{ path: `${key}.js`, before: "a\n", after: "b\n" }],
    }));
    setReviewSources({ load });
    const scopes = [...(reviewListElement()?.querySelectorAll(".review-scope button") || [])];
    expect(scopes.map((button) => button.getAttribute("data-i18n"))).toEqual([
      "review.scope.turn",
      "review.scope.session",
    ]);
    scopes[1]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() => expect(reviewPaneElement()?.textContent).toContain("session.js"));
    expect(load).toHaveBeenCalledWith("session", { extraPaths: [] });
  });

  it("asks to install pi-workspace-history only when Pi has not loaded it", async () => {
    setReviewSources({ load: async () => ({ files: [], unavailable: "noHistory" }) });
    let installed = false;
    setReviewCommands({ has: () => false, historyInstalled: () => installed, run: vi.fn() });
    const scopes = () => [...(reviewListElement()?.querySelectorAll(".review-scope button") || [])];
    scopes()[1]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() => expect(reviewListElement()?.textContent).toContain("review.noHistory"));
    const open = vi.fn();
    document.addEventListener("spopi-open-settings", open);
    reviewListElement()
      ?.querySelector(".review-open-packages")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    document.removeEventListener("spopi-open-settings", open);
    expect(open.mock.calls[0]?.[0].detail).toEqual({ tab: "extensions" });

    installed = true;
    paintReview();
    expect(reviewListElement()?.textContent).not.toContain("review.noHistory");
    expect(reviewListElement()?.textContent).toContain("review.notRecorded");
    expect(reviewListElement()?.querySelector(".review-open-packages")).toBeNull();
  });

  it("opens a Git change beside the Git panel, and the rail brings back Pi's turn", async () => {
    const load = vi.fn(async (/** @type {string} */ key) => ({
      files: [{ path: `${key}.js`, before: "a\n", after: "b\n" }],
    }));
    setReviewSources({ load });
    /** @type {string[]} */
    const lists = [];
    /** @param {Event} event */
    const shown = (event) => lists.push(/** @type {CustomEvent} */ (event).detail?.list);
    document.addEventListener("spopi-review-shown", shown);
    document.dispatchEvent(
      new CustomEvent("spopi-review-git-file", { detail: { path: "git.js" } }),
    );
    await vi.waitFor(() => expect(reviewPaneElement()?.textContent).toContain("git.js"));
    expect(lists.at(-1)).toBe("git");
    expect(reviewPaneElement()?.querySelector(".review-undo-turn")).toBeNull();
    showPiReview();
    document.removeEventListener("spopi-review-shown", shown);
    expect(lists.at(-1)).toBe("review");
    expect(reviewPaneElement()?.querySelector(".review-file")?.textContent).toContain("a.js");
  });

  it("opens a commit file from its patch, titled by the commit", () => {
    openCommitFile({
      commitOid: "f14147d0123",
      subject: "Add a greeting",
      path: "greet.js",
      status: "A",
      patch: "@@ -0,0 +1,2 @@\n+export function greet() {\n+}",
    });
    expect(leadTab("review")?.label).toBe("f14147d Add a greeting");
    expect(reviewPaneElement()?.querySelectorAll(".review-row[data-kind='add']")).toHaveLength(2);
    expect(reviewPaneElement()?.textContent).not.toContain("review.noBaseline");
  });

  it("walks earlier user messages when a steered turn is gone and titles the whole run", async () => {
    const load = vi.fn(async (/** @type {string} */ key) => {
      if (key === "turn:u1") {
        return {
          files: [{ path: "app.js", status: "M", before: "a\n", after: "b\n" }],
          turn: { userEntryId: "u1", latest: true },
          label: "Turn 1",
        };
      }
      return { unavailable: "turnGone", files: [] };
    });
    setReviewSources({ load });
    openTurnReview({
      files: [{ path: "app.js" }],
      userEntryId: "steer",
      number: 4,
      fallbackEntryIds: ["mid", "u1", "older"],
    });
    await vi.waitFor(() =>
      expect(reviewPaneElement()?.querySelector(".review-view-title")?.textContent).toBe(
        "review.label.turnWhole",
      ),
    );
    expect(load.mock.calls.map((call) => call[0])).toEqual(["turn:steer", "turn:mid", "turn:u1"]);
  });

  it("loads the clicked turn's files by its entry id", async () => {
    const load = vi.fn(async () => ({
      files: [{ path: "app.js", status: "A", before: "", after: "const x = 1;\n" }],
    }));
    setReviewSources({ load });
    openTurnReview({ files: [{ path: "app.js" }], userEntryId: "u7", number: 9 });
    await vi.waitFor(() => expect(reviewPaneElement()?.textContent).toContain("const x = 1;"));
    expect(load).toHaveBeenCalledWith("turn:u7", { extraPaths: ["app.js"] });
    // No locale is loaded here, so the chat's turn number shows as the label key.
    expect(reviewPaneElement()?.querySelector(".review-view-title")?.textContent).toBe(
      "review.label.turn",
    );
  });

  it("closes from its tab back to the editor", () => {
    const repaint = vi.fn();
    const hidden = vi.fn();
    document.addEventListener("spopi-center-repaint", repaint);
    document.addEventListener("spopi-review-hidden", hidden);
    leadTab("review")?.onClose();
    document.removeEventListener("spopi-center-repaint", repaint);
    document.removeEventListener("spopi-review-hidden", hidden);
    expect(centerReviewOpen()).toBe(false);
    expect(leadTab("review")).toBeNull();
    expect(reviewPaneElement()?.classList.contains("is-visible")).toBe(false);
    expect(reviewListElement()?.classList.contains("hidden")).toBe(true);
    expect(repaint).toHaveBeenCalled();
    expect(hidden).toHaveBeenCalled();
  });

  it("steps aside for a file and comes back from its tab", () => {
    expect(leadTab("review")?.active).toBe(true);
    leaveLeadTab();
    expect(centerReviewOpen()).toBe(false);
    expect(leadTab("review")?.active).toBe(false);
    expect(reviewPaneElement()?.classList.contains("is-visible")).toBe(false);
    expect(reviewListElement()?.classList.contains("hidden")).toBe(false);
    leadTab("review")?.onSelect();
    expect(centerReviewOpen()).toBe(true);
    expect(leadTab("review")?.active).toBe(true);
    expect(reviewPaneElement()?.querySelector(".review-file")?.textContent).toContain("a.js");
  });

  it("forgets the previous chat's files and loads again on the next open", async () => {
    const load = vi.fn(async (/** @type {string} */ key) => ({
      files: [{ path: `from-${key}.js`, before: "a\n", after: "b\n" }],
      turn: { latest: true },
    }));
    setReviewSources({ load });
    openTurnReview({ files: [{ path: "a.js" }], userEntryId: "chat-a" });
    await vi.waitFor(() =>
      expect(reviewPaneElement()?.textContent).toContain("from-turn:chat-a.js"),
    );
    expect(leadTab("review")).not.toBeNull();
    const hidden = vi.fn();
    document.addEventListener("spopi-review-hidden", hidden);
    resetReview();
    document.removeEventListener("spopi-review-hidden", hidden);
    expect(hidden).toHaveBeenCalled();
    expect(centerReviewOpen()).toBe(false);
    expect(leadTab("review")).toBeNull();
    expect(reviewListElement()?.classList.contains("hidden")).toBe(true);
    showPiReview();
    expect(reviewPaneElement()?.textContent).not.toContain("from-turn:chat-a.js");
    await vi.waitFor(() => expect(load).toHaveBeenCalledWith("turn", { extraPaths: [] }));
    expect(reviewPaneElement()?.textContent).toContain("from-turn.js");
  });

  it("drops a load that finishes after the chat switch", async () => {
    /** @type {(value: { files: { path: string, before: string, after: string }[], turn: { latest: boolean } }) => void} */
    let resolveLoad = () => {};
    const load = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveLoad = resolve;
        }),
    );
    setReviewSources({ load });
    openTurnReview({ files: [{ path: "a.js" }], userEntryId: "chat-a" });
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    resetReview();
    resolveLoad({
      files: [{ path: "stale.js", before: "a\n", after: "b\n" }],
      turn: { latest: true },
    });
    await Promise.resolve();
    await Promise.resolve();
    showPiReview();
    expect(reviewPaneElement()?.textContent).not.toContain("stale.js");
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(load.mock.calls[1]?.[0]).toBe("turn");
  });

  it("reloads an open latest turn when the run settles and leaves a chosen turn alone", async () => {
    const load = vi.fn(async (/** @type {string} */ key) => ({
      files: [{ path: `from-${key}.js`, before: "a\n", after: "b\n" }],
      turn: { latest: key === "turn" },
    }));
    setReviewSources({ load });
    openTurnReview({ files: [{ path: "a.js" }], userEntryId: "u7", number: 3 });
    await vi.waitFor(() => expect(reviewPaneElement()?.textContent).toContain("from-turn:u7.js"));
    const chosen = load.mock.calls.length;
    reviewTurnSettled();
    await Promise.resolve();
    await Promise.resolve();
    expect(load.mock.calls.length).toBe(chosen);
    expect(reviewPaneElement()?.textContent).toContain("from-turn:u7.js");

    openTurnReview({ files: [{ path: "a.js" }] });
    await vi.waitFor(() => expect(load).toHaveBeenCalledWith("turn", { extraPaths: ["a.js"] }));
    const latest = load.mock.calls.length;
    reviewTurnSettled();
    await vi.waitFor(() => expect(load.mock.calls.length).toBe(latest + 1));
    expect(load.mock.calls.at(-1)?.[0]).toBe("turn");
    expect(reviewPaneElement()?.textContent).toContain("from-turn.js");

    reviewListElement()
      ?.querySelectorAll(".review-scope button")[1]
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() => expect(load).toHaveBeenCalledWith("session", { extraPaths: [] }));
    const sessionCalls = load.mock.calls.length;
    reviewTurnSettled();
    await vi.waitFor(() => expect(load.mock.calls.length).toBe(sessionCalls + 1));
    expect(load.mock.calls.at(-1)?.[0]).toBe("session");
  });

  it("reloads the latest turn from the Review rail and keeps a chosen turn", async () => {
    let generation = 0;
    const load = vi.fn(async (/** @type {string} */ key) => {
      generation += 1;
      return {
        files: [{ path: `${key}-${generation}.js`, before: "a\n", after: "b\n" }],
        turn: { latest: key === "turn" },
      };
    });
    setReviewSources({ load });
    showPiReview();
    await vi.waitFor(() => expect(reviewPaneElement()?.textContent).toContain("turn-1.js"));
    showPiReview();
    await vi.waitFor(() => expect(reviewPaneElement()?.textContent).toContain("turn-2.js"));

    openTurnReview({ files: [{ path: "a.js" }], userEntryId: "u4" });
    await vi.waitFor(() => expect(reviewPaneElement()?.textContent).toContain("turn:u4-"));
    const calls = load.mock.calls.length;
    showPiReview();
    await Promise.resolve();
    expect(load.mock.calls.length).toBe(calls);
    expect(reviewPaneElement()?.textContent).toContain("turn:u4-");
  });

  it("offers no undo and sends nothing while Pi is working", async () => {
    let working = false;
    const run = vi.fn();
    setReviewCommands({
      has: (name) => name === "undo" || name === "redo",
      isWorking: () => working,
      run,
    });
    setReviewSources({ load: async () => ({ files: payload.files, turn: { latest: true } }) });
    openTurnReview({ files: payload.files, userEntryId: "u9" });
    await vi.waitFor(() =>
      expect(reviewPaneElement()?.querySelector(".review-undo-turn")).not.toBeNull(),
    );
    working = true;
    reviewPaneElement()
      ?.querySelector(".review-undo-turn")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(run).not.toHaveBeenCalled();
    expect(centerReviewOpen()).toBe(true);
    paintReview();
    expect(reviewPaneElement()?.querySelector(".review-undo-turn")).toBeNull();
    expect(reviewPaneElement()?.querySelector(".review-redo-turn")).toBeNull();
    const note = reviewPaneElement()?.querySelector(".review-view-head .review-working");
    expect(note?.textContent).toMatch(/review\.working|Pi is still working/);
  });

  it("reloads an open git diff on reset and keeps an open commit diff", async () => {
    const load = vi.fn(async () => ({
      files: [{ path: "git.js", before: "a\n", after: "b\n" }],
    }));
    setReviewSources({ load });
    document.dispatchEvent(
      new CustomEvent("spopi-review-git-file", { detail: { path: "git.js" } }),
    );
    await vi.waitFor(() => expect(reviewPaneElement()?.textContent).toContain("git.js"));
    const calls = load.mock.calls.length;
    resetReview();
    expect(centerReviewOpen()).toBe(true);
    expect(leadTab("review")).not.toBeNull();
    await vi.waitFor(() => expect(load.mock.calls.length).toBeGreaterThan(calls));
    expect(reviewPaneElement()?.textContent).toContain("git.js");

    openCommitFile({
      commitOid: "abc1234ffff",
      subject: "Keep me",
      path: "kept.js",
      status: "M",
      patch: "@@ -1 +1 @@\n-old\n+new\n",
    });
    resetReview();
    paintReview();
    expect(centerReviewOpen()).toBe(true);
    expect(leadTab("review")?.label).toContain("Keep me");
    expect(reviewPaneElement()?.textContent).toContain("kept.js");
  });

  it("opens the file in the editor without closing its tab", () => {
    /** @type {{ type: string, path?: string }[]} */
    const actions = [];
    const unbind = setFileActionDispatch((action) => actions.push(action));
    reviewPaneElement()
      ?.querySelector(".review-open-editor")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    unbind();
    expect(actions[0]).toMatchObject({ type: "file.preview", path: "a.js" });
    expect(centerReviewOpen()).toBe(false);
    expect(leadTab("review")?.active).toBe(false);
  });

  it("opens each git group from its own patch", async () => {
    const load = vi.fn(async () => {
      throw new Error("whole tree");
    });
    const diff = vi.fn(async (/** @type {string} */ group) => ({
      type: "git_diff",
      diff: { rawPatch: `@@ -1 +1 @@\n-old\n+${group}-line\n`, truncated: false },
    }));
    setReviewSources({ load });
    setReviewGit({ diff });
    for (const group of ["staged", "changes", "untracked"]) {
      document.dispatchEvent(
        new CustomEvent("spopi-review-git-file", {
          detail: { path: "a.js", group, pathBytesBase64: "YQ==", status: "M" },
        }),
      );
      await vi.waitFor(() => expect(reviewPaneElement()?.textContent).toContain(`${group}-line`));
      expect(diff).toHaveBeenCalledWith(group, "YQ==");
      expect(load).not.toHaveBeenCalled();
    }
    expect(leadTab("review")?.label).toMatch(/Untracked|review\.gitGroup\.untracked/);
    expect(leadTab("review")?.label).toContain("a.js");
  });

  it("shows a notice and refreshes when the git row left its group", async () => {
    const refresh = vi.fn();
    setReviewGit({
      diff: async () => ({ type: "git_command_failed", error: "stale path" }),
      refresh,
    });
    document.dispatchEvent(
      new CustomEvent("spopi-review-git-file", {
        detail: { path: "gone.js", group: "changes", pathBytesBase64: "Z29uZQ==", status: "M" },
      }),
    );
    await vi.waitFor(() =>
      expect(reviewPaneElement()?.textContent).toMatch(
        /no changes in this group|review\.gitGroupGone/,
      ),
    );
    expect(refresh).toHaveBeenCalled();
    expect(reviewPaneElement()?.querySelector(".review-row")).toBeNull();
  });

  it("titles uncommitted changes when the editor Diff button opens a file", async () => {
    const diff = vi.fn(async () => ({
      type: "git_diff",
      diff: { rawPatch: "@@ -1 +1 @@\n-old\n+head-line\n", truncated: false },
    }));
    setReviewGit({ diff });
    document.dispatchEvent(
      new CustomEvent("spopi-review-git-file", {
        detail: { path: "a.js", group: "head", pathBytesBase64: "YS5qcw==" },
      }),
    );
    await vi.waitFor(() => expect(reviewPaneElement()?.textContent).toContain("head-line"));
    expect(diff).toHaveBeenCalledWith("head", "YS5qcw==");
    expect(leadTab("review")?.label).toMatch(/Uncommitted changes|review\.gitGroup\.head/);
    expect(leadTab("review")?.label).toContain("a.js");
  });

  it("does not open Review when a file has no uncommitted changes", async () => {
    leaveLeadTab();
    const refresh = vi.fn();
    setReviewGit({
      diff: async () => ({ type: "git_command_failed", error: "stale path" }),
      refresh,
    });
    /** @type {CustomEvent[]} */
    const notices = [];
    const onNotice = (/** @type {Event} */ event) => {
      notices.push(/** @type {CustomEvent} */ (event));
    };
    document.addEventListener("spopi-preview-no-diff", onNotice);
    document.dispatchEvent(
      new CustomEvent("spopi-review-git-file", {
        detail: { path: "clean.js", group: "head", pathBytesBase64: "Y2xlYW4uanM=" },
      }),
    );
    await vi.waitFor(() => expect(notices).toHaveLength(1));
    document.removeEventListener("spopi-preview-no-diff", onNotice);
    expect(centerReviewOpen()).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
    expect(notices[0]?.detail).toMatchObject({ path: "clean.js" });
  });

  it("does not open Review when the project is not a Git repository", async () => {
    leaveLeadTab();
    setReviewGit({
      diff: async () => ({ type: "git_command_failed", error: "not a git repository" }),
    });
    /** @type {CustomEvent[]} */
    const notices = [];
    const onNotice = (/** @type {Event} */ event) => {
      notices.push(/** @type {CustomEvent} */ (event));
    };
    document.addEventListener("spopi-preview-no-diff", onNotice);
    document.dispatchEvent(
      new CustomEvent("spopi-review-git-file", {
        detail: { path: "notes.txt", group: "head", pathBytesBase64: "bm90ZXMudHh0" },
      }),
    );
    await vi.waitFor(() => expect(notices).toHaveLength(1));
    document.removeEventListener("spopi-preview-no-diff", onNotice);
    expect(centerReviewOpen()).toBe(false);
    expect(notices[0]?.detail).toMatchObject({ path: "notes.txt" });
  });

  it("drops a slower git diff that finishes after a later click", async () => {
    /** @type {(() => void) | undefined} */
    let releaseStaged;
    const diff = vi.fn((/** @type {string} */ group) => {
      if (group === "staged") {
        return new Promise((resolve) => {
          releaseStaged = () =>
            resolve({
              type: "git_diff",
              diff: { rawPatch: "@@ -1 +1 @@\n-a\n+stale-staged\n" },
            });
        });
      }
      return Promise.resolve({
        type: "git_diff",
        diff: { rawPatch: "@@ -1 +1 @@\n-a\n+from-changes\n" },
      });
    });
    setReviewGit({ diff });
    document.dispatchEvent(
      new CustomEvent("spopi-review-git-file", {
        detail: { path: "a.js", group: "staged", pathBytesBase64: "YQ==", status: "M" },
      }),
    );
    document.dispatchEvent(
      new CustomEvent("spopi-review-git-file", {
        detail: { path: "b.js", group: "changes", pathBytesBase64: "Yg==", status: "M" },
      }),
    );
    await vi.waitFor(() => expect(reviewPaneElement()?.textContent).toContain("from-changes"));
    releaseStaged?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(reviewPaneElement()?.textContent).toContain("from-changes");
    expect(reviewPaneElement()?.textContent).not.toContain("stale-staged");
  });

  it("n and p open the adjacent git row", async () => {
    const diff = vi.fn(async (_group, /** @type {string} */ pathBytesBase64) => ({
      type: "git_diff",
      diff: { rawPatch: `@@ -1 +1 @@\n-old\n+${pathBytesBase64}\n` },
    }));
    setReviewGit({
      diff,
      adjacent: (_group, _id, delta) =>
        delta > 0
          ? { path: "b.js", group: "untracked", pathBytesBase64: "Yg==", status: "A" }
          : { path: "a.js", group: "staged", pathBytesBase64: "YQ==", status: "M" },
    });
    document.dispatchEvent(
      new CustomEvent("spopi-review-git-file", {
        detail: { path: "a.js", group: "staged", pathBytesBase64: "YQ==", status: "M" },
      }),
    );
    await vi.waitFor(() => expect(reviewPaneElement()?.textContent).toContain("YQ=="));
    const next = reviewPaneElement()?.querySelectorAll(".spopi-review-step");
    next?.[next.length - 1]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() => expect(reviewPaneElement()?.textContent).toContain("Yg=="));
    expect(diff).toHaveBeenCalledWith("untracked", "Yg==");
  });
});
