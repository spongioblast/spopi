// ABOUTME: Tests image-history pruning: batch boundaries, oldest-first omission, and a stable prefix.
// ABOUTME: Messages are plain objects shaped like Pi user and tool-result messages.

import { describe, expect, it } from "vitest";
import { OMITTED_IMAGE_NOTE, omittedImageCount, pruneImageHistory } from "./image-history";

const image = (id: number) => ({ type: "image", data: `img-${id}`, mimeType: "image/jpeg" });

function session(count: number) {
  return Array.from({ length: count }, (_, id) => ({
    role: "toolResult",
    content: [{ type: "text", text: `read ${id}` }, image(id)],
  }));
}

const imageIds = (messages: Array<{ content: unknown }>) =>
  messages.flatMap((message) =>
    (message.content as Array<{ type: string; data?: string }>)
      .filter((part) => part.type === "image")
      .map((part) => part.data),
  );

describe("image history", () => {
  it("omits whole batches once the limit is passed", () => {
    expect(omittedImageCount(40, 40, 20)).toBe(0);
    expect(omittedImageCount(41, 40, 20)).toBe(20);
    expect(omittedImageCount(60, 40, 20)).toBe(20);
    expect(omittedImageCount(61, 40, 20)).toBe(40);
  });

  it("returns the same array when nothing is omitted", () => {
    const messages = session(40);
    expect(pruneImageHistory(messages)).toBe(messages);
  });

  it("replaces the oldest images with a note and keeps the rest", () => {
    const messages = session(41);
    const pruned = pruneImageHistory(messages);
    expect(imageIds(pruned)).toEqual(imageIds(messages).slice(20));
    expect(pruned[0].content).toEqual([
      { type: "text", text: "read 0" },
      { type: "text", text: OMITTED_IMAGE_NOTE },
    ]);
    expect(messages[0].content[1]).toEqual(image(0));
  });

  it("keeps earlier pruned messages identical while new images arrive within a batch", () => {
    const first = pruneImageHistory(session(45));
    const later = pruneImageHistory(session(59));
    expect(later.slice(0, first.length)).toEqual(first);
  });

  it("counts images in user messages and ignores string content", () => {
    const messages = [
      { role: "user", content: "plain text" },
      { role: "user", content: [image(0), image(1), image(2)] },
    ];
    const pruned = pruneImageHistory(messages, 2, 2);
    expect(pruned[0]).toBe(messages[0]);
    expect(imageIds(pruned.slice(1))).toEqual(["img-2"]);
  });
});
