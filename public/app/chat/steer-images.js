// ABOUTME: Remembers images on steering messages, which clear_queue returns as text only.
// ABOUTME: Queue edits attach those images again, matched by text in the order they were sent.

/**
 * @typedef {{ text: string, images?: unknown[] }} SteerImageEntry
 */

/** @type {SteerImageEntry[]} */
let sent = [];
/** Empty until a steer is sent, and again after Pi reports an empty steering queue. */
let queueEmpty = true;

/**
 * @param {unknown} message
 * @param {unknown[] | null | undefined} [images]
 */
export function rememberSteer(message, images) {
  const text = String(message ?? "");
  if (!text) return;
  if (queueEmpty) sent = [];
  queueEmpty = false;
  /** @type {SteerImageEntry} */
  const entry = { text };
  if (Array.isArray(images) && images.length) entry.images = images.slice();
  sent.push(entry);
}

/**
 * @param {readonly SteerImageEntry[]} entries
 */
export function replaceSteerImages(entries) {
  sent = entries.map((entry) => ({
    text: entry.text,
    ...(entry.images?.length ? { images: entry.images.slice() } : {}),
  }));
  queueEmpty = sent.length === 0;
}

/** @returns {SteerImageEntry[]} */
export function snapshotSteerImages() {
  return sent.map((entry) => ({
    text: entry.text,
    ...(entry.images?.length ? { images: entry.images.slice() } : {}),
  }));
}

/**
 * Align memory with the steering texts Pi still holds. An empty update is what
 * clear_queue emits before the texts come back, so images stay until requeue.
 * @param {unknown} steering
 */
export function syncSteerImages(steering) {
  if (!Array.isArray(steering)) return;
  if (steering.length === 0) {
    queueEmpty = true;
    return;
  }
  queueEmpty = false;
  const pool = sent.slice();
  /** @type {SteerImageEntry[]} */
  const next = [];
  for (const item of steering) {
    const text = String(item ?? "");
    const index = pool.findIndex((entry) => entry.text === text);
    if (index < 0) {
      next.push({ text });
      continue;
    }
    const [entry] = pool.splice(index, 1);
    next.push(entry);
  }
  sent = next;
}

/**
 * @param {readonly SteerImageEntry[]} snapshot
 * @param {readonly unknown[]} texts
 * @returns {Array<{ message: string, images?: unknown[] }>}
 */
export function pairSteerImages(snapshot, texts) {
  const pool = snapshot.map((entry) => ({
    text: entry.text,
    ...(entry.images?.length ? { images: entry.images.slice() } : {}),
  }));
  return texts.map((item) => {
    const message = String(item ?? "");
    const index = pool.findIndex((entry) => entry.text === message);
    if (index < 0) return { message };
    const [entry] = pool.splice(index, 1);
    return entry.images?.length ? { message, images: entry.images } : { message };
  });
}
