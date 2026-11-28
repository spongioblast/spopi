// ABOUTME: Per-session composer drafts: text and images in memory, text in this tab.
// ABOUTME: A switch saves the open draft and restores the next one. Send clears it.

export const DRAFTS_STORAGE_KEY = "spopi.drafts.v1";

/**
 * @typedef {{ text: string, images: unknown[] }} SessionDraft
 * @typedef {{
 *   getItem: (key: string) => string | null,
 *   setItem: (key: string, value: string) => void,
 *   removeItem: (key: string) => void,
 * }} DraftStorage
 * @typedef {{
 *   input: { value: string },
 *   images?: { getImages: () => unknown[], setImages: (images: unknown[]) => void } | null,
 *   resize?: { sync: () => void } | null,
 * }} DraftComposer
 */

/**
 * @param {DraftStorage | null | undefined} [storage]
 */
export function createSessionDrafts(storage) {
  /** @type {Map<string, SessionDraft>} */
  const drafts = new Map();

  function readStorage() {
    if (!storage) return;
    try {
      const raw = storage.getItem(DRAFTS_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      for (const [id, text] of Object.entries(parsed)) {
        if (!id || typeof text !== "string" || !text) continue;
        const current = drafts.get(id);
        drafts.set(id, { text, images: current?.images?.slice() ?? [] });
      }
    } catch {
      // A bad tab value must not block the composer.
    }
  }

  function persist() {
    if (!storage) return;
    /** @type {Record<string, string>} */
    const text = {};
    for (const [id, draft] of drafts) {
      if (draft.text) text[id] = draft.text;
    }
    try {
      if (Object.keys(text).length === 0) storage.removeItem(DRAFTS_STORAGE_KEY);
      else storage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(text));
    } catch {
      // The in-memory map is still the live draft.
    }
  }

  readStorage();

  return {
    /**
     * @param {string} sessionId
     * @param {{ text?: unknown, images?: unknown }} draft
     */
    save(sessionId, draft) {
      if (!sessionId) return;
      const text = typeof draft?.text === "string" ? draft.text : "";
      const images = Array.isArray(draft?.images) ? draft.images.slice() : [];
      if (!text && images.length === 0) drafts.delete(sessionId);
      else drafts.set(sessionId, { text, images });
      persist();
    },
    /**
     * @param {string} sessionId
     * @returns {SessionDraft}
     */
    restore(sessionId) {
      const draft = sessionId ? drafts.get(sessionId) : undefined;
      return draft ? { text: draft.text, images: draft.images.slice() } : { text: "", images: [] };
    },
    /** @param {string} sessionId */
    clear(sessionId) {
      if (!sessionId || !drafts.has(sessionId)) return;
      drafts.delete(sessionId);
      persist();
    },
    /**
     * A temporary id promoted to Pi's id is the same chat.
     * @param {string} fromId
     * @param {string} toId
     */
    rekey(fromId, toId) {
      if (!fromId || !toId || fromId === toId) return;
      const draft = drafts.get(fromId);
      if (!draft) return;
      drafts.delete(fromId);
      if (!drafts.has(toId)) drafts.set(toId, draft);
      persist();
    },
  };
}

/**
 * @param {ReturnType<typeof createSessionDrafts>} store
 * @param {DraftComposer} box
 * @param {string} fromId
 * @param {string} toId
 */
export function swapSessionDraft(store, box, fromId, toId) {
  store.save(fromId, {
    text: box.input.value,
    images: box.images?.getImages?.() ?? [],
  });
  const next = store.restore(toId);
  box.input.value = next.text;
  box.images?.setImages?.(next.images);
  box.resize?.sync?.();
}

/** @type {DraftComposer | null} */
let composer = null;
/** @type {ReturnType<typeof createSessionDrafts>} */
let openDrafts = createSessionDrafts(storageOrNull());

function storageOrNull() {
  try {
    if (typeof sessionStorage === "undefined") return null;
    return sessionStorage;
  } catch {
    return null;
  }
}

/** @param {DraftStorage | null | undefined} [storage] */
export function resetOpenDrafts(storage) {
  openDrafts = createSessionDrafts(storage === undefined ? storageOrNull() : storage);
  composer = null;
}

/** @param {DraftComposer | null} next */
export function rememberDraftComposer(next) {
  composer = next;
}

/** @returns {boolean} */
export function openDraftIsEmpty() {
  if (!composer) return true;
  const images = composer.images?.getImages?.() ?? [];
  return !composer.input.value && images.length === 0;
}

function readComposer() {
  return {
    text: composer?.input?.value ?? "",
    images: composer?.images?.getImages?.() ?? [],
  };
}

/** @param {SessionDraft} draft */
function writeComposer(draft) {
  if (!composer) return;
  composer.input.value = draft.text;
  composer.images?.setImages?.(draft.images);
  composer.resize?.sync?.();
}

/** @param {string | null | undefined} sessionId */
export function saveOpenDraft(sessionId) {
  if (!sessionId || !composer) return;
  openDrafts.save(sessionId, readComposer());
}

/** @param {string | null | undefined} sessionId */
export function restoreOpenDraft(sessionId) {
  if (!sessionId || !composer) return;
  writeComposer(openDrafts.restore(sessionId));
}

/** @param {string | null | undefined} sessionId */
export function clearOpenDraft(sessionId) {
  if (!sessionId) return;
  openDrafts.clear(sessionId);
}

/**
 * @param {string | null | undefined} fromId
 * @param {string | null | undefined} toId
 */
export function rekeyOpenDraft(fromId, toId) {
  if (!fromId || !toId) return;
  openDrafts.rekey(fromId, toId);
}
