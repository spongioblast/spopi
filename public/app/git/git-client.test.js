// ABOUTME: Verifies Git broker request correlation.
// ABOUTME: Covers timeout cleanup, write failures, and HEAD text errors.

import { describe, expect, it, vi } from "vitest";
import { GitClient } from "./git-client.js";

describe("GitClient", () => {
  it("sends a command without a stored generation", async () => {
    const send = vi.fn();
    const client = new GitClient({ send, timeoutMs: 100 });
    const requestId = client.command({ type: "status" });
    const promise = client._await(requestId, (m) => m.type === "git_status", 100);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId,
        type: "git_command",
        command: { type: "status" },
      }),
    );
    expect(send.mock.calls[0][0]).not.toHaveProperty("generation");
    expect(client.resolveResponse({ requestId, type: "git_status" })).toBe(true);
    await expect(promise).resolves.toMatchObject({ type: "git_status" });
  });
  it("resolves pending requests on reset", async () => {
    const send = vi.fn();
    const client = new GitClient({ send });
    const id = client.command({ type: "status" });
    const promise = client._await(id, () => true, 1000);
    client.reset();
    await expect(promise).resolves.toBeNull();
    expect(client.command({ type: "status" })).toMatch(/^git-/);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it("builds independent history command frames", () => {
    const send = vi.fn();
    const client = new GitClient({ send });
    const logId = client.log(50, null);
    const detailId = client.logDetail("aabb");
    const diffId = client.commitDiff("aabb", "YS50eHQ=");
    expect(new Set([logId, detailId, diffId]).size).toBe(3);
    expect(send.mock.calls.map(([frame]) => frame.command)).toEqual([
      { type: "log", limit: 50, before: null },
      { type: "log_detail", oid: "aabb" },
      { type: "commit_diff", commitOid: "aabb", pathBytesBase64: "YS50eHQ=" },
    ]);
  });
  it("releases a pending write when the broker reports failure", () => {
    const client = new GitClient({ send: vi.fn() });
    const writeId = client.write("stage", []);

    expect(client.consumeWriteFailure({ requestId: writeId })).toBe(true);
    expect(client.consumeWriteFailure({ requestId: writeId })).toBe(false);
  });
  it("sends a commit with the expected HEAD, index tree, and partial flag", () => {
    const send = vi.fn();
    const client = new GitClient({ send });
    client.commit({
      message: "feat: x",
      expectedHeadOid: "abc",
      expectedIndexTreeOid: "def",
      confirmPartial: true,
      amend: false,
    });
    expect(send.mock.calls[0][0].command).toEqual({
      type: "commit",
      message: "feat: x",
      expectedHeadOid: "abc",
      expectedIndexTreeOid: "def",
      confirmPartial: true,
      amend: false,
    });
  });
  it("resolves HEAD text, rejects errors, and times out", async () => {
    const send = vi.fn();
    const client = new GitClient({ send, timeoutMs: 20 });
    const pending = client.fileAtHeadText("YS50eHQ=");
    const requestId = send.mock.calls[0][0].requestId;
    expect(
      client.resolveResponse({
        requestId,
        type: "git_file_at_head",
        content: "one\n",
        exists: true,
        binary: false,
      }),
    ).toBe(true);
    await expect(pending).resolves.toEqual({ content: "one\n", exists: true, binary: false });

    const failed = client.fileAtHeadText("YS50eHQ=");
    const failId = send.mock.calls[1][0].requestId;
    client.resolveResponse({ requestId: failId, type: "error", error: { message: "nope" } });
    await expect(failed).rejects.toThrow("nope");

    const stringError = client.fileAtHeadText("YS50eHQ=");
    const stringId = send.mock.calls[2][0].requestId;
    client.resolveResponse({
      requestId: stringId,
      type: "git_command_failed",
      error: "stale path",
    });
    await expect(stringError).rejects.toThrow("stale path");

    const slow = new GitClient({ send: vi.fn(), timeoutMs: 5 });
    await expect(slow.fileAtHeadText("YS50eHQ=")).rejects.toThrow("git_timeout");
  });
});
