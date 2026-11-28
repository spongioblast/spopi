// ABOUTME: Commit, push, pull, and discard actions for the Git panel.
// ABOUTME: The panel view stays in git-panel.js and paints the status tree.

import { t } from "../i18n/i18n.js";
import { trapModal } from "../ui/dialog.js";
import { openGitBranchMenu } from "./git-branch-menu.js";
import {
  beginIdentityEdit,
  createIdentityState,
  isIdentityError,
  mountCommitIdentity,
} from "./git-commit-identity.js";
import { confirmGitAction } from "./git-confirm-dialog.js";
import { openRemoteDialog } from "./git-remote-dialog.js";
import { appendAmendCheckbox } from "./git-toolbar.js";

/**
 * @typedef {any} GitEntry
 * @typedef {any} GitAiSnapshot
 * @typedef {any} GitWriteOperation
 */

/** @type {any} */
export const gitPanelActions = {
  /**
   * @param {GitEntry[]} [entries]
   * @param {string | null} [contextGroup]
   */
  async discard(entries = [], contextGroup = null) {
    if (!entries.length) return null;
    const untracked = contextGroup === "untracked";
    const confirmed = await confirmGitAction({
      message: untracked
        ? t("git.deleteUntrackedConfirm", { count: entries.length })
        : t("git.discardConfirm", { count: entries.length }),
      confirmLabel: untracked ? t("git.deleteUntracked") : t("git.discard"),
    });
    if (!confirmed) return null;
    return this.write("discard", entries, contextGroup);
  },
  requestAiCommitMessage() {
    if (
      !this.snapshot ||
      this.snapshot.counts?.staged === 0 ||
      /** @type {number} */ (this.snapshot.counts?.conflicted) > 0
    )
      return null;
    this.aiError = null;
    const requestId = this.client?.aiCommitMessage();
    this.pendingAiRequestId = requestId || null;
    return requestId;
  },
  /**
   * @param {GitAiSnapshot | null | undefined} snapshot
   * @param {string | null | undefined} message
   */
  applyAiResult(snapshot, message) {
    this.pendingAiRequestId = null;
    this.aiSnapshot = snapshot || null;
    this.commitMessage = message || "";
    this.aiError = null;
    this.identityState = createIdentityState();
    this.openCommitDialog();
  },
  /** @param {unknown} error */
  applyAiFailure(error) {
    this.pendingAiRequestId = null;
    // An AI failure still opens the commit dialog with an empty message so the
    // user can write one. Without an AI result, bind the commit to the status
    // the panel is showing.
    if (!this.aiSnapshot && this.snapshot) {
      this.aiSnapshot = {
        headState: this.snapshot.headState,
        headOid: this.snapshot.headOid ?? null,
        indexTreeOid: this.snapshot.indexTreeOid ?? null,
      };
    }
    this.commitMessage = this.commitMessage || "";
    this.aiError = /** @type {string} */ (error || t("git.aiFailed"));
    this.identityState = createIdentityState();
    this.openCommitDialog();
  },
  applyPartialConfirmation() {
    this.pendingConfirmPartial = true;
    // The first commit attempt was accepted-but-pending, not failed. End the
    // in-progress state so the dialog becomes editable and the submit button
    // is re-enabled for the user to confirm.
    this.commitInProgress = false;
    if (this.commitDialog) {
      this.openCommitDialog();
    }
  },
  openCommitDialog() {
    if (!this.aiSnapshot) return;
    this.closeCommitDialog();
    const overlay = document.createElement("div");
    overlay.className = "ui-overlay git-commit-dialog-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-labelledby", "git-commit-dialog-title");
    const dialog = document.createElement("div");
    dialog.className = "ui-dialog git-commit-dialog";
    const title = document.createElement("h3");
    title.id = "git-commit-dialog-title";
    title.className = "dialog-title";
    title.textContent = t("git.commit");
    dialog.append(title);
    if (!this.identityState) this.identityState = createIdentityState();
    const identity = mountCommitIdentity({
      state: this.identityState,
      service: this.identity,
      onPaint: () => this.updateCommitDialogState(),
    });
    dialog.append(identity.element);
    if (this.aiError) {
      const error = document.createElement("p");
      error.className = "git-commit-error";
      error.setAttribute("role", "alert");
      error.textContent = this.aiError;
      dialog.append(error);
    }
    if (this.pendingConfirmPartial) {
      const notice = document.createElement("p");
      notice.className = "git-commit-confirmation";
      notice.textContent = t("git.confirmationRequired");
      dialog.append(notice);
    }
    const textarea = document.createElement("textarea");
    textarea.className = "ui-textarea git-commit-textarea";
    textarea.value = this.commitMessage || "";
    textarea.setAttribute("aria-label", t("git.commitMessageLabel"));
    textarea.placeholder = t("git.commitMessageLabel");
    textarea.rows = 6;
    textarea.addEventListener("input", () => {
      this.commitMessage = textarea.value;
      this.updateCommitDialogState();
    });
    dialog.append(textarea);
    const footer = document.createElement("div");
    footer.className = "git-commit-footer";
    appendAmendCheckbox(footer, this, this.snapshot);
    const actions = document.createElement("div");
    actions.className = "dialog-actions git-commit-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "ui-button ui-button--secondary";
    cancel.textContent = t("git.cancel");
    cancel.addEventListener("click", () => this.closeCommitDialog());
    const submit = document.createElement("button");
    submit.type = "button";
    submit.textContent = t("git.commit");
    submit.className = "ui-button ui-button--primary git-commit-submit";
    submit.addEventListener("click", () => {
      this.commitMessage = textarea.value;
      void this.submitCommit();
    });
    actions.append(cancel, submit);
    footer.append(actions);
    dialog.append(footer);
    overlay.append(dialog);
    overlay.addEventListener("click", () => {
      // Commit dialog is modal: do not close on overlay click. The user
      // must explicitly cancel or submit.
    });
    document.body.append(overlay);
    this.commitDialog = {
      overlay,
      textarea,
      submit,
      identity,
      unbindEscape: trapModal(overlay, { onClose: () => this.closeCommitDialog() }),
    };
    textarea.focus();
    this.updateCommitDialogState();
  },
  closeCommitDialog() {
    if (!this.commitDialog) return;
    this.commitDialog.unbindEscape?.();
    this.commitDialog.overlay.remove();
    this.commitDialog = null;
  },
  updateCommitDialogState() {
    if (!this.commitDialog) return;
    this.commitDialog.textarea.disabled = this.commitInProgress;
    this.commitDialog.submit.disabled =
      this.commitInProgress ||
      this.identityState?.loading ||
      this.identityState?.saving ||
      !this.commitDialog.textarea.value.trim();
    this.commitDialog.submit.textContent = this.commitInProgress
      ? t("git.committing")
      : t("git.commit");
  },
  /** @param {unknown} inProgress */
  setCommitInProgress(inProgress) {
    this.commitInProgress = Boolean(inProgress);
    if (inProgress) this.updateCommitDialogState();
    else this.closeCommitDialog();
  },
  /**
   * @param {{
   *   status?: string,
   *   error?: string,
   *   requestId?: string,
   *   [key: string]: unknown,
   * } | null | undefined} result
   */
  applyCommitResult(result) {
    const status = result?.status;
    if (status === "succeeded") {
      this.setCommitInProgress(false);
      this.aiSnapshot = null;
      this.commitMessage = "";
      this.pendingConfirmPartial = false;
      this.pendingCommitRequestId = null;
      return;
    }
    // failed / outcomeUnknown: end the spinner but keep the user's message so
    // they can read the error and retry. Keep the HEAD and index the dialog
    // is bound to, unless the staged files themselves moved.
    this.commitInProgress = false;
    this.pendingCommitRequestId = null;
    if (result?.error === "staged changed") {
      this.pendingConfirmPartial = false;
      void this.noteStagedChanged();
      return;
    }
    if (status === "outcomeUnknown") {
      this.aiError = t("git.outcomeUnknown");
    } else if (!this.showIdentityProblem(result?.error)) {
      this.aiError = result?.error || t("git.aiFailed");
    }
    if (this.commitDialog) this.openCommitDialog();
  },
  /** @param {unknown} error */
  applyCommitFailure(error) {
    // A commit failure must not leave the dialog permanently disabled. End the
    // in-progress state, drop the request, and keep the user's message.
    this.commitInProgress = false;
    this.pendingCommitRequestId = null;
    this.pendingConfirmPartial = false;
    if (error === "staged changed") {
      void this.noteStagedChanged();
      return;
    }
    if (!this.showIdentityProblem(error)) {
      this.aiError = /** @type {string} */ (error || t("git.aiFailed"));
    }
    if (this.commitDialog) this.openCommitDialog();
  },
  /** Refresh the commit's HEAD and index, and tell the user the stage moved. */
  async noteStagedChanged() {
    this.aiError = t("git.stagedChanged");
    if (this.commitDialog) this.openCommitDialog();
    const frame = await this.client?.sendAndAwait?.({ type: "status" });
    const snapshot =
      frame && typeof frame === "object" && "snapshot" in frame
        ? /** @type {{ snapshot?: { headState?: string, headOid?: string | null, indexTreeOid?: string | null } }} */ (
            frame
          ).snapshot
        : null;
    if (snapshot && typeof snapshot === "object" && this.aiSnapshot) {
      this.aiSnapshot = {
        headState: snapshot.headState,
        headOid: snapshot.headOid ?? null,
        indexTreeOid: snapshot.indexTreeOid ?? null,
      };
    }
  },
  /** A name and email typed into the dialog go to Git's config before the commit runs. */
  async submitCommit() {
    const dialog = this.commitDialog;
    if (!dialog || this.commitInProgress) return null;
    dialog.submit.disabled = true;
    const saved = await dialog.identity.save();
    if (this.commitDialog !== dialog) return null;
    if (!saved) {
      this.updateCommitDialogState();
      return null;
    }
    if (this.aiError === t("git.identityMissing")) this.aiError = null;
    return this.commit();
  },
  /** @param {unknown} error */
  showIdentityProblem(error) {
    if (!isIdentityError(error)) return false;
    beginIdentityEdit(this.identityState);
    this.aiError = t("git.identityMissing");
    return true;
  },
  /**
   * @param {string} [message]
   * @this {any}
   */
  commit(message = this.commitMessage) {
    if (!this.aiSnapshot || !String(message ?? "").trim()) return null;
    this.setCommitInProgress(true);
    const requestId = this.client?.commit({
      message,
      expectedHeadOid: this.aiSnapshot.headOid ?? null,
      expectedIndexTreeOid: this.aiSnapshot.indexTreeOid ?? null,
      confirmPartial: this.pendingConfirmPartial === true,
      amend: this.amend === true,
    });
    this.pendingCommitRequestId = requestId || null;
    return requestId;
  },
  push() {
    if (this.pushInProgress) return null;
    // Clear the previous outcome first so a retry never renders a stale error
    // next to an in-flight push.
    this.pushError = null;
    this.pushInProgress = true;
    const requestId = this.client?.push();
    this.pendingPushRequestId = requestId || null;
    if (!requestId) this.pushInProgress = false;
    this.render();
    return requestId;
  },
  /** @param {unknown} inProgress */
  setPushInProgress(inProgress) {
    this.pushInProgress = Boolean(inProgress);
    this.render();
  },
  /**
   * @param {{
   *   status?: string,
   *   error?: string,
   *   [key: string]: unknown,
   * } | null | undefined} result
   */
  applyPushResult(result) {
    this.pushInProgress = false;
    this.pendingPushRequestId = null;
    this.pushError = result?.status === "succeeded" ? null : this.pushErrorText(result?.error);
    this.render();
  },
  /** Map the backend's stable failure codes onto localized copy, and pass
   *  git's own stderr through unchanged when there is no code for it.
   * @param {unknown} error
   * @returns {string}
   */
  pushErrorText(error) {
    if (error === "push_detached_head") return t("git.pushDetachedHead");
    if (error === "push_no_remote") return t("git.pushNoRemote");
    if (error === "pull_no_upstream") return t("git.pullNoUpstream");
    if (error === "busy") return t("git.pushBusy");
    if (error === "stale path") return t("git.stalePath");
    const text = typeof error === "string" ? error.trim() : "";
    return text || t("git.pushFailed");
  },
  fetch() {
    this.remoteError = null;
    this.remoteInProgress = true;
    const requestId = this.client?.fetch();
    if (!requestId) this.remoteInProgress = false;
    this.render();
    return requestId;
  },
  pull() {
    this.remoteError = null;
    this.remoteInProgress = true;
    const requestId = this.client?.pull();
    if (!requestId) this.remoteInProgress = false;
    this.render();
    return requestId;
  },
  initializeRepository() {
    if (this.initInProgress) return null;
    this.initError = "";
    this.initInProgress = true;
    const requestId = this.client?.init();
    this.pendingInitRequestId = requestId || null;
    if (!requestId) this.initInProgress = false;
    this.render();
    return requestId;
  },
  /** @param {unknown} error */
  applyInitFailure(error) {
    this.initInProgress = false;
    this.pendingInitRequestId = null;
    this.initError = typeof error === "string" && error.trim() ? error.trim() : t("git.initFailed");
    this.render();
  },
  /** @param {unknown} error */
  applyRemoteError(error) {
    this.remoteInProgress = false;
    this.remoteError = this.pushErrorText(error);
    this.render();
  },
  /** @param {Event} event */
  openBranchMenu(event) {
    return openGitBranchMenu({
      event,
      client: this.client,
      onError: (error) => this.applyRemoteError(error),
      onEditRemote: (remote) => this.openRemoteDialog(remote),
    });
  },
  /** @param {import("./git-remote-dialog.js").GitRemote | null} [remote] */
  openRemoteDialog(remote = null) {
    const snapshot = this.snapshot;
    return openRemoteDialog({
      client: this.client,
      remote,
      canPublish: !remote && Boolean(snapshot?.branch) && !snapshot?.upstream,
      onPublish: () => this.push(),
    });
  },
  /**
   * @param {string} operation
   * @param {GitEntry[]} [entries]
   * @param {string | null} [contextGroup]
   */
  write(operation, entries = [], contextGroup = null) {
    // The caller supplies the group context (the group the user clicked in).
    // Do NOT expand a partial-stage entry into all its groups: staging from
    // the Changes group must send group="changes", not also "staged".
    const selected = entries
      .map((entry) => ({
        group: contextGroup || this.groupsFor(entry)[0],
        pathBytesBase64: entry.pathBytesBase64,
        originalPathBytesBase64: entry.originalPathBytesBase64 ?? null,
        xy: entry.xy ?? null,
        entryKind: entry.entryKind,
        submodule: entry.submodule ?? null,
      }))
      .filter((entry) => entry.pathBytesBase64 && entry.entryKind);
    /** @type {Record<GitWriteOperation, Set<string>>} */
    const allowedGroups = {
      stage: new Set(["changes", "untracked", "conflicted"]),
      unstage: new Set(["staged"]),
      discard: new Set(["changes", "untracked"]),
    };
    if (operation !== "stage" && operation !== "unstage" && operation !== "discard") return null;
    if (
      !this.snapshot ||
      selected.length === 0 ||
      !allowedGroups[operation] ||
      selected.some((entry) => !allowedGroups[operation].has(entry.group || ""))
    )
      return null;
    return this.client?.write(operation, selected);
  },
};
