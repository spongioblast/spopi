// ABOUTME: Replaces the oldest images in the prompt with a text note once a session holds too many.
// ABOUTME: The session file keeps every image; only what the model receives is trimmed.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const MAX_PROMPT_IMAGES = 40;
export const IMAGE_PRUNE_BATCH = 20;
export const OMITTED_IMAGE_NOTE =
  "[Older image omitted to save context. Read the file again if you need to see it.]";

type Part = { type?: unknown };

const isImage = (part: unknown): boolean =>
  Boolean(part) && typeof part === "object" && (part as Part).type === "image";

const partsOf = (message: object): unknown[] | null => {
  const content = (message as { content?: unknown }).content;
  return Array.isArray(content) ? content : null;
};

/**
 * How many of the oldest images to omit. The count moves in whole batches, so the prompt prefix
 * (and a server's prefix cache) stays the same for `batch` new images between cuts.
 */
export function omittedImageCount(total: number, maxImages: number, batch: number): number {
  if (total <= maxImages) return 0;
  return Math.min(total, batch * Math.ceil((total - maxImages) / batch));
}

/** Returns the messages unchanged when nothing is omitted. */
export function pruneImageHistory<T extends object>(
  messages: T[],
  maxImages = MAX_PROMPT_IMAGES,
  batch = IMAGE_PRUNE_BATCH,
): T[] {
  let total = 0;
  for (const message of messages) total += partsOf(message)?.filter(isImage).length ?? 0;
  let remaining = omittedImageCount(total, maxImages, batch);
  if (remaining === 0) return messages;
  return messages.map((message) => {
    const parts = partsOf(message);
    if (remaining === 0 || !parts?.some(isImage)) return message;
    const content = parts.map((part) => {
      if (remaining === 0 || !isImage(part)) return part;
      remaining -= 1;
      return { type: "text", text: OMITTED_IMAGE_NOTE };
    });
    return { ...message, content };
  });
}

export function registerImageHistory(pi: ExtensionAPI) {
  pi.on("context", (event) => {
    const messages = pruneImageHistory(event.messages);
    return messages === event.messages ? undefined : { messages };
  });
}
