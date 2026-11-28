// ABOUTME: Sends one inbound host frame to the gateway that owns it.
// ABOUTME: OAuth, config replies, background sessions, and the foreground transcript each take their own frames.

import { consumeConfigResponseFrame } from "./config-gateway.js";

/**
 * @typedef {"foreground" | "consumed-foreground" | "background" | "consumed-background"} FrameRoute
 *
 * @param {{
 *   frame: { target: { instanceId: string, sessionId?: string } },
 *   target: { instanceId: string, sessionId?: string },
 *   consumeConfigResponse: (frame: { target: { instanceId: string, sessionId?: string } }) => boolean,
 * }} options
 * @returns {FrameRoute}
 */
export function routeRuntimeFrame({ frame, target, consumeConfigResponse }) {
  const configResponseConsumed = consumeConfigResponse(frame);
  const isBackground =
    frame.target.instanceId !== target.instanceId ||
    (frame.target.sessionId && frame.target.sessionId !== target.sessionId);
  if (isBackground) return configResponseConsumed ? "consumed-background" : "background";
  return configResponseConsumed ? "consumed-foreground" : "foreground";
}

/**
 * @typedef {{
 *   getState: () => { sync: { snapshotRequired: boolean } },
 *   dispatch: (action: { type: "frame", frame: import("../chat/transcript-reducer.js").RuntimeFrame }) => { sync: { snapshotRequired: boolean } },
 * }} FrameSessionRuntime
 */

/**
 * @param {{
 *   runtime: import("./runtime-gateway.js").RuntimeGateway,
 *   config: import("./config-gateway.js").ConfigGateway,
 *   getTarget: () => { instanceId: string, sessionId?: string },
 *   getSessionRuntime: () => FrameSessionRuntime,
 *   consumeOauthFrame: (frame: unknown) => boolean,
 *   onTaskFrame: (frame: unknown) => void,
 *   onForegroundEvent: (event: import("../chat/runtime-events.js").RuntimeEventFrame) => Promise<unknown>,
 *   onBackgroundFrame: (frame: unknown) => Promise<unknown>,
 *   hydrateSnapshot: () => Promise<unknown>,
 *   showError: (error: unknown) => void,
 *   isSnapshotPending?: () => boolean,
 *   reloadSidebar?: () => Promise<unknown> | unknown,
 * }} deps
 */
export function subscribeRuntimeFrames({
  runtime,
  config,
  getTarget,
  getSessionRuntime,
  consumeOauthFrame,
  onTaskFrame,
  onForegroundEvent,
  onBackgroundFrame,
  hydrateSnapshot,
  showError,
  isSnapshotPending = () => false,
  reloadSidebar,
}) {
  /** @type {Array<{ frame: unknown, routed: FrameRoute }>} */
  const buffered = [];

  /**
   * @param {unknown} candidate
   */
  function consumeConfig(candidate) {
    return (
      consumeOauthFrame(candidate) ||
      consumeConfigResponseFrame(
        config,
        /** @type {Parameters<typeof consumeConfigResponseFrame>[1]} */ (candidate),
      )
    );
  }

  /**
   * @param {unknown} frame
   * @param {FrameRoute} routed
   */
  async function applyForeground(frame, routed) {
    const runtimeFrame = /** @type {{ event?: { type?: string } }} */ (frame);
    const session = getSessionRuntime();
    const wasMissing = session.getState().sync.snapshotRequired;
    const { sync } = session.dispatch({
      type: "frame",
      frame: /** @type {import("../chat/transcript-reducer.js").RuntimeFrame} */ (frame),
    });
    if (!wasMissing && sync.snapshotRequired) {
      // hydrateSnapshot dedupes concurrent calls and retries brief disconnects
      // during project switches instead of painting errors that vanish a moment later.
      hydrateSnapshot().catch(showError);
      // After a reload the host replays open questions and the latest statuses with their
      // old sequence. The snapshot carries neither, so apply them anyway.
      if (runtimeFrame.event?.type !== "extension_ui_request") return;
    }
    if (routed === "consumed-foreground") return;
    if (runtimeFrame.event) {
      await onForegroundEvent(
        /** @type {import("../chat/runtime-events.js").RuntimeEventFrame} */ (runtimeFrame.event),
      );
    }
  }

  /**
   * Deliver buffered foreground frames newer than the snapshot, in sequence order.
   * @param {number} sequence
   */
  async function replayAfter(sequence) {
    const min = Number.isFinite(sequence) ? sequence : -1;
    while (buffered.length > 0) {
      const batch = buffered.splice(0, buffered.length);
      batch.sort((left, right) => frameSequence(left.frame) - frameSequence(right.frame));
      let delivered = false;
      for (const item of batch) {
        const seq = frameSequence(item.frame);
        if (!Number.isFinite(seq) || seq <= min) continue;
        delivered = true;
        await applyForeground(item.frame, item.routed);
      }
      if (!delivered) return;
    }
  }

  const unsubscribe = runtime.subscribe((frame) => {
    const runtimeFrame =
      /** @type {{ type?: string, event?: { type?: string }, error?: { code?: string } }} */ (
        frame
      );
    if (runtimeFrame.type === "error" && runtimeFrame.error?.code === "event_sequence_gap") {
      hydrateSnapshot().catch(showError);
      void Promise.resolve(reloadSidebar?.()).catch(showError);
      return;
    }
    if (runtimeFrame.type === "extension_ui_resolved") {
      onForegroundEvent(
        /** @type {import("../chat/runtime-events.js").RuntimeEventFrame} */ (frame),
      ).catch(showError);
      return;
    }
    if (runtimeFrame.type !== "runtime_event") return;
    onTaskFrame(frame);
    const routed = routeRuntimeFrame({
      frame: /** @type {Parameters<typeof routeRuntimeFrame>[0]["frame"]} */ (frame),
      target: getTarget(),
      // M3 mutual exclusion: OAuth envelopes are consumed first and never
      // reach the config gateway or chat rendering.
      consumeConfigResponse: consumeConfig,
    });
    if (routed === "background" || routed === "consumed-background") {
      if (routed === "background") onBackgroundFrame(frame).catch(showError);
      return;
    }
    if (isSnapshotPending() && runtimeFrame.event?.type !== "extension_ui_request") {
      buffered.push({ frame, routed });
      return;
    }
    applyForeground(frame, routed).catch(showError);
  });

  return {
    unsubscribe,
    replayAfter,
    clearBuffer() {
      buffered.length = 0;
    },
  };
}

/**
 * @param {unknown} frame
 */
function frameSequence(frame) {
  if (!frame || typeof frame !== "object" || !("sequence" in frame)) return Number.NaN;
  return Number(/** @type {{ sequence?: unknown }} */ (frame).sequence);
}
