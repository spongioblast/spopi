// ABOUTME: Tests git-refresh-hooks.
// ABOUTME: Includes "bash tool end refreshes after 500ms".
// ABOUTME: Debounce contract for Git refresh hooks.

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { emitTerminalInput } from "../terminal/terminal-input-action.js";
import { createGitRefreshHooks } from "./git-refresh-hooks.js";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test("bash tool end refreshes after 500ms", () => {
  const refresh = vi.fn();
  const hooks = createGitRefreshHooks({ refresh, isVisible: () => true });
  hooks.onFrame({ type: "tool_execution_end", toolName: "bash" });
  expect(refresh).not.toHaveBeenCalled();
  vi.advanceTimersByTime(499);
  expect(refresh).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(refresh).toHaveBeenCalledTimes(1);
  hooks.destroy();
});

test("shell Enter refreshes after 2s", () => {
  const refresh = vi.fn();
  const hooks = createGitRefreshHooks({ refresh, isVisible: () => true });
  emitTerminalInput({ data: "git status\r" });
  vi.advanceTimersByTime(1999);
  expect(refresh).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(refresh).toHaveBeenCalledTimes(1);
  hooks.destroy();
});

test("edit and write tool ends refresh after 500ms", () => {
  const refresh = vi.fn();
  const refreshHeader = vi.fn();
  const hooks = createGitRefreshHooks({ refresh, refreshHeader, isVisible: () => true });
  hooks.onFrame({ type: "tool_execution_end", toolName: "edit" });
  hooks.onFrame({ type: "tool_execution_end", tool_name: "write" });
  vi.advanceTimersByTime(499);
  expect(refresh).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(refreshHeader).toHaveBeenCalledTimes(1);
  hooks.onFrame({ type: "tool_execution_end", toolName: "read" });
  vi.advanceTimersByTime(500);
  expect(refresh).toHaveBeenCalledTimes(1);
  hooks.destroy();
});

test("agent_settled refreshes at once and drops a pending tool refresh", () => {
  const refresh = vi.fn();
  const refreshHeader = vi.fn();
  const hooks = createGitRefreshHooks({ refresh, refreshHeader, isVisible: () => false });
  hooks.onFrame({ type: "tool_execution_end", toolName: "write" });
  hooks.onFrame({ type: "agent_settled" });
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(refreshHeader).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(500);
  expect(refresh).toHaveBeenCalledTimes(1);
  hooks.destroy();
});

test("window focus and becoming visible refresh only while the Git tab shows", () => {
  const refresh = vi.fn();
  const refreshHeader = vi.fn();
  let visible = true;
  const hooks = createGitRefreshHooks({ refresh, refreshHeader, isVisible: () => visible });
  window.dispatchEvent(new Event("focus"));
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(refreshHeader).toHaveBeenCalledTimes(1);
  visible = false;
  window.dispatchEvent(new Event("focus"));
  expect(refresh).toHaveBeenCalledTimes(1);

  const state = { value: "hidden" };
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state.value,
  });
  document.dispatchEvent(new Event("visibilitychange"));
  expect(refresh).toHaveBeenCalledTimes(1);
  visible = true;
  state.value = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(refreshHeader).toHaveBeenCalledTimes(2);
  hooks.destroy();
  window.dispatchEvent(new Event("focus"));
  expect(refresh).toHaveBeenCalledTimes(2);
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => "visible",
  });
});

test("polls every 15s only while the Git tab is visible", () => {
  const refresh = vi.fn();
  let visible = true;
  const hooks = createGitRefreshHooks({ refresh, isVisible: () => visible });
  hooks.setGitVisible(true);
  vi.advanceTimersByTime(15000);
  expect(refresh).toHaveBeenCalledTimes(1);
  visible = false;
  hooks.setGitVisible(false);
  vi.advanceTimersByTime(30000);
  expect(refresh).toHaveBeenCalledTimes(1);
  hooks.destroy();
});
