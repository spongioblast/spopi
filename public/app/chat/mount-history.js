// ABOUTME: Transcript history mount and snapshot hydration.
// ABOUTME: Hydrate feeds the session runtime, then reconciles the composer model and cost.

import { getLastModel } from "../composer/last-model-store.js";
import { registerQueueSendNow, registerQueueSteer } from "../composer/queued-messages.js";
import { extractAssistantError } from "../session/assistant-error.js";
import { reconcileSnapshotTarget } from "../session/bootstrap-target.js";
import { findLatestAssistantUsage } from "../session/context-usage.js";
import {
  logMessagesDom as logMessagesDomFor,
  summarizeMessageRoles,
} from "../session/session-log.js";
import { composerChromeRefs } from "../shell/chrome/composer.js";
import {
  captureExpandedProcessGroups,
  createProcessDetailsGroup,
  summarizeProcessGroup,
} from "../ui/process-group.js";
import { randomId } from "../utils/random-id.js";
import { currentPiFollowUpCount, restoreFollowUp, takeHeldFollowUpAt } from "./follow-up-hold.js";
import { createHistoryRenderer } from "./history-render.js";
import { runClockFromSnapshot } from "./live-clock.js";
import { mountedLiveStrip } from "./live-strip.js";
import { onNextSettled } from "./on-next-settled.js";
import { registerRetryAbort, registerRetryBanner } from "./retry-banner.js";
import { cancelQueuedMessage, interruptWithQueued } from "./stop-run.js";
import { rememberTurnProjectRoot } from "./turn-files.js";
import { registerRestoreAction, setRestoreMessages } from "./turn-meta.js";

let transcriptMarked = false;

function markFirstTranscript() {
  if (transcriptMarked) return;
  transcriptMarked = true;
  try {
    performance.mark("spopi:first-transcript");
  } catch {
    // performance is absent in some non-browser hosts
  }
}

/**
 * @typedef {import("./history-render.js").HistoryMessageRenderer} HistoryMessageRenderer
 * @typedef {import("./history-render.js").HistoryToolRenderer} HistoryToolRenderer
 * @typedef {import("./history-render.js").ProcessDetailsGroup} ProcessDetailsGroup
 *
 * @param {{
 *   workbench: {
 *     refreshPackages?: (() => void) | null,
 *     setContextMessages?: (messages: import("./history-render.js").HistoryEntry[]) => void,
 *   },
 *   messagesElement: HTMLElement,
 *   extensionUi: {
 *     flushForegroundQueue: () => Promise<void> | void,
 *     requeueForegroundPrompt: () => boolean,
 *   },
 *   messageRenderer: HistoryMessageRenderer,
 *   toolRenderer: HistoryToolRenderer,
 *   t: (key: string, params?: Record<string, unknown>) => string,
 *   getTarget: () => {
 *     sessionId: string,
 *     workspaceId?: string,
 *     instanceId?: string,
 *   },
 *   loadHistoryPage?: (workspaceId: string, sessionId: string, query: Record<string, unknown>) => Promise<unknown>,
 *   applyActiveSearchHighlight: (options?: { scrollToFirst?: boolean }) => number,
 *   getLiveProcessGroup: () => ProcessDetailsGroup | null,
 *   setLiveProcessGroup: (group: ProcessDetailsGroup | null) => void,
 *   getDiskHistoryFallback: () => { sessionId?: string, messages: unknown[] } | null | undefined,
 *   todoMirrorPanel: { hydrateFromMessages: (messages: unknown[]) => void },
 *   convNav: { rebuild: () => void },
 *   setStatus: (status: string, label?: string) => void,
 *   refreshPiPackages: () => Promise<unknown>,
 *   contextUsage: {
 *     setWorking: (working: boolean) => void,
 *     setCompacting: (compacting: boolean) => void,
 *     setUsage: (usage: unknown, contextWindow: unknown) => void,
 *   },
 *   composerModel: { contextWindow?: unknown },
 *   runtime: unknown,
 *   hydrateHeaderSessionStats: () => void,
 *   getProjectRoot?: () => Promise<string>,
 *   late: {
 *     adoptTarget: (target: unknown) => Promise<void> | void,
 *     dispatchSnapshot: (snapshot: {
 *       messages: import("./transcript-reducer.js").TranscriptMessage[],
 *       sequence?: number,
 *       streaming?: boolean,
 *       historyPage?: unknown,
 *     }) => void,
 *     updateComposerModel: (model: unknown) => void,
 *     updateComposerThinking: (level: unknown) => void,
 *     syncComposerWithPi: (options: { piModel?: unknown, inheritLastModel?: boolean }) => Promise<void> | void,
 *   },
 * }} options
 */
export function mountHistory({
  workbench,
  messagesElement,
  extensionUi,
  messageRenderer,
  toolRenderer,
  t,
  getTarget,
  loadHistoryPage,
  applyActiveSearchHighlight,
  getLiveProcessGroup,
  setLiveProcessGroup,
  getDiskHistoryFallback,
  todoMirrorPanel,
  convNav,
  setStatus,
  refreshPiPackages,
  contextUsage,
  composerModel,
  runtime,
  hydrateHeaderSessionStats,
  getProjectRoot,
  late,
}) {
  /**
   * @param {string} label
   * @param {Record<string, unknown>} [extra]
   */
  function logMessagesDom(label, extra = {}) {
    logMessagesDomFor(messagesElement, label, extra);
  }

  setRestoreMessages(messagesElement);
  registerRestoreAction((command) => {
    const request =
      /** @type {{ request?: (cmd: object, target: unknown, options?: object) => unknown }} */ (
        runtime
      ).request;
    if (!request) return;
    void request({ type: "prompt", message: command }, getTarget(), { idempotencyKey: randomId() });
  });

  const historyRenderer = createHistoryRenderer({
    workbench,
    messagesElement,
    extensionUi,
    messageRenderer,
    toolRenderer,
    captureExpandedProcessGroups,
    createProcessDetailsGroup,
    summarizeProcessGroup,
    logMessagesDom,
    t,
    getSessionId: () => getTarget().sessionId,
    loadHistoryPage: (/** @type {Record<string, unknown>} */ query) => {
      const target = getTarget();
      if (!target?.workspaceId || !target.sessionId || typeof loadHistoryPage !== "function") {
        return Promise.resolve(null);
      }
      return loadHistoryPage(target.workspaceId, target.sessionId, query);
    },
    applyActiveSearchHighlight,
    extractAssistantError,
    getLiveProcessGroup,
    setLiveProcessGroup,
  });
  const retryRoot = document.createElement("div");
  // The chat column is a two-row grid; a sibling of the messages would land in
  // an extra row under the composer.
  const inputArea = messagesElement.parentElement?.querySelector(":scope > .input-area");
  if (inputArea) inputArea.prepend(retryRoot);
  else messagesElement.before(retryRoot);
  registerRetryBanner(retryRoot, t);
  registerQueueSendNow((item) => {
    void sendQueuedNow(runtime, getTarget, item);
  });
  registerQueueSteer((item) => {
    void steerQueued(runtime, getTarget, item);
  });
  registerRetryAbort(() => {
    const request =
      /** @type {{ request?: (payload: object, target?: unknown) => Promise<unknown> }} */ (runtime)
        .request;
    if (request) void request({ type: "abort_retry" }, getTarget());
  });
  const {
    renderHistory,
    showLiveProcessIndicator,
    streamHost,
    releaseAnswer,
    adoptStreamingMessage,
    foldStepIntoLiveTurn,
    continueLiveTurnBelow,
    setLiveStep,
    finishLiveTurn,
  } = historyRenderer;

  /**
   * @param {unknown} snapshotMessages
   * @param {string} reason
   * @returns {unknown[]}
   */
  function chooseHydrationMessages(snapshotMessages, reason) {
    const target = getTarget();
    const diskHistoryFallback = getDiskHistoryFallback();
    const messages = Array.isArray(snapshotMessages) ? snapshotMessages : [];
    const fallbackMatches =
      diskHistoryFallback != null && diskHistoryFallback.sessionId === target.sessionId;
    const fallbackCount = fallbackMatches ? diskHistoryFallback.messages.length : 0;
    const source =
      fallbackMatches && messages.length < fallbackCount ? "disk-fallback" : "snapshot";
    console.info("[spopi] session load: hydrate message source", {
      reason,
      currentSessionId: target.sessionId,
      snapshotCount: messages.length,
      snapshotRoles: summarizeMessageRoles(messages),
      fallbackSessionId: diskHistoryFallback?.sessionId ?? null,
      fallbackCount,
      fallbackMatches,
      source,
    });
    return source === "disk-fallback" && diskHistoryFallback != null
      ? diskHistoryFallback.messages
      : messages;
  }

  /**
   * @param {{
   *   target?: { sessionId?: string, workspaceId?: string, instanceId?: string, [key: string]: unknown } | null,
   *   sequence?: number,
   *   state: {
   *     messages?: unknown,
   *     pi?: { isStreaming?: boolean, model?: unknown, thinkingLevel?: string, [key: string]: unknown } | null,
   *     compaction?: { status?: string, [key: string]: unknown } | null,
   *     [key: string]: unknown,
   *   },
   *   [key: string]: unknown,
   * }} snapshot
   */
  const hydrateFromSnapshot = async (snapshot) => {
    const target = getTarget();
    console.info("[spopi] session load: hydrate snapshot received", {
      currentSessionId: target.sessionId,
      snapshotTarget: snapshot?.target ?? null,
      snapshotCount: Array.isArray(snapshot?.state?.messages)
        ? snapshot.state.messages.length
        : null,
    });
    await late.adoptTarget(reconcileSnapshotTarget(target, snapshot.target));
    const diskHistory = getDiskHistoryFallback();
    const omitted = snapshot.state?.messagesOmitted === true;
    const diskPage =
      omitted && diskHistory != null && diskHistory.sessionId === target.sessionId
        ? diskHistory
        : null;
    const messages = diskPage
      ? (diskPage.messages ?? [])
      : chooseHydrationMessages(snapshot.state.messages, "snapshot");
    const pi = snapshot.state.pi ?? {};
    if (typeof getProjectRoot === "function") {
      const root = await getProjectRoot().catch(() => "");
      if (typeof root === "string" && root) rememberTurnProjectRoot(root);
    }
    const clock = runClockFromSnapshot(snapshot);
    late.dispatchSnapshot({
      messages: /** @type {import("./transcript-reducer.js").TranscriptMessage[]} */ (messages),
      sequence: typeof snapshot.sequence === "number" ? snapshot.sequence : 0,
      streaming: clock.running,
      historyPage: diskPage,
    });
    markFirstTranscript();
    todoMirrorPanel.hydrateFromMessages(messages);
    convNav.rebuild();
    setStatus(clock.running ? "working" : "connected");
    void refreshPiPackages().then(() => workbench.refreshPackages?.());
    contextUsage.setWorking(clock.running);
    if (pi.isStreaming) showLiveProcessIndicator();
    const live = mountedLiveStrip();
    if (clock.running) {
      // No run start on the snapshot: count from the switch instead of the prompt.
      live?.begin(clock.startedAt ?? Date.now());
      live?.show(t("chat.live.working"));
    } else {
      live?.hide();
    }
    contextUsage.setCompacting(snapshot.state.compaction?.status === "running");
    // Fresh sessions (no history) show the stored last model straight away so the
    // composer never flashes pi's built-in default; the sync then switches Pi to it
    // and repaints from what Pi reports. Sessions with history keep Pi's own model.
    const fresh = messages.length === 0;
    const storedModel = fresh ? getLastModel() : null;
    late.updateComposerModel(
      storedModel
        ? { provider: storedModel.provider, id: storedModel.modelId }
        : (pi.model ?? null),
    );
    late.updateComposerThinking(pi.thinkingLevel ?? "off");
    void late.syncComposerWithPi({ piModel: pi.model ?? null, inheritLastModel: fresh });
    contextUsage.setUsage(findLatestAssistantUsage(messages), composerModel.contextWindow);
    hydrateHeaderSessionStats();
    // Flush queued extension prompts after rendering is settled so inline cards
    // are not immediately destroyed by a subsequent renderHistory() clear.
    await extensionUi.flushForegroundQueue();
    logMessagesDom("hydrate snapshot rendered", {
      sessionId: target.sessionId,
      renderedCount: messages.length,
    });
    requestAnimationFrame(() => {
      logMessagesDom("hydrate snapshot rendered after frame", {
        sessionId: target.sessionId,
        renderedCount: messages.length,
      });
    });
  };

  return {
    renderHistory,
    showLiveProcessIndicator,
    streamHost,
    releaseAnswer,
    adoptStreamingMessage,
    foldStepIntoLiveTurn,
    continueLiveTurnBelow,
    setLiveStep,
    finishLiveTurn,
    hydrateFromSnapshot,
    logMessagesDom,
  };
}

/**
 * @param {unknown} runtime
 * @returns {{ request: (payload: object, target?: unknown, opts?: unknown) => Promise<unknown> }}
 */
function requestOf(runtime) {
  const request =
    /** @type {{ request?: (payload: object, target?: unknown, opts?: unknown) => Promise<unknown> }} */ (
      runtime
    ).request;
  if (!request) throw new Error("Runtime request is unavailable");
  return { request: request.bind(runtime) };
}

/**
 * @param {unknown} target
 */
function sessionIdOf(target) {
  return target && typeof target === "object" && "sessionId" in target
    ? String(/** @type {{ sessionId?: string }} */ (target).sessionId ?? "")
    : "";
}

/**
 * Steer one queued follow-up into the running turn. A held row keeps its images.
 * Pi's own follow-up is removed first, then sent as a steer.
 * @param {unknown} runtime
 * @param {() => unknown} getTarget
 * @param {{ kind?: string, index?: number, message?: string }} item
 */
async function steerQueued(runtime, getTarget, item) {
  const target = getTarget();
  const sessionId = sessionIdOf(target);
  const local = (item.index ?? -1) - currentPiFollowUpCount();
  const taken =
    item?.kind === "follow_up" ? takeHeldFollowUpAt(sessionId, local, item.message) : undefined;
  const { request } = requestOf(runtime);
  if (taken) {
    try {
      await request(
        {
          type: "steer",
          message: taken.message,
          ...(taken.images?.length ? { images: taken.images } : {}),
        },
        target,
        { idempotencyKey: randomId() },
      );
    } catch (error) {
      restoreFollowUp(sessionId, taken);
      console.error("[queue] steer failed", error);
    }
    return;
  }
  try {
    await cancelQueuedMessage(
      /** @type {Parameters<typeof cancelQueuedMessage>[0]} */ ({
        runtime,
        target,
        item,
        randomId,
      }),
    );
    await request({ type: "steer", message: String(item.message ?? "") }, target, {
      idempotencyKey: randomId(),
    });
  } catch (error) {
    console.error("[queue] steer failed", error);
  }
}

/**
 * Send now on a held row. Exported so an idle session after reload can be tested.
 * @param {unknown} runtime
 * @param {() => unknown} getTarget
 * @param {{ kind?: string, index?: number, message?: string, images?: unknown[] }} item
 */
export async function sendQueuedNow(runtime, getTarget, item) {
  const target = getTarget();
  const sessionId = sessionIdOf(target);
  const local = (item.index ?? -1) - currentPiFollowUpCount();
  const taken =
    item?.kind === "follow_up" ? takeHeldFollowUpAt(sessionId, local, item.message) : undefined;
  let restored = false;
  try {
    await interruptWithQueued(
      /** @type {Parameters<typeof interruptWithQueued>[0]} */ ({
        runtime,
        target,
        item: taken ? { ...item, message: taken.message, images: taken.images } : item,
        force: Boolean(taken),
        randomId,
        waitSettled: () =>
          new Promise((resolve) => {
            const timer = setTimeout(resolve, 5000);
            onNextSettled(() => {
              clearTimeout(timer);
              resolve(undefined);
            });
          }),
        onFailed: (text) => {
          if (taken) {
            restoreFollowUp(sessionId, taken);
            restored = true;
            return;
          }
          const input = composerChromeRefs().messageInput;
          if (!(input instanceof HTMLTextAreaElement)) return;
          const draft = input.value.trim();
          input.value = draft ? `${draft}\n\n${text}` : text;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        },
      }),
    );
  } catch (error) {
    if (taken && !restored) restoreFollowUp(sessionId, taken);
    console.error("[queue] send now failed", error);
  }
}
