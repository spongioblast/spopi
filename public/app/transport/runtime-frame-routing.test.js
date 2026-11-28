// ABOUTME: Tests runtime frame routing.
// ABOUTME: The case titles in this file name what it checks.
import { describe, expect, it, vi } from "vitest";
import { routeRuntimeFrame, subscribeRuntimeFrames } from "./runtime-frame-routing.js";

const target = { workspaceId: "w", sessionId: "s", instanceId: "i" };

describe("runtime frame routing", () => {
  it("names a consumed config response on the open session as consumed-foreground", () => {
    const frame = { type: "runtime_event", target, sequence: 1, event: { type: "x" } };
    expect(routeRuntimeFrame({ frame, target, consumeConfigResponse: () => true })).toBe(
      "consumed-foreground",
    );
    expect(routeRuntimeFrame({ frame, target, consumeConfigResponse: () => false })).toBe(
      "foreground",
    );
  });

  it("routes another instance or session to the background", () => {
    const other = { ...target, instanceId: "j" };
    const frame = { type: "runtime_event", target: other, sequence: 1, event: { type: "x" } };
    expect(routeRuntimeFrame({ frame, target, consumeConfigResponse: () => false })).toBe(
      "background",
    );
    const otherSession = { target: { ...target, sessionId: "t" } };
    expect(
      routeRuntimeFrame({ frame: otherSession, target, consumeConfigResponse: () => true }),
    ).toBe("consumed-background");
  });
});

describe("subscribeRuntimeFrames snapshot buffer", () => {
  const target = { workspaceId: "w", sessionId: "s", instanceId: "i" };

  function harness({ pending = false } = {}) {
    /** @type {(frame: unknown) => void} */
    let emit = () => {};
    const runtime = {
      subscribe(listener) {
        emit = listener;
        return () => {};
      },
    };
    const dispatched = [];
    const foreground = [];
    const hydrateSnapshot = vi.fn(async () => {});
    const reloadSidebar = vi.fn(async () => {});
    const session = {
      getState: () => ({ sync: { snapshotRequired: false } }),
      dispatch(action) {
        dispatched.push(action);
        return { sync: { snapshotRequired: false } };
      },
    };
    const routing = subscribeRuntimeFrames({
      runtime,
      config: { consumeNotify: () => false },
      getTarget: () => target,
      getSessionRuntime: () => session,
      consumeOauthFrame: () => false,
      onTaskFrame: () => {},
      onForegroundEvent: async (event) => {
        foreground.push(event);
      },
      onBackgroundFrame: async () => {},
      hydrateSnapshot,
      showError: () => {},
      isSnapshotPending: () => pending,
      reloadSidebar,
    });
    return { emit, dispatched, foreground, hydrateSnapshot, reloadSidebar, routing };
  }

  function frame(sequence, event) {
    return { type: "runtime_event", target, sequence, event };
  }

  it("holds foreground frames while a snapshot is pending and replays the later ones in order", async () => {
    const { emit, dispatched, foreground, routing } = harness({ pending: true });
    emit(frame(4, { type: "message_update", text: "old" }));
    emit(frame(6, { type: "message_update", text: "six" }));
    emit(frame(5, { type: "message_update", text: "five" }));
    emit(frame(7, { type: "message_update", text: "seven" }));
    expect(foreground).toEqual([]);
    expect(dispatched).toEqual([]);

    await routing.replayAfter(5);

    expect(foreground.map((event) => event.text)).toEqual(["six", "seven"]);
    expect(dispatched.map((action) => action.frame.sequence)).toEqual([6, 7]);
    await routing.replayAfter(5);
    expect(foreground).toHaveLength(2);
  });

  it("lets an extension_ui_request through while a snapshot is pending", async () => {
    const { emit, foreground } = harness({ pending: true });
    const request = { type: "extension_ui_request", id: "p", method: "confirm" };
    emit(frame(3, request));
    expect(foreground).toEqual([request]);
  });

  it("hydrates when the host reports an event sequence gap", () => {
    const { emit, hydrateSnapshot, reloadSidebar } = harness();
    emit({
      type: "error",
      requestId: null,
      error: { code: "event_sequence_gap", message: "Runtime events were missed" },
    });
    expect(hydrateSnapshot).toHaveBeenCalledOnce();
    expect(reloadSidebar).toHaveBeenCalledOnce();
  });
});
