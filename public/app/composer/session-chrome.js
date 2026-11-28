// ABOUTME: Paints the retry banner, guard chip, and status footer after each transcript update.
// ABOUTME: Session runtime calls this once; the transcript itself renders the turns.

import { paintRetryBanner } from "../chat/retry-banner.js";
import { registerTurnReview } from "../chat/turn-block.js";
import { noteRunWorking } from "../chat/turn-meta.js";
import { centerReviewOpen, centerSubagentOpen } from "../editor/center-mode.js";
import { paintAdaptiveCenter } from "../editor/center-paint.js";
import { openTurnReview } from "../editor/review-pane.js";
import { getLocale } from "../i18n/i18n.js";
import { missingWorkspace } from "../session/missing-workspace.js";
import { headerChromeRefs } from "../shell/chrome/chat.js";
import { filePreviewRefs } from "../shell/chrome/file-preview.js";
import { paintStatusFooter } from "../shell/status-footer.js";
import { paintGuardChip } from "./guard-chip.js";

registerTurnReview((turn) => openTurnReview(turn));

/** Last paint's inputs. Token updates that do not change them skip the DOM work. */
let chromeKey = "";

/**
 * @param {Element | null | undefined} node
 */
function nodeText(node) {
  return node instanceof Element ? node.textContent || "" : "";
}

/**
 * Every input the four painters read. Streaming text is not one of them.
 * @param {import("../chat/transcript-reducer.js").TranscriptState} state
 */
function sessionChromeKey(state) {
  const status = state.status || {};
  const retry = status.retry;
  const retryKey = retry
    ? [retry.message, retry.error, retry.attempt].map((part) => part ?? "").join("\u0001")
    : "";
  const keys = status.keys && typeof status.keys === "object" ? status.keys : {};
  const keyText = Object.keys(keys)
    .sort()
    .map((key) => `${key}=${keys[key] ?? ""}`)
    .join("\u0001");
  const turns = state.transcript?.turns;
  const files = turns?.length ? turns[turns.length - 1]?.files : null;
  const fileKey = Array.isArray(files) ? files.map((file) => file?.path || "").join("\n") : "";
  const preview = filePreviewRefs().panel;
  const header = headerChromeRefs();
  return [
    status.phase || "",
    retryKey,
    keyText,
    state.session?.title || "",
    fileKey,
    preview && !preview.classList.contains("collapsed") ? "1" : "0",
    centerReviewOpen() ? "1" : "0",
    centerSubagentOpen() ? "1" : "0",
    missingWorkspace()?.path || "",
    nodeText(header.workspaceIndicator),
    nodeText(header.gitBranch),
    getLocale(),
  ].join("\u0002");
}

/**
 * @param {import("../chat/transcript-reducer.js").TranscriptState | null | undefined} state
 */
export function paintSessionChrome(state) {
  if (!state) return;
  noteRunWorking(state.status?.running === true);
  const nextKey = sessionChromeKey(state);
  if (nextKey === chromeKey) return;
  chromeKey = nextKey;
  paintRetryBanner(state);
  paintGuardChip(state);
  paintStatusFooter(state.status?.keys);
  paintAdaptiveCenter(state);
}
