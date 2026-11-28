// ABOUTME: Tests the in-memory ui.* preference cache.
// ABOUTME: Covers ui-store.js hydration, remote updates, and failed writes.

import { afterEach, expect, test, vi } from "vitest";
import { t } from "../i18n/i18n.js";
import {
  applyRemote,
  createUiStoreBinding,
  hydrateUiStore,
  isUiStoreHydrated,
  onUiStoreChange,
  resetUiStore,
  uiStore,
  uiStoreReady,
} from "./ui-store.js";

afterEach(() => {
  resetUiStore();
  vi.useRealTimers();
  for (const node of document.querySelectorAll(".notification-stack")) node.remove();
});

test("hydrateUiStore keeps strings and stringifies other JSON", async () => {
  await hydrateUiStore({
    list: async () => ({ "ui.a": true, "ui.b": "x", "ui.c": [1] }),
  });
  expect(uiStore.getItem("ui.a")).toBe("true");
  expect(uiStore.getItem("ui.b")).toBe("x");
  expect(uiStore.getItem("ui.c")).toBe("[1]");
});

test("retries a failed list and resolves uiStoreReady only after success", async () => {
  vi.useFakeTimers();
  let calls = 0;
  const pending = hydrateUiStore({
    list: () => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error("SPOPI Host runtime is disconnected"));
      return Promise.resolve({ "ui.sessions.archived": ["a", "b"] });
    },
  });
  let ready = false;
  const readyWatch = uiStoreReady.then(() => {
    ready = true;
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(calls).toBe(1);
  expect(ready).toBe(false);
  expect(isUiStoreHydrated()).toBe(false);
  await vi.advanceTimersByTimeAsync(1000);
  await pending;
  await readyWatch;
  expect(calls).toBe(2);
  expect(uiStore.getItem("ui.sessions.archived")).toBe(JSON.stringify(["a", "b"]));
  expect(isUiStoreHydrated()).toBe(true);
});

test("a key written during the load keeps the written value", async () => {
  let release = () => {};
  const pending = hydrateUiStore({
    list: () =>
      new Promise((resolve) => {
        release = () => resolve({ "ui.a": "server", "ui.b": 2 });
      }),
  });
  uiStore.setItem("ui.a", "local");
  release();
  await pending;
  expect(uiStore.getItem("ui.a")).toBe("local");
  expect(uiStore.getItem("ui.b")).toBe("2");
  expect(isUiStoreHydrated()).toBe(true);
});

test("applyRemote updates the cache and notifies", () => {
  const listener = vi.fn();
  const unsubscribe = onUiStoreChange(listener);
  applyRemote("ui.sessions.archived", ["a"]);
  expect(uiStore.getItem("ui.sessions.archived")).toBe(JSON.stringify(["a"]));
  expect(listener).toHaveBeenCalledWith("ui.sessions.archived", ["a"]);
  applyRemote("ui.sessions.archived", null);
  expect(uiStore.getItem("ui.sessions.archived")).toBeNull();
  expect(listener).toHaveBeenCalledTimes(2);
  unsubscribe();
  applyRemote("ui.theme", "dawn");
  expect(listener).toHaveBeenCalledTimes(2);
});

test("a failed write is reported once and replayed after reconnect", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  let fail = true;
  const set = vi.fn((key, value) => {
    if (fail) return Promise.reject(new Error("down"));
    return Promise.resolve(value ?? key);
  });
  const list = vi.fn(async () => ({
    "ui.layout.sidebar": true,
    "ui.sessions.archived": ["server"],
  }));
  createUiStoreBinding({ set, list });
  uiStore.setItem("ui.sessions.archived", JSON.stringify(["a", "b"]));
  uiStore.setItem("ui.theme", "dawn");
  await vi.waitFor(() => expect(document.querySelectorAll(".notification")).toHaveLength(1));
  expect(document.querySelector(".notification-message")?.textContent).toBe(
    t("notifications.saveDeferred"),
  );
  fail = false;
  document.dispatchEvent(new CustomEvent("spopi-host-reconnected"));
  await vi.waitFor(() => expect(uiStore.getItem("ui.layout.sidebar")).toBe("true"));
  expect(uiStore.getItem("ui.sessions.archived")).toBe(JSON.stringify(["a", "b"]));
  expect(set).toHaveBeenCalledWith("ui.sessions.archived", ["a", "b"]);
  expect(set).toHaveBeenCalledWith("ui.theme", "dawn");
  expect(list).toHaveBeenCalledWith("ui.");
});
