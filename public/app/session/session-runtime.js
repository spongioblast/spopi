// ABOUTME: One session runtime per window: transcript state plus start and switch.
// ABOUTME: RPC commands and snapshot hydration go through this store.

import { heldFollowUps, onHeldFollowUps } from "../chat/follow-up-hold.js";
import { watchTranscript } from "../chat/history-render.js";
import { mountedLiveStrip } from "../chat/live-strip.js";
import { mountedPiExitBanner } from "../chat/pi-exit-banner.js";
import { emptyTranscriptState, reduceSession } from "../chat/transcript-reducer.js";
import { renderQueuedMessages } from "../composer/queued-messages.js";
import { paintSessionChrome } from "../composer/session-chrome.js";
import {
  openDraftIsEmpty,
  rekeyOpenDraft,
  restoreOpenDraft,
  saveOpenDraft,
} from "../composer/session-drafts.js";
import { resetReview } from "../editor/review-pane.js";
import { uiStore } from "../storage/ui-store.js";
import { resolveBootstrapTarget } from "../transport/bootstrap-target.js";
import { flushStreamingMessage } from "../ui/message-renderer.js";
import {
  clearMissingWorkspace,
  rememberHiddenLocal,
  showMissingWorkspace,
} from "./missing-workspace.js";
import { summarizeMessageRoles } from "./session-log.js";
import { switchSessionTo } from "./switch-session.js";
import { handOffProjectOnLeave, takeLeftProject } from "./window-project.js";
import { loadOpenedPage } from "./workspace-actions.js";

const BLOCKING_EXTENSION_UI = new Set(["select", "confirm", "input", "editor"]);

/**
 * @typedef {{ workspaceId: string, sessionId: string, instanceId?: string }} SessionTarget
 *
 * @typedef {{ workspaceId: string, sessionId: string, name?: string }} SessionRoute
 *
 * @typedef {import("../chat/transcript-reducer.js").SessionAction} SessionRuntimeAction
 *
 * @typedef {(next: ReturnType<typeof emptyTranscriptState>, action: SessionRuntimeAction) => void} SessionRuntimeSubscriber
 *
 * @typedef {{
 *   setActive: (sessionId: string) => void,
 *   load: (opts?: { quiet?: boolean }) => Promise<unknown>,
 *   setStreaming: (sessionId: string | undefined, streaming: boolean) => void,
 *   setNeedsInput?: (sessionId: string | undefined, on: boolean) => void,
 *   rekeyStatus?: (fromId: string, toId: string) => void,
 *   markUnread: (sessionId: string | undefined) => void,
 *   setSessionName: (sessionId: string | undefined, name: unknown) => void,
 *   render?: () => void,
 * }} SessionSidebarLike
 *
 * @typedef {{
 *   target: SessionTarget,
 *   snapshotInFlight: boolean,
 *   snapshotPending?: boolean,
 *   snapshotEpoch?: number,
 *   snapshotFollowUp?: boolean,
 *   replayBufferedFrames?: (sequence: number) => Promise<void> | void,
 *   clearBufferedFrames?: () => void,
 *   commandCatalog: unknown,
 *   diskHistoryFallback: {
 *     sessionId: string,
 *     messages: unknown[],
 *     paged?: boolean,
 *     messageCount?: number,
 *     lastEntryId?: string,
 *     usersBefore?: number,
 *     turnsBefore?: number,
 *   } | null,
 *   navigationGeneration: number,
 *   configGatewayTargetReady: boolean,
 *   infoTreeSeq: number,
 *   streamingElement: unknown,
 *   streamingStartedAt: number | null,
 *   liveProcessGroup: unknown,
 *   sidebar: SessionSidebarLike | null | undefined,
 *   slashMenu: { update: () => void },
 *   headerStatusBar?: { reset?: () => void },
 *   infoSidebar?: { classList: { contains: (name: string) => boolean } } | null,
 *   runtime: {
 *     request: (cmd: Record<string, unknown>, target: SessionTarget | unknown) => Promise<{
 *       response?: { data?: { commands?: unknown[] } },
 *     }> | unknown,
 *     snapshot: (sessionId: string, hint?: { messageCount?: number, lastEntryId?: string }) => Promise<unknown>,
 *   },
 *   deliverFollowUp?: (sessionId: string | undefined, target: unknown) => Promise<unknown>,
 *   adapter: {
 *     ready: () => Promise<void> | void,
 *     subscribeTarget: (target: SessionTarget) => void,
 *   },
 *   data: {
 *     readSessionMessages: (
 *       workspaceId: string,
 *       sessionId: string,
 *       range?: Record<string, unknown>,
 *     ) => Promise<{ messages?: unknown[], totalMessages?: number, messageCount?: number, lastEntryId?: string, usersBefore?: number, turnsBefore?: number, totalUsers?: number, totalTurns?: number } | null | undefined>,
 *     workspaceInfo?: (workspaceId: string) => Promise<{ info?: { path?: string } } | null | undefined>,
 *   },
 *   history: History,
 *   convNav: { rebuild: () => void },
 *   extensionUi: {
 *     setForegroundSession: (sessionId: string, opts?: { flush?: boolean }) => Promise<void> | void,
 *     flushForegroundQueue: () => Promise<void> | void,
 *     handle?: (target: SessionTarget, request: unknown) => Promise<void> | void,
 *     hasPending?: (sessionId: string) => boolean,
 *     setPendingListener?: (listener: (sessionId: string, pending: boolean) => void) => void,
 *     rekeySession?: (fromId: string, toId: string) => void,
 *   },
 *   input: { focus: () => void },
 *   composerAutoResize: { sync: () => void },
 *   queuedMessages: HTMLElement | null | undefined,
 *   todoMirrorPanel: { clear: () => void },
 *   extensionWidgets: { clear: () => void },
 *   customUiPanel: { close: (opts?: { notifyExtension?: boolean }) => void },
 *   filePreviewFollow: { clear: () => void },
 *   assistantMessageStream: { reset: () => void },
 *   files: { hooks: { onWorkspaceChange: (workspaceId: string) => unknown } },
 *   config: { call: (op: string, params?: unknown) => unknown },
 *   control: { sweepProject?: (path: string) => Promise<unknown> },
 *   sessionUiState: {
 *     loadProfile: () => Promise<{ provider?: string, modelId?: string, thinkingLevel?: unknown } | null | undefined>,
 *   },
 *   infoPanel?: { updateTree: (tree: { entries: unknown[], leafId: null }) => void },
 *   route: SessionRoute,
 *   setStatus: (status: string) => void,
 *   showError: (error: unknown) => void,
 *   renderHistory?: (messages: unknown[]) => unknown,
 *   hydrateFromSnapshot: (snapshot: unknown) => Promise<void> | void,
 *   resolveConfigGatewayReady: () => void,
 *   cancelQueueItem: (item?: unknown) => void,
 *   reorderQueueItem: (item: unknown, to: number) => void,
 *   syncSessionInfo: () => void,
 *   hydrateHeaderSessionStats: () => void,
 *   updateComposerModel: (model: { provider?: string, id?: string }) => void,
 *   updateComposerThinking: (level: unknown) => void,
 *   syncComposerWithPi: (options: { piModel?: unknown, inheritLastModel?: boolean }) => Promise<void> | void,
 *   refreshInfoPanel: (opts?: { refreshWorkspace?: boolean }) => unknown,
 *   mountProjectHeader: (opts: { data: unknown, workspaceId: string }) => Promise<unknown>,
 *   loadAvailableModels: () => Promise<unknown>,
 *   spawnSessionViaHost: (workspaceId?: string) => Promise<unknown>,
 *   openSessionInProjectViaHost: (session: unknown) => Promise<void> | void,
 *   buildCommandCatalog: (opts: { commands: unknown[] }) => unknown,
 *   commandCompatibility: { prune: (values: unknown) => void },
 *   activeSearchQuery?: string,
 *   mountSessionSidebar: (opts: Record<string, unknown>) => SessionSidebarLike | null | undefined,
 *   createSessionSelectionHandler: unknown,
 *   SessionSidebar: unknown,
 *   mountSessionSearchDialog: unknown,
 *   createSessionViaHost: unknown,
 *   applyActiveSearchHighlight: unknown,
 *   replaceTemporarySessionRoute: (
 *     history: History,
 *     workspaceId: string,
 *     fromSessionId: string,
 *     toSessionId: string,
 *   ) => void,
 * }} SessionRuntimeDeps
 *
 * Session start and switch. `deps` is read when a call runs, after app.js has
 * finished initializing.
 * @param {SessionRuntimeDeps} deps
 */
export function createSessionRuntime(deps) {
  deps.extensionUi?.setPendingListener?.((sessionId, pending) => {
    deps.sidebar?.setNeedsInput?.(sessionId, pending);
  });
  let state = emptyTranscriptState();
  /** @type {Set<SessionRuntimeSubscriber>} */
  const subscribers = new Set();
  let lastHistoryResult = false;

  function getState() {
    return state;
  }

  /**
   * @param {SessionRuntimeSubscriber} fn
   */
  function subscribe(fn) {
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  }

  /**
   * @param {SessionRuntimeAction} action
   */
  function dispatch(action) {
    const previous = state;
    state = reduceSession(state, action, deps.target);
    // A frame only advances the sequence; nothing on screen depends on it.
    if (action?.type === "frame") return state;
    if (previous.queue !== state.queue) paintQueue();
    paintSessionChrome(state);
    for (const fn of subscribers) fn(state, action);
    return state;
  }

  function isWorking() {
    return state.status.running;
  }

  function paintQueue() {
    const queue = state.queue ?? {};
    const steering = Array.isArray(queue.steering) ? queue.steering : [];
    const followUp = Array.isArray(queue.followUp) ? queue.followUp : [];
    renderQueuedMessages(
      deps.queuedMessages,
      { steering, followUp: [...followUp, ...heldFollowUps(deps.target?.sessionId)] },
      {
        onCancel: deps.cancelQueueItem,
        onReorder: deps.reorderQueueItem,
      },
    );
  }

  onHeldFollowUps(() => paintQueue());
  // Restored held rows are already in memory before the first queue event.
  paintQueue();

  function targetOf() {
    return deps.target;
  }

  const commands = {
    /**
     * @param {unknown} message
     */
    prompt(message) {
      return deps.runtime.request({ type: "prompt", message }, targetOf());
    },
    abort() {
      return deps.runtime.request({ type: "abort" }, targetOf());
    },
    /**
     * @param {unknown} model
     */
    setModel(model) {
      return deps.runtime.request({ type: "set_model", model }, targetOf());
    },
    cycleThinking() {
      return deps.runtime.request({ type: "cycle_thinking_level" }, targetOf());
    },
    compact() {
      return deps.runtime.request({ type: "compact" }, targetOf());
    },
    /**
     * @param {unknown} entryId
     */
    fork(entryId) {
      return deps.runtime.request({ type: "fork", entryId }, targetOf());
    },
  };

  /**
   * @param {import("../chat/transcript-reducer.js").TranscriptMessage[]} messages
   * @param {unknown} [historyPage]
   */
  function renderThroughStore(messages, historyPage) {
    dispatch({ type: "snapshot", messages, historyPage });
    return lastHistoryResult;
  }

  /**
   * @param {string} sessionId
   * @param {{ messages?: unknown[], totalMessages?: number, totalUsers?: number, totalTurns?: number, usersBefore?: number, turnsBefore?: number, messageCount?: number, lastEntryId?: string } | null | undefined} frame
   */
  function pageFromDisk(sessionId, frame) {
    const messages = Array.isArray(frame?.messages) ? frame.messages : [];
    const paged = typeof frame?.totalMessages === "number";
    return {
      sessionId,
      messages,
      paged,
      usersBefore: frame?.usersBefore ?? 0,
      turnsBefore: frame?.turnsBefore ?? 0,
      totalMessages: frame?.totalMessages ?? messages.length,
      totalUsers: frame?.totalUsers ?? 0,
      totalTurns: frame?.totalTurns ?? 0,
      messageCount: frame?.messageCount ?? messages.length,
      lastEntryId: typeof frame?.lastEntryId === "string" ? frame.lastEntryId : "",
    };
  }

  function diskSnapshotHint() {
    const page = deps.diskHistoryFallback;
    if (!page || page.sessionId !== deps.target?.sessionId) return undefined;
    if (typeof page.messageCount !== "number") return undefined;
    return {
      messageCount: page.messageCount,
      ...(page.lastEntryId ? { lastEntryId: page.lastEntryId } : {}),
    };
  }

  if (typeof deps.renderHistory === "function") {
    watchTranscript(
      {
        subscribe,
        get lastHistoryResult() {
          return lastHistoryResult;
        },
        set lastHistoryResult(value) {
          lastHistoryResult = value;
        },
      },
      deps.renderHistory,
    );
  }

  /**
   * @param {{ workspaceId?: string, sessionId?: string }} currentRoute
   * @returns {Promise<unknown>}
   */
  async function requestBootstrapTarget(currentRoute) {
    const query = new URLSearchParams({
      workspaceId: /** @type {string} */ (currentRoute.workspaceId),
      sessionId: /** @type {string} */ (currentRoute.sessionId),
    });
    const response = await fetch(`/v2/bootstrap?${query}`);
    if (!response.ok) {
      /** @type {Error & { status?: number, code?: string }} */
      const error = new Error("This SPOPI runtime is stopped or unavailable");
      error.status = response.status;
      const body = /** @type {{ error?: { code?: unknown } } | null} */ (
        await response.json().catch(() => null)
      );
      if (typeof body?.error?.code === "string") error.code = body.error.code;
      throw error;
    }
    return /** @type {Promise<unknown>} */ (response.json());
  }

  /**
   * @param {SessionRoute | { workspaceId?: string, sessionId?: string }} currentRoute
   * @param {{ replaceMissing?: boolean }} [options]
   * @returns {Promise<SessionTarget>}
   */
  async function loadBootstrapTarget(currentRoute, { replaceMissing = false } = {}) {
    return /** @type {Promise<SessionTarget>} */ (
      resolveBootstrapTarget({
        route: currentRoute,
        requestTarget: requestBootstrapTarget,
        spawnTemporarySession: deps.spawnSessionViaHost,
        replaceMissing,
      })
    );
  }

  let diskReadySettled = false;
  /** @type {(value?: unknown) => void} */
  let resolveDiskReady = () => {};
  const diskReady = new Promise((resolve) => {
    resolveDiskReady = resolve;
  });
  function finishDiskGate() {
    if (diskReadySettled) return;
    diskReadySettled = true;
    resolveDiskReady();
  }

  /**
   * @param {number} [epoch]
   */
  async function hydrateSnapshot(epoch = deps.snapshotEpoch ?? 0) {
    // A connect-time snapshot would pull every entry before the disk tail exists.
    await diskReady;
    const expectedSessionId = deps.target.sessionId;
    const snapshot = await deps.runtime.snapshot(expectedSessionId, diskSnapshotHint());
    if (deps.target.sessionId !== expectedSessionId || (deps.snapshotEpoch ?? 0) !== epoch) return;
    await deps.hydrateFromSnapshot(snapshot);
    // A temporary id can become Pi's id inside the snapshot. That is still this hydrate.
    if ((deps.snapshotEpoch ?? 0) !== epoch) return;
    deps.configGatewayTargetReady = true;
    deps.resolveConfigGatewayReady();
    const record = snapshot && typeof snapshot === "object" ? snapshot : {};
    const sequence =
      "sequence" in record && typeof record.sequence === "number" ? record.sequence : 0;
    await deps.replayBufferedFrames?.(sequence);
    if (deps.snapshotFollowUp) return;
    if ((deps.snapshotEpoch ?? 0) === epoch) deps.snapshotPending = false;
  }

  /**
   * @param {unknown} error
   */
  function isTransientConnectionError(error) {
    const msg =
      error instanceof Error
        ? error.message
        : error && typeof error === "object" && "message" in error
          ? String(/** @type {{ message: unknown }} */ (error).message)
          : "";
    return (
      msg.includes("SPOPI Host runtime is disconnected") ||
      msg.includes("Runtime disconnected before the request completed") ||
      msg.includes("Host disconnected before the")
    );
  }

  /**
   * @param {unknown} error
   * @returns {string}
   */
  function errorText(error) {
    if (error instanceof Error) return error.message;
    if (error && typeof error === "object" && "message" in error) {
      return String(/** @type {{ message: unknown }} */ (error).message);
    }
    return String(error);
  }

  async function hydrateSnapshotOnce() {
    if (deps.snapshotInFlight) {
      deps.snapshotPending = true;
      deps.snapshotFollowUp = true;
      return;
    }
    const epoch = deps.snapshotEpoch ?? 0;
    deps.snapshotInFlight = true;
    deps.snapshotPending = true;
    try {
      let again = true;
      while (again && (deps.snapshotEpoch ?? 0) === epoch) {
        deps.snapshotFollowUp = false;
        try {
          await hydrateSnapshot(epoch);
        } catch (error) {
          if (!isTransientConnectionError(error) || (deps.snapshotEpoch ?? 0) !== epoch)
            throw error;
          console.warn(
            "[Session] Transient connection error during snapshot; retrying after reconnect:",
            errorText(error),
          );
          await deps.adapter.ready();
          await hydrateSnapshot(epoch);
        }
        again = Boolean(deps.snapshotFollowUp);
      }
    } catch (error) {
      if ((deps.snapshotEpoch ?? 0) === epoch) {
        deps.snapshotPending = false;
        deps.clearBufferedFrames?.();
      }
      throw error;
    } finally {
      if ((deps.snapshotEpoch ?? 0) === epoch) deps.snapshotInFlight = false;
    }
  }

  async function loadCommands() {
    const result = /** @type {{ response?: { data?: { commands?: unknown[] } } }} */ (
      await deps.runtime.request({ type: "get_commands" }, deps.target)
    );
    deps.commandCatalog = deps.buildCommandCatalog({
      commands: result.response?.data?.commands ?? [],
    });
    deps.commandCompatibility.prune(
      /** @type {{ values: () => unknown }} */ (deps.commandCatalog).values(),
    );
  }

  /**
   * @param {SessionTarget} nextTarget
   * @param {{ updateRoute?: boolean }} [options]
   */
  async function adoptTarget(nextTarget, { updateRoute = true } = {}) {
    const previousTarget = deps.target;
    const sessionChanged = nextTarget.sessionId !== previousTarget.sessionId;
    const targetChanged =
      sessionChanged ||
      nextTarget.workspaceId !== previousTarget.workspaceId ||
      nextTarget.instanceId !== previousTarget.instanceId;
    if (!targetChanged) return;
    const promotion =
      sessionChanged &&
      previousTarget.instanceId === nextTarget.instanceId &&
      previousTarget.sessionId.startsWith("temporary-") &&
      !nextTarget.sessionId.startsWith("temporary-");
    const restoreDraft = sessionChanged ? !promotion : openDraftIsEmpty();
    if (sessionChanged && promotion) {
      saveOpenDraft(previousTarget.sessionId);
      rekeyOpenDraft(previousTarget.sessionId, nextTarget.sessionId);
      deps.extensionUi?.rekeySession?.(previousTarget.sessionId, nextTarget.sessionId);
      deps.sidebar?.rekeyStatus?.(previousTarget.sessionId, nextTarget.sessionId);
    } else if (sessionChanged) saveOpenDraft(previousTarget.sessionId);
    if (sessionChanged) {
      mountedLiveStrip()?.hide();
      mountedPiExitBanner()?.sync(nextTarget.sessionId);
    }
    deps.configGatewayTargetReady = false;
    if (updateRoute && sessionChanged) {
      deps.replaceTemporarySessionRoute(
        deps.history,
        previousTarget.workspaceId,
        previousTarget.sessionId,
        nextTarget.sessionId,
      );
    }
    deps.target = nextTarget;
    // A temporary id promoted to Pi's id is the snapshot already in flight.
    // Any other target change has to buffer frames until that snapshot lands.
    if (!promotion) {
      deps.snapshotEpoch = (deps.snapshotEpoch ?? 0) + 1;
      deps.snapshotPending = true;
      deps.snapshotFollowUp = false;
      deps.snapshotInFlight = false;
      deps.clearBufferedFrames?.();
    }
    if (sessionChanged) {
      resetReview();
      document.dispatchEvent(new CustomEvent("spopi-session-opened"));
    }
    dispatch({ type: "reset" });
    deps.todoMirrorPanel.clear();
    deps.extensionWidgets.clear();
    deps.customUiPanel.close({ notifyExtension: false });
    deps.filePreviewFollow.clear();
    deps.assistantMessageStream.reset();
    // The live node is about to be dropped. Paint the tokens still waiting on a
    // frame before anything reads the element or the next snapshot replaces it.
    if (deps.streamingElement instanceof HTMLElement) flushStreamingMessage(deps.streamingElement);
    deps.streamingElement = null;
    deps.streamingStartedAt = null;
    deps.liveProcessGroup = null;
    deps.adapter.subscribeTarget(deps.target);
    deps.sidebar?.setActive(deps.target.sessionId);
    if (nextTarget.workspaceId !== previousTarget.workspaceId) {
      void sweepLeftProject(deps, previousTarget.workspaceId);
      void deps.files.hooks.onWorkspaceChange(nextTarget.workspaceId);
      deps.sidebar?.load().catch(deps.showError);
      deps
        .mountProjectHeader({
          data: deps.data,
          workspaceId: nextTarget.workspaceId,
        })
        .catch(
          /** @param {unknown} error */ (error) => {
            console.warn("[spopi] Failed to load project header info:", error);
          },
        );
    }
    deps.infoTreeSeq += 1;
    deps.infoPanel?.updateTree({ entries: [], leafId: null });
    if (deps.infoSidebar && !deps.infoSidebar.classList.contains("collapsed")) {
      void deps.refreshInfoPanel({
        refreshWorkspace: nextTarget.workspaceId !== previousTarget.workspaceId,
      });
    }
    deps.syncSessionInfo();
    deps.headerStatusBar?.reset?.();
    deps.hydrateHeaderSessionStats();
    const restoredProfile = await deps.sessionUiState.loadProfile();
    if (restoredProfile) {
      deps.updateComposerModel({ provider: restoredProfile.provider, id: restoredProfile.modelId });
      deps.updateComposerThinking(restoredProfile.thinkingLevel);
    }
    void deps.syncComposerWithPi({});
    if (restoreDraft) restoreOpenDraft(nextTarget.sessionId);
    deps.composerAutoResize.sync();
    await deps.extensionUi.setForegroundSession(deps.target.sessionId, { flush: false });
  }

  /**
   * Paint the saved transcript before Pi's snapshot arrives. A newer switch drops the result.
   * @param {string} sessionId
   * @param {number} generation
   */
  async function loadDiskHistory(sessionId, generation) {
    const workspaceId = deps.target?.workspaceId;
    if (!sessionId || sessionId.startsWith("temporary-") || !workspaceId) return;
    /** @type {{ messages?: unknown[] } | null} */
    let diskResult = null;
    try {
      diskResult =
        (await deps.data.readSessionMessages(workspaceId, sessionId, { tail: true })) ?? null;
    } catch {
      diskResult = null;
    }
    if (generation !== deps.navigationGeneration || deps.target?.sessionId !== sessionId) return;
    const page = pageFromDisk(sessionId, diskResult);
    const messages = /** @type {import("../chat/transcript-reducer.js").TranscriptMessage[]} */ (
      page.messages
    );
    deps.diskHistoryFallback = page.paged || messages.length > 0 ? page : null;
    if (messages.length > 0) renderThroughStore(messages, page);
  }

  /**
   * @param {string} sessionId
   */
  async function switchSession(sessionId) {
    return switchSessionTo(
      sessionId,
      /** @type {import("./switch-session.js").SwitchSessionContext} */ ({
        getTarget: () => deps.target,
        nextGeneration: () => {
          deps.navigationGeneration += 1;
          return deps.navigationGeneration;
        },
        getGeneration: () => deps.navigationGeneration,
        setStatus: deps.setStatus,
        loadBootstrapTarget,
        setDiskHistoryFallback: () => {
          deps.diskHistoryFallback = null;
        },
        loadDiskHistory,
        adoptTarget,
        history: deps.history,
        runtime: deps.runtime,
        hydrateSnapshotOnce,
      }),
    );
  }

  /**
   * @param {{ projectPath?: string, id?: string }} session
   */
  async function openSessionInProject(session) {
    const invoke =
      /** @type {{ __TAURI__?: { core?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } } }} */ (
        globalThis
      ).__TAURI__?.core?.invoke;
    if (!invoke) {
      await deps.openSessionInProjectViaHost(session);
      return;
    }
    loadOpenedPage(
      await invoke("open_session_in_project", {
        projectPath: session.projectPath,
        sessionId: session.id,
      }),
    );
  }

  async function start() {
    try {
      const initialLoadStartedAt = performance.now();
      console.info("[spopi] session load: initial load started", {
        sessionId: deps.route.sessionId,
      });
      const bootstrapStartedAt = performance.now();
      const bootstrappedTarget = await loadBootstrapTarget(deps.route, { replaceMissing: true });
      console.info("[spopi] session load: initial bootstrap completed", {
        sessionId: bootstrappedTarget.sessionId,
        elapsedMs: Math.round(performance.now() - bootstrapStartedAt),
      });
      await adoptTarget(bootstrappedTarget, { updateRoute: false });
      const left = takeLeftProject();
      if (left && left !== bootstrappedTarget.workspaceId) void sweepLeftProject(deps, left);
      handOffProjectOnLeave(() => deps.target?.workspaceId);
      deps.sidebar?.load({ quiet: true }).catch(deps.showError);
      if (deps.target.sessionId !== deps.route.sessionId) {
        deps.replaceTemporarySessionRoute(
          deps.history,
          deps.route.workspaceId,
          deps.route.sessionId,
          deps.target.sessionId,
        );
      }
      const hostReadyStartedAt = performance.now();
      await deps.adapter.ready();
      console.info("[spopi] session load: initial Host connection ready", {
        elapsedMs: Math.round(performance.now() - hostReadyStartedAt),
        totalElapsedMs: Math.round(performance.now() - initialLoadStartedAt),
      });
      if (!deps.target.sessionId.startsWith("temporary-")) {
        const diskResult = await deps.data
          .readSessionMessages(deps.target.workspaceId, deps.target.sessionId, { tail: true })
          .catch(
            /** @param {unknown} error */ (error) => {
              console.warn("[spopi] session load: initial disk history failed", error);
              return null;
            },
          );
        const diskPage = pageFromDisk(deps.target.sessionId, diskResult);
        const diskMessages = diskPage.messages;
        deps.diskHistoryFallback = diskPage.paged || diskMessages.length > 0 ? diskPage : null;
        console.info("[spopi] session load: initial disk fallback updated", {
          sessionId: deps.target.sessionId,
          messageCount: diskMessages.length,
          roles: summarizeMessageRoles(/** @type {Array<{ role?: string }>} */ (diskMessages)),
        });
        if (diskMessages.length > 0) {
          const renderStartedAt = performance.now();
          const hadInFlightPrompt = renderThroughStore(
            /** @type {import("../chat/transcript-reducer.js").TranscriptMessage[]} */ (
              diskMessages
            ),
            diskPage,
          );
          deps.convNav.rebuild();
          console.info("[spopi] session load: initial disk history rendered", {
            sessionId: deps.target.sessionId,
            messageCount: diskMessages.length,
            elapsedMs: Math.round(performance.now() - renderStartedAt),
            totalElapsedMs: Math.round(performance.now() - initialLoadStartedAt),
          });
          deps.setStatus("connected");
          if (hadInFlightPrompt) await deps.extensionUi.flushForegroundQueue();
        }
      } else {
        deps.diskHistoryFallback = null;
        console.info("[spopi] session load: initial disk fallback skipped for temporary session", {
          sessionId: deps.target.sessionId,
        });
      }
      finishDiskGate();
      // On a phone, focus opens the keyboard over the conversation the page just loaded.
      if (document.body.dataset.layout !== "phone") deps.input.focus();
      const snapshotStartedAt = performance.now();
      await hydrateSnapshotOnce();
      console.info("[spopi] session load: initial Pi snapshot hydrated", {
        sessionId: deps.target.sessionId,
        elapsedMs: Math.round(performance.now() - snapshotStartedAt),
        totalElapsedMs: Math.round(performance.now() - initialLoadStartedAt),
      });
      await Promise.all([
        loadCommands()
          .then(() => deps.slashMenu.update())
          .catch(
            /** @param {unknown} error */ (error) => {
              console.warn("[spopi] Failed to load slash commands:", error);
            },
          ),
        deps
          .mountProjectHeader({
            data: deps.data,
            workspaceId: deps.target.workspaceId,
          })
          .catch(
            /** @param {unknown} error */ (error) => {
              console.warn("[spopi] Failed to load project header info:", error);
            },
          ),
        deps.loadAvailableModels().catch(
          /** @param {unknown} error */ (error) => {
            console.warn("[spopi] Failed to load available models:", error);
          },
        ),
      ]);
    } catch (error) {
      finishDiskGate();
      deps.showError(error);
    }
  }

  /**
   * @param {{
   *   target?: SessionTarget,
   *   event?: {
   *     type?: string,
   *     method?: string,
   *     aborted?: boolean,
   *     message?: { role?: string },
   *     name?: unknown,
   *     sessionId?: string,
   *   },
   * }} frame
   */
  async function handleBackgroundRuntimeEvent(frame) {
    const sessionId = frame.target?.sessionId;
    switch (frame.event?.type) {
      case "agent_start":
        deps.sidebar?.setStreaming(sessionId, true);
        deps.sidebar?.markUnread(sessionId);
        break;
      case "agent_settled":
        if (!frame.event.aborted) void deps.deliverFollowUp?.(sessionId, frame.target);
        deps.sidebar?.setStreaming(sessionId, false);
        deps.sidebar?.markUnread(sessionId);
        break;
      case "agent_end":
        deps.sidebar?.markUnread(sessionId);
        break;
      case "runtime_closed":
        deps.sidebar?.setStreaming(sessionId, false);
        break;
      case "message_end":
        if (frame.event.message?.role === "assistant") deps.sidebar?.markUnread(sessionId);
        break;
      case "session_info_changed":
        deps.sidebar?.setSessionName(sessionId, frame.event.name);
        break;
      case "session_bound": {
        const fromId = frame.target?.sessionId;
        const toId = frame.event.sessionId;
        if (typeof fromId === "string" && typeof toId === "string" && fromId !== toId) {
          rekeyOpenDraft(fromId, toId);
          deps.extensionUi?.rekeySession?.(fromId, toId);
          deps.sidebar?.rekeyStatus?.(fromId, toId);
        }
        break;
      }
      case "extension_ui_request": {
        const method = frame.event.method;
        const id = frame.target?.sessionId;
        if (
          typeof method !== "string" ||
          !BLOCKING_EXTENSION_UI.has(method) ||
          !frame.target ||
          !id
        ) {
          break;
        }
        await deps.extensionUi.handle?.(frame.target, frame.event);
        deps.sidebar?.setNeedsInput?.(id, deps.extensionUi.hasPending?.(id) === true);
        break;
      }
    }
  }

  /**
   * @param {Array<{ target?: SessionTarget }> | null | undefined} sessions
   */
  function subscribeToLiveSessions(sessions) {
    deps.syncSessionInfo();
    for (const session of sessions ?? []) {
      const liveTarget = session?.target;
      if (liveTarget?.workspaceId && liveTarget?.sessionId && liveTarget?.instanceId) {
        const target = liveTarget;
        deps.adapter.subscribeTarget(target);
      }
    }
  }

  function setupSessionSidebar() {
    const next = deps.mountSessionSidebar({
      createSessionSelectionHandler: deps.createSessionSelectionHandler,
      switchSession,
      openSessionInProject,
      showError: deps.showError,
      onMissing: (/** @type {object} */ session) => {
        const record = session && typeof session === "object" ? session : {};
        const path = String(/** @type {{ projectPath?: unknown }} */ (record).projectPath || "");
        const workspaceId = String(
          /** @type {{ workspaceId?: unknown }} */ (record).workspaceId || "",
        );
        showMissingWorkspace({
          path,
          onError: deps.showError,
          onRemove: async () => {
            const control =
              /** @type {{ forgetWorkspace?: (request: { workspaceId: string, projectPath: string }) => Promise<unknown> } | null | undefined} */ (
                deps.control
              );
            await control?.forgetWorkspace?.({ workspaceId, projectPath: path });
            rememberHiddenLocal(uiStore, workspaceId, path);
            clearMissingWorkspace();
            deps.sidebar?.render?.();
          },
        });
      },
      SessionSidebar: deps.SessionSidebar,
      mountSessionSearchDialog: deps.mountSessionSearchDialog,
      data: deps.data,
      runtime: deps.runtime,
      control: deps.control,
      config: deps.config,
      getTarget: () => deps.target,
      createSessionViaHost: deps.createSessionViaHost,
      subscribeToLiveSessions,
      setActiveSearchQuery: /** @param {string} query */ (query) => {
        deps.activeSearchQuery = query;
      },
      applyActiveSearchHighlight: deps.applyActiveSearchHighlight,
    });
    if (next) deps.sidebar = next;
  }

  /**
   * A dated project that was opened and left without a chat or any file of
   * the user's is removed, so repeated New project clicks leave no folders.
   * @param {typeof deps} runtimeDeps
   * @param {string} workspaceId
   */
  async function sweepLeftProject(runtimeDeps, workspaceId) {
    const info = await runtimeDeps.data?.workspaceInfo?.(workspaceId).catch(() => null);
    const path = typeof info?.info?.path === "string" ? info.info.path : "";
    if (!path) return;
    await runtimeDeps.control?.sweepProject?.(path).catch(() => null);
  }

  return {
    getState,
    isWorking,
    subscribe,
    dispatch,
    commands,
    start,
    loadBootstrapTarget,
    hydrateSnapshot,
    hydrateSnapshotOnce,
    adoptTarget,
    switchSession,
    openSessionInProject,
    loadCommands,
    handleBackgroundRuntimeEvent,
    setupSessionSidebar,
  };
}
