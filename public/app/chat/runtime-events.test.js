// ABOUTME: Tests createRuntimeEventHandler and the deferred queue.
// ABOUTME: Nested tool calls stay on the parent card.
import { describe, expect, it, vi } from "vitest";
import { createAssistantMessageStream } from "../session/assistant-message-stream.js";
import { createDeferredRuntimeHandler, createRuntimeEventHandler } from "./runtime-events.js";

describe("createDeferredRuntimeHandler", () => {
  it("queues events until start, then flushes them", async () => {
    const handle = createDeferredRuntimeHandler();
    const seen = [];
    handle({ type: "early" });
    handle.start(async (event) => {
      seen.push(event.type);
    });
    await Promise.resolve();
    handle({ type: "late" });
    await Promise.resolve();
    expect(seen).toEqual(["early", "late"]);
  });
});

describe("nested tool calls", () => {
  it("draws a codemode call on its parent card and still follows its write", async () => {
    /** @type {string[]} */
    const seen = [];
    const handle = createRuntimeEventHandler({
      metricsOverlay: { onRuntimeEvent() {}, phase: () => "idle" },
      workbench: {},
      getTarget: () => ({}),
      sessionStatus: { isWaiting: () => false },
      t: (key) => key,
      toolRenderer: {
        createToolCard: () => seen.push("card"),
        updateToolCard: () => seen.push("card"),
        finalizeToolCard: () => seen.push("card"),
        upsertNestedCall: (parentId, call) => seen.push(`${parentId}:${call.id}:${call.status}`),
      },
      filePreviewFollow: {
        onToolStart: () => seen.push("follow-start"),
        onToolEnd: () => {
          seen.push("follow-end");
          return Promise.resolve();
        },
      },
      textFromResult: () => "",
    });
    const nested = { toolCallId: "p/1", toolName: "write", parentToolCallId: "p" };
    await handle({ type: "tool_execution_start", ...nested, args: { path: "a.txt" } });
    await handle({ type: "tool_execution_end", ...nested, result: {}, isError: false });
    expect(seen).toEqual(["p:p/1:pending", "follow-start", "p:p/1:done", "follow-end"]);
  });
});

describe("turn meta", () => {
  it("measures TTFT from turn_start to the first update, and t/s over the decode window", async () => {
    vi.useFakeTimers({ now: 0 });
    try {
      /** @type {Record<string, unknown>[]} */
      const metas = [];
      /** @type {{ element?: unknown, startedAt?: number | null }} */
      let streaming = {};
      const message = { role: "assistant", content: [{ type: "text", text: "hi" }] };
      const handle = createRuntimeEventHandler({
        metricsOverlay: { onRuntimeEvent() {}, phase: () => "idle" },
        workbench: { noteTurnMeta: (_el, meta) => metas.push(meta) },
        getTarget: () => ({}),
        sessionStatus: { isWaiting: () => false },
        t: (key) => key,
        showLiveProcessIndicator() {},
        messageRenderer: {
          renderAssistantMessage: () => document.createElement("div"),
          updateStreamingMessage() {},
          finalizeStreamingMessage() {},
        },
        assistantMessageStream: {
          start: () => message,
          update: () => message,
          finish: () => ({ ...message, usage: { output: 100 } }),
        },
        getStreaming: () => streaming,
        setStreaming: (startedAt, element) => {
          streaming = { startedAt, element };
        },
        contextUsage: { setUsage() {} },
        getCurrentModelContextWindow: () => 0,
        getCurrentModelId: () => "m",
        hydrateHeaderSessionStats() {},
        convNav: { notifyNewMessage() {} },
        showProviderErrorIfNeeded() {},
        getInfoSidebar: () => null,
      });
      await handle({ type: "turn_start" });
      vi.setSystemTime(500);
      await handle({ type: "message_start", message });
      vi.setSystemTime(800);
      await handle({ type: "message_update", message });
      vi.setSystemTime(2800);
      await handle({ type: "message_end", message: { role: "assistant", stopReason: "stop" } });
      expect(metas).toHaveLength(1);
      expect(metas[0]?.ttftMs).toBe(800);
      expect(metas[0]?.tokensPerSec).toBe(50);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("live tool labels", () => {
  it("names grep, find, and ls by the pattern or path", async () => {
    /** @type {string[]} */
    const steps = [];
    const handle = createRuntimeEventHandler({
      metricsOverlay: { onRuntimeEvent() {}, phase: () => "idle" },
      workbench: {},
      getTarget: () => ({}),
      sessionStatus: { isWaiting: () => false },
      t: (key) => key,
      liveTurn: { host: () => null, adopt() {}, step: (label) => steps.push(label) },
      toolRenderer: {
        createToolCard() {},
        updateToolCard() {},
        finalizeToolCard() {},
      },
      filePreviewFollow: {
        onToolStart() {},
        onToolEnd() {
          return Promise.resolve();
        },
      },
    });
    await handle({
      type: "tool_execution_start",
      toolName: "grep",
      args: { pattern: `  ${"p".repeat(60)}\nrest` },
    });
    await handle({
      type: "tool_execution_start",
      toolName: "find",
      args: { pattern: "src/**/*.js" },
    });
    await handle({ type: "tool_execution_start", toolName: "ls", args: {} });
    await handle({ type: "tool_execution_start", toolName: "ls", args: { path: "public/app" } });
    expect(steps).toEqual([
      `Searching ${"p".repeat(48)}`,
      "Finding src/**/*.js",
      "Listing .",
      "Listing public/app",
    ]);
  });
});

describe("tool calls the model is still writing", () => {
  it("names the tool, the file, and the size while the arguments stream", async () => {
    /** @type {string[]} */
    const steps = [];
    /** @type {{ element?: unknown, startedAt?: number | null }} */
    let streaming = {};
    const handle = createRuntimeEventHandler({
      metricsOverlay: { onRuntimeEvent() {}, phase: () => "idle" },
      workbench: {},
      getTarget: () => ({}),
      sessionStatus: { isWaiting: () => false },
      t: (key) => key,
      showLiveProcessIndicator() {},
      liveTurn: { host: () => null, adopt() {}, step: (label) => steps.push(label) },
      messageRenderer: {
        renderAssistantMessage: () => document.createElement("div"),
        updateStreamingMessage() {},
      },
      assistantMessageStream: createAssistantMessageStream(),
      getStreaming: () => streaming,
      setStreaming: (startedAt, element) => {
        streaming = { startedAt, element };
      },
    });
    const update = (assistantMessageEvent) =>
      handle({ type: "message_update", assistantMessageEvent });
    await handle({ type: "message_start", message: { role: "assistant", content: [] } });
    await update({ type: "toolcall_start", contentIndex: 0, id: "c1", toolName: "write" });
    await update({ type: "toolcall_delta", contentIndex: 0, delta: '{"path":"D:\\\\w\\\\index' });
    await update({
      type: "toolcall_delta",
      contentIndex: 0,
      delta: `.html","content":"${"x".repeat(2000)}`,
    });
    expect(steps.at(-1)).toBe("Writing index.html · 2.0 KB");
    await update({ type: "toolcall_start", contentIndex: 1, id: "c2", toolName: "bash" });
    expect(steps.at(-1)).toBe("Using bash · 0 B");
  });
});

describe("idle only at agent_settled", () => {
  /** @param {Record<string, unknown>} [extra] */
  function handler(extra = {}) {
    const settleForegroundAgent = vi.fn();
    const showProviderErrorIfNeeded = vi.fn();
    const hide = vi.fn();
    const setStatus = vi.fn();
    const handle = createRuntimeEventHandler({
      metricsOverlay: { onRuntimeEvent() {}, phase: () => "thinking" },
      workbench: { live: { hide, show() {} } },
      getTarget: () => ({ sessionId: "s" }),
      sessionStatus: { isWaiting: () => false },
      t: (key) => key,
      settleForegroundAgent,
      showProviderErrorIfNeeded,
      getPendingForkSwitchCheck: () => null,
      setStatus,
      ...extra,
    });
    return { handle, settleForegroundAgent, showProviderErrorIfNeeded, hide, setStatus };
  }

  it("shows a provider error on agent_end and settles once on agent_settled", async () => {
    const { handle, settleForegroundAgent, showProviderErrorIfNeeded } = handler();
    const ended = { type: "agent_end", errorMessage: "boom" };
    await handle(ended);
    expect(settleForegroundAgent).not.toHaveBeenCalled();
    expect(showProviderErrorIfNeeded).toHaveBeenCalledTimes(1);
    expect(showProviderErrorIfNeeded).toHaveBeenCalledWith(ended);
    await handle({ type: "agent_settled" });
    expect(settleForegroundAgent).toHaveBeenCalledTimes(1);
  });

  it("settles when the Pi process closes mid-run", async () => {
    const { handle, settleForegroundAgent, hide, setStatus } = handler();
    await handle({ type: "runtime_closed" });
    expect(settleForegroundAgent).toHaveBeenCalledTimes(1);
    expect(hide).toHaveBeenCalledTimes(1);
    expect(setStatus).not.toHaveBeenCalled();
  });

  it("shows Checking… while the verify gate is running", async () => {
    const checking = vi.fn();
    const show = vi.fn();
    const handle = createRuntimeEventHandler({
      metricsOverlay: { onRuntimeEvent() {}, phase: () => "idle" },
      workbench: { live: { hide() {}, show, checking } },
      getTarget: () => ({ sessionId: "s" }),
      sessionStatus: { isWaiting: () => false },
      t: (key) => key,
      extensionUi: { async handle() {} },
      sessionRuntime: {
        getState: () => ({
          status: {
            running: true,
            phase: "working",
            keys: { "spopi-verify": "check: bun test" },
          },
        }),
      },
    });
    await handle({
      type: "extension_ui_request",
      id: "v1",
      method: "setStatus",
      statusKey: "spopi-verify",
      statusText: "check: bun test",
    });
    expect(checking).toHaveBeenCalledOnce();
    expect(show).not.toHaveBeenCalled();
  });

  it("shows the retry countdown from auto_retry_start", async () => {
    const retrying = vi.fn();
    const show = vi.fn();
    const handle = createRuntimeEventHandler({
      metricsOverlay: { onRuntimeEvent() {}, phase: () => "retrying" },
      workbench: { live: { hide() {}, show, retrying } },
      getTarget: () => ({ sessionId: "s" }),
      sessionStatus: { isWaiting: () => false },
      t: (key) => key,
      setStatus: () => {},
      sessionRuntime: {
        getState: () => ({
          status: {
            running: true,
            phase: "retrying",
            retry: { attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: "overloaded" },
          },
        }),
      },
    });
    await handle({
      type: "auto_retry_start",
      attempt: 1,
      maxAttempts: 3,
      delayMs: 2000,
      errorMessage: "overloaded",
    });
    expect(retrying).toHaveBeenCalledWith(
      expect.objectContaining({ attempt: 1, maxAttempts: 3, delayMs: 2000 }),
    );
    expect(show).not.toHaveBeenCalled();
  });

  it("shows the Pi stopped banner when the process closes mid-run", async () => {
    const showExit = vi.fn();
    const { handle } = handler({ piExit: { show: showExit } });
    await handle({ type: "runtime_closed" });
    expect(showExit).toHaveBeenCalledWith("s");
  });
});

describe("appended custom messages", () => {
  it("shows a displayed custom_message as a system note and skips hidden ones", async () => {
    /** @type {string[]} */
    const notes = [];
    const handle = createRuntimeEventHandler({
      metricsOverlay: { onRuntimeEvent() {}, phase: () => "idle" },
      workbench: {},
      getTarget: () => ({}),
      sessionStatus: { isWaiting: () => false },
      t: (key) => key,
      messageRenderer: { renderSystemMessage: (text) => notes.push(text) },
    });
    await handle({
      type: "entry_appended",
      entry: {
        type: "custom_message",
        customType: "spopi-verify",
        display: true,
        content: "`node check.mjs` failed after your edits (exit 1).",
      },
    });
    await handle({
      type: "entry_appended",
      entry: { type: "custom_message", customType: "x", display: false, content: "hidden" },
    });
    expect(notes).toEqual(["`node check.mjs` failed after your edits (exit 1)."]);
  });
});

describe("streaming flush and run refresh", () => {
  it("flushes before the final update on end, abort, and error", async () => {
    for (const stopReason of ["stop", "aborted", "error"]) {
      /** @type {string[]} */
      const order = [];
      const element = document.createElement("div");
      const handle = createRuntimeEventHandler({
        metricsOverlay: { onRuntimeEvent() {}, phase: () => "idle" },
        workbench: { live: { hide() {}, show() {} } },
        getTarget: () => ({ sessionId: "s" }),
        sessionStatus: { isWaiting: () => false },
        t: (key) => key,
        messageRenderer: {
          flushStreamingMessage: () => order.push("flush"),
          updateStreamingMessage: () => order.push("update"),
          finalizeStreamingMessage: () => order.push("finalize"),
        },
        assistantMessageStream: {
          finish: (message) => message,
        },
        getStreaming: () => ({ element, startedAt: 0 }),
        setStreaming: () => {},
        contextUsage: { setUsage() {}, setWorking() {} },
        getCurrentModelContextWindow: () => 0,
        getCurrentModelId: () => "m",
        hydrateHeaderSessionStats: () => {},
        convNav: { notifyNewMessage() {} },
        showProviderErrorIfNeeded() {},
        getInfoSidebar: () => null,
        liveTurn: { release() {}, fold() {} },
      });
      await handle({
        type: "message_end",
        message: { role: "assistant", stopReason, content: [{ type: "text", text: "x" }] },
      });
      expect(order).toEqual(["flush", "update", "finalize"]);
    }
  });

  it("refreshes header stats at most once per 10s, then once at settle", async () => {
    vi.useFakeTimers();
    try {
      const hydrateHeaderSessionStats = vi.fn();
      const refreshInfoPanel = vi.fn();
      const sidebar = document.createElement("div");
      const handle = createRuntimeEventHandler({
        metricsOverlay: { onRuntimeEvent() {}, phase: () => "idle" },
        workbench: { live: { hide() {}, show() {} } },
        getTarget: () => ({ sessionId: "s" }),
        sessionStatus: { isWaiting: () => false },
        t: (key) => key,
        messageRenderer: {
          updateStreamingMessage() {},
          finalizeStreamingMessage() {},
        },
        assistantMessageStream: { finish: (message) => message, reset() {} },
        getStreaming: () => ({ element: document.createElement("div"), startedAt: 0 }),
        setStreaming: () => {},
        setLastShownProviderError() {},
        setTurnWrittenPaths() {},
        getSidebar: () => null,
        contextUsage: { setUsage() {}, setWorking() {} },
        getCurrentModelContextWindow: () => 0,
        getCurrentModelId: () => "m",
        hydrateHeaderSessionStats,
        convNav: { notifyNewMessage() {} },
        showProviderErrorIfNeeded() {},
        getInfoSidebar: () => sidebar,
        refreshInfoPanel,
        liveTurn: { release() {}, fold() {} },
        settleForegroundAgent() {},
        getPendingForkSwitchCheck: () => null,
        setPendingForkSwitchCheck() {},
        checkAndAdoptForkedSession() {},
      });
      const end = () =>
        handle({
          type: "message_end",
          message: { role: "assistant", stopReason: "stop", content: [] },
        });
      await handle({ type: "agent_start" });
      await end();
      await Promise.resolve();
      await end();
      expect(hydrateHeaderSessionStats).toHaveBeenCalledTimes(1);
      expect(refreshInfoPanel).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(hydrateHeaderSessionStats).toHaveBeenCalledTimes(2);
      expect(refreshInfoPanel).toHaveBeenCalledTimes(2);
      await handle({ type: "agent_settled" });
      expect(hydrateHeaderSessionStats).toHaveBeenCalledTimes(3);
      expect(refreshInfoPanel).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("extension_ui_resolved", () => {
  it("clears waiting only when the resolved prompt is the one on screen", async () => {
    const setWaiting = vi.fn();
    const resolveFromHost = vi.fn((id) => id === "front");
    const handle = createRuntimeEventHandler({
      metricsOverlay: { onRuntimeEvent() {} },
      getTarget: () => ({ sessionId: "s" }),
      sessionStatus: { setWaiting, isWaiting: () => false },
      extensionUi: { resolveFromHost },
    });
    await handle({ type: "extension_ui_resolved", id: "back" });
    expect(setWaiting).not.toHaveBeenCalled();
    await handle({ type: "extension_ui_resolved", id: "front" });
    expect(setWaiting).toHaveBeenCalledWith(false);
  });
});
