// ABOUTME: Counts markdown and code-block work for a long streamed reply.
// ABOUTME: A 100 ms window parses once; the old path parsed on every update.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { MessageRenderer } from "./message-renderer.js";

const counts = vi.hoisted(() => ({ streaming: 0, final: 0, enhance: 0 }));

vi.mock("./markdown.js", async () => {
  const actual = await vi.importActual("./markdown.js");
  return {
    ...actual,
    /**
     * @param {string} text
     */
    renderStreamingMarkdown(text) {
      counts.streaming += 1;
      return actual.renderStreamingMarkdown(text);
    },
    /**
     * @param {string} text
     */
    renderMarkdown(text) {
      counts.final += 1;
      return actual.renderMarkdown(text);
    },
  };
});

vi.mock("./message-markup.js", async () => {
  const actual = await vi.importActual("./message-markup.js");
  return {
    ...actual,
    /**
     * @param {HTMLElement} root
     */
    enhanceCodeBlocks(root) {
      counts.enhance += 1;
      return actual.enhanceCodeBlocks(root);
    },
  };
});

const CODE = [
  "```js\nfunction alpha(n) {\n  return n + 1;\n}\n```\n",
  "```py\ndef beta(n):\n    return n + 2\n```\n",
  "```rs\nfn gamma(n: i32) -> i32 {\n    n + 3\n}\n```\n",
];

/**
 * Same shape as STREAM:long in scripts/testing/fake-openai-server.mjs:
 * 4,000 words, three fenced blocks, 32-character chunks.
 * @returns {string[]}
 */
function longStreamChunks() {
  const prose = "alpha ".repeat(4000);
  /** @type {string[]} */
  const chunks = [];
  for (let i = 0; i < prose.length; i += 32) chunks.push(prose.slice(i, i + 32));
  const at = [0.25, 0.5, 0.75].map((ratio) => Math.floor(chunks.length * ratio));
  for (let i = CODE.length - 1; i >= 0; i -= 1) chunks.splice(at[i], 0, `\n${CODE[i]}`);
  return chunks;
}

/**
 * @param {string[]} chunks
 */
function joinedPrefixes(chunks) {
  /** @type {string[]} */
  const prefixes = [];
  let text = "";
  for (const chunk of chunks) {
    text += chunk;
    prefixes.push(text);
  }
  return prefixes;
}

describe("streaming paint counts", () => {
  /** @type {HTMLElement} */
  let container;
  /** @type {MessageRenderer} */
  let renderer;
  /** @type {Array<FrameRequestCallback | null>} */
  let frames;

  beforeEach(() => {
    counts.streaming = 0;
    counts.final = 0;
    counts.enhance = 0;
    frames = [];
    vi.stubGlobal("requestAnimationFrame", (/** @type {FrameRequestCallback} */ callback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", (/** @type {number} */ id) => {
      frames[id - 1] = null;
    });
    container = document.createElement("div");
    renderer = new MessageRenderer(container);
  });

  it("parses a 4000-token burst once per 100ms, not once per chunk", () => {
    vi.useFakeTimers();
    const chunks = longStreamChunks();
    const prefixes = joinedPrefixes(chunks);
    const el = renderer.renderAssistantMessage({ content: "" }, true);
    counts.streaming = 0;
    counts.final = 0;
    counts.enhance = 0;
    const started = performance.now();
    for (const text of prefixes) renderer.updateStreamingMessage(el, text);
    expect(counts.streaming).toBe(0);
    vi.advanceTimersByTime(0);
    const elapsedMs = performance.now() - started;
    expect(chunks.length).toBe(753);
    expect(counts.streaming).toBe(1);
    expect(counts.enhance).toBe(1);
    expect(elapsedMs).toBeLessThan(5_000);
    expect(el.querySelectorAll("pre")).toHaveLength(3);
    renderer.updateStreamingMessage(el, `${prefixes.at(-1)} tail`);
    vi.advanceTimersByTime(50);
    expect(counts.streaming).toBe(1);
    vi.advanceTimersByTime(50);
    expect(counts.streaming).toBe(2);
    renderer.finalizeStreamingMessage(el);
    expect(el.textContent).toContain("tail");
    vi.useRealTimers();
  });

  it("enhances on a pre-count change when each chunk is its own frame", () => {
    // Same transitions as STREAM:long: prose, then a fence, repeated three times.
    // A frame per chunk of the 753-chunk script would render 753 times and enhance
    // 4 times (the first paint, then one per new pre). This shorter script has
    // those same transitions.
    const prose = Array.from({ length: 12 }, (_, index) => `alpha ${index} `);
    const chunks = [
      ...prose.slice(0, 4),
      `\n${CODE[0]}`,
      ...prose.slice(4, 8),
      `\n${CODE[1]}`,
      ...prose.slice(8),
      `\n${CODE[2]}`,
    ];
    const el = renderer.renderAssistantMessage({ content: "" }, true);
    counts.streaming = 0;
    counts.final = 0;
    counts.enhance = 0;
    for (const text of joinedPrefixes(chunks)) {
      renderer.updateStreamingMessage(el, text);
      renderer.flushStreamingMessage(el);
    }
    expect(counts.streaming).toBe(chunks.length);
    expect({
      pres: el.querySelectorAll("pre").length,
      enhance: counts.enhance,
    }).toEqual({ pres: 3, enhance: 4 });
  });
});
