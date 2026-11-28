// ABOUTME: Tests the composer submit path against the model gate.
// ABOUTME: A held prompt keeps its draft; a slash command still runs without a model.

import { expect, test, vi } from "vitest";
import { armSteer, disarmSteer, mountComposer } from "./mount-composer.js";
import {
  rememberDraftComposer,
  resetOpenDrafts,
  restoreOpenDraft,
  saveOpenDraft,
} from "./session-drafts.js";

/**
 * @param {{
 *   allowPrompt?: () => boolean,
 *   catalog?: Map<string, any>,
 *   piCommands?: Record<string, any>,
 *   working?: boolean,
 *   messageRenderer?: { renderSystemMessage: (text: string) => void },
 * }} [options]
 */
function makeComposer({
  allowPrompt,
  catalog = new Map(),
  piCommands,
  working = false,
  messageRenderer = { renderSystemMessage() {} },
} = {}) {
  disarmSteer();
  const input = document.createElement("textarea");
  const form = document.createElement("form");
  form.append(input);
  const runtime = { request: vi.fn(async () => ({})) };
  const { sendComposerInput } = mountComposer({
    input,
    form,
    imageAttachments: { getImages: () => [], clear() {}, setImages() {} },
    composerAutoResize: { sync() {} },
    commandCompatibility: { beginCommand() {} },
    runtime,
    messageRenderer,
    showError: vi.fn(),
    isWorking: () => working,
    getTarget: () => ({ workspaceId: "w", sessionId: "s" }),
    getCommandCatalog: () => catalog,
    clearPendingFork() {},
    allowPrompt,
    piCommands,
  });
  return { input, runtime, sendComposerInput };
}

test("a prompt without a usable model stays in the box and never reaches Pi", async () => {
  const allowPrompt = vi.fn(() => false);
  const { input, runtime, sendComposerInput } = makeComposer({ allowPrompt });
  input.value = "hello";
  await sendComposerInput({ altKey: false });
  expect(allowPrompt).toHaveBeenCalledOnce();
  expect(runtime.request).not.toHaveBeenCalled();
  expect(input.value).toBe("hello");
});

test("a slash command still runs while no model is usable", async () => {
  const allowPrompt = vi.fn(() => false);
  const catalog = new Map([["login", { type: "extension", capabilityState: "enabled" }]]);
  const { input, runtime, sendComposerInput } = makeComposer({ allowPrompt, catalog });
  input.value = "/login";
  await sendComposerInput({ altKey: false });
  expect(allowPrompt).not.toHaveBeenCalled();
  expect(runtime.request).toHaveBeenCalledOnce();
  expect(runtime.request.mock.calls[0][0]).toMatchObject({ type: "prompt", message: "/login" });
});

test("bare /mcp sends nothing to the runtime", async () => {
  const catalog = new Map([
    ["mcp", { type: "builtin", action: "mcp", capabilityState: "enabled", passArgsToPi: true }],
  ]);
  const { input, runtime, sendComposerInput } = makeComposer({ catalog });
  input.value = "/mcp";
  await sendComposerInput({ altKey: false });
  expect(runtime.request).not.toHaveBeenCalled();
});

test("/compact runs Pi's compact command with its text and never prompts the model", async () => {
  const compact = vi.fn(async () => {});
  const catalog = new Map([
    ["compact", { type: "pi", action: "pi_compact", capabilityState: "enabled" }],
  ]);
  const { input, runtime, sendComposerInput } = makeComposer({
    catalog,
    piCommands: { pi_compact: compact },
  });
  input.value = "/compact keep the API notes";
  await sendComposerInput({ altKey: false });
  expect(compact).toHaveBeenCalledWith("keep the API notes");
  expect(runtime.request).not.toHaveBeenCalled();
  expect(input.value).toBe("");
});

test("a failed built-in keeps the draft", async () => {
  const catalog = new Map([
    ["compact", { type: "pi", action: "pi_compact", capabilityState: "enabled" }],
  ]);
  const { input, sendComposerInput } = makeComposer({
    catalog,
    piCommands: { pi_compact: vi.fn(async () => Promise.reject(new Error("Nothing to compact"))) },
  });
  input.value = "/compact";
  await expect(sendComposerInput({ altKey: false })).rejects.toThrow("Nothing to compact");
  expect(input.value).toBe("/compact");
});

test("while Pi works, Enter queues and an armed Steer sends one steer", async () => {
  const { input, runtime, sendComposerInput } = makeComposer({ working: true });
  input.value = "later";
  await sendComposerInput({ altKey: false });
  expect(runtime.request.mock.calls[0][0]).toMatchObject({ type: "follow_up", message: "later" });

  armSteer();
  expect(input.placeholder).toBe("chat.steerPlaceholder");
  input.value = "now";
  await sendComposerInput({ altKey: false });
  expect(runtime.request.mock.calls[1][0]).toMatchObject({ type: "steer", message: "now" });
  expect(input.placeholder).toBe("chat.queuePlaceholder");

  input.value = "again";
  await sendComposerInput({ altKey: true });
  expect(runtime.request.mock.calls[2][0]).toMatchObject({ type: "steer", message: "again" });
});

test("an empty blur disarms a one-shot steer", async () => {
  const { input } = makeComposer({ working: true });
  armSteer();
  input.dispatchEvent(new FocusEvent("blur"));
  expect(input.placeholder).toBe("chat.queuePlaceholder");
});

test("show_help describes queueing with Enter and steering with Alt+Enter", async () => {
  const messages = [];
  const catalog = new Map([
    ["help", { type: "builtin", action: "show_help", capabilityState: "enabled" }],
  ]);
  const { input, sendComposerInput } = makeComposer({
    catalog,
    messageRenderer: { renderSystemMessage: (text) => messages.push(text) },
  });
  input.value = "/help";
  await sendComposerInput({ altKey: false });
  expect(messages[0]).toContain("Alt+Enter steers");
  expect(messages[0]).toContain("Enter queues");
});

test("an allowed prompt is sent and the box clears", async () => {
  const { input, runtime, sendComposerInput } = makeComposer({ allowPrompt: () => true });
  input.value = "hello";
  await sendComposerInput({ altKey: false });
  expect(runtime.request.mock.calls[0][0]).toMatchObject({ type: "prompt", message: "hello" });
  expect(input.value).toBe("");
});

test("a successful send clears that session's draft", async () => {
  resetOpenDrafts();
  const { input, sendComposerInput } = makeComposer({ allowPrompt: () => true });
  rememberDraftComposer({
    input,
    images: { getImages: () => [], setImages() {} },
    resize: { sync() {} },
  });
  input.value = "hello";
  saveOpenDraft("s");
  await sendComposerInput({ altKey: false });
  input.value = "should not come back";
  restoreOpenDraft("s");
  expect(input.value).toBe("");
});
