// ABOUTME: Tests per-session composer drafts.
// ABOUTME: Text is stored for the tab; images stay in memory and return on switch.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearOpenDraft,
  createSessionDrafts,
  DRAFTS_STORAGE_KEY,
  openDraftIsEmpty,
  rememberDraftComposer,
  resetOpenDrafts,
  restoreOpenDraft,
  saveOpenDraft,
  swapSessionDraft,
} from "./session-drafts.js";

/**
 * @param {Record<string, string>} [initial]
 */
function memoryStorage(initial = {}) {
  /** @type {Record<string, string>} */
  const data = { ...initial };
  return {
    data,
    getItem(key) {
      return Object.hasOwn(data, key) ? data[key] : null;
    },
    setItem(key, value) {
      data[key] = value;
    },
    removeItem(key) {
      delete data[key];
    },
  };
}

describe("createSessionDrafts", () => {
  it("saves and restores two sessions, keeping images out of sessionStorage", () => {
    const storage = memoryStorage();
    const store = createSessionDrafts(storage);
    const image = { type: "image", data: "abc", mimeType: "image/png" };
    store.save("a", { text: "from a", images: [image] });
    store.save("b", { text: "from b", images: [] });

    expect(store.restore("a")).toEqual({ text: "from a", images: [image] });
    expect(store.restore("b")).toEqual({ text: "from b", images: [] });
    expect(JSON.parse(storage.data[DRAFTS_STORAGE_KEY] ?? "{}")).toEqual({
      a: "from a",
      b: "from b",
    });

    const reloaded = createSessionDrafts(storage);
    expect(reloaded.restore("a")).toEqual({ text: "from a", images: [] });
  });

  it("keeps an image-only draft in memory and drops it from storage", () => {
    const storage = memoryStorage();
    const store = createSessionDrafts(storage);
    const image = { type: "image", data: "abc", mimeType: "image/png" };
    store.save("a", { text: "", images: [image] });
    expect(store.restore("a").images).toEqual([image]);
    expect(storage.data[DRAFTS_STORAGE_KEY]).toBeUndefined();
  });

  it("clears a sent draft and ignores a broken stored value", () => {
    const storage = memoryStorage({ [DRAFTS_STORAGE_KEY]: "{" });
    const store = createSessionDrafts(storage);
    expect(store.restore("a")).toEqual({ text: "", images: [] });
    store.save("a", { text: "keep", images: [] });
    store.clear("a");
    expect(store.restore("a")).toEqual({ text: "", images: [] });
    expect(storage.data[DRAFTS_STORAGE_KEY]).toBeUndefined();
  });

  it("swaps the composer across two sessions", () => {
    const store = createSessionDrafts(memoryStorage());
    const box = composerBox("draft a", [{ type: "image", data: "a" }]);
    store.save("b", { text: "draft b", images: [{ type: "image", data: "b" }] });
    swapSessionDraft(store, box, "a", "b");
    expect(box.input.value).toBe("draft b");
    expect(box.images.getImages()).toEqual([{ type: "image", data: "b" }]);
    expect(box.resize.sync).toHaveBeenCalledOnce();
    expect(store.restore("a")).toEqual({
      text: "draft a",
      images: [{ type: "image", data: "a" }],
    });

    swapSessionDraft(store, box, "b", "a");
    expect(box.input.value).toBe("draft a");
    expect(box.images.getImages()).toEqual([{ type: "image", data: "a" }]);
  });
});

describe("open session drafts", () => {
  beforeEach(() => {
    resetOpenDrafts(memoryStorage());
  });

  it("saves the open composer and restores it for that session", () => {
    const box = composerBox("hello", [{ type: "image", data: "img" }]);
    rememberDraftComposer(box);
    expect(openDraftIsEmpty()).toBe(false);
    saveOpenDraft("s1");
    box.input.value = "";
    box.images.setImages([]);
    restoreOpenDraft("s1");
    expect(box.input.value).toBe("hello");
    expect(box.images.getImages()).toEqual([{ type: "image", data: "img" }]);
    clearOpenDraft("s1");
    box.input.value = "stale";
    restoreOpenDraft("s1");
    expect(box.input.value).toBe("");
  });
});

/**
 * @param {string} text
 * @param {unknown[]} images
 */
function composerBox(text, images) {
  /** @type {unknown[]} */
  let current = images;
  return {
    input: { value: text },
    images: {
      getImages: () => current.slice(),
      setImages(next) {
        current = next.slice();
      },
    },
    resize: { sync: vi.fn() },
  };
}
