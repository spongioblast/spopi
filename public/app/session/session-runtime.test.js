// ABOUTME: Tests createSessionRuntime background events.
// ABOUTME: Blocking extension prompts are queued; fire-and-forget methods are not.

import { describe, expect, it, vi } from "vitest";
import {
  rememberDraftComposer,
  resetOpenDrafts,
  restoreOpenDraft,
  saveOpenDraft,
} from "../composer/session-drafts.js";
import { createSessionRuntime } from "./session-runtime.js";

const background = { workspaceId: "w", sessionId: "back", instanceId: "ib" };

function runtime() {
  const handle = vi.fn(async () => {});
  const setNeedsInput = vi.fn();
  const session = createSessionRuntime(
    /** @type {import("./session-runtime.js").SessionRuntimeDeps} */ (
      /** @type {unknown} */ ({
        target: { workspaceId: "w", sessionId: "front", instanceId: "if" },
        extensionUi: {
          handle,
          hasPending: () => true,
        },
        sidebar: { setNeedsInput },
      })
    ),
  );
  return { session, handle, setNeedsInput };
}

describe("background extension prompts", () => {
  it("queues a blocking extension_ui_request and ignores setStatus", async () => {
    const { session, handle, setNeedsInput } = runtime();
    const request = {
      type: "extension_ui_request",
      id: "perm-1",
      method: "confirm",
      title: "Allow?",
      message: "Run it",
    };
    await session.handleBackgroundRuntimeEvent({ target: background, event: request });
    expect(handle).toHaveBeenCalledWith(background, request);
    expect(setNeedsInput).toHaveBeenCalledWith("back", true);

    handle.mockClear();
    await session.handleBackgroundRuntimeEvent({
      target: background,
      event: {
        type: "extension_ui_request",
        id: "status-1",
        method: "setStatus",
        statusKey: "build",
        statusText: "running",
      },
    });
    expect(handle).not.toHaveBeenCalled();
  });

  it("moves a background chat's draft when its temporary id is promoted", async () => {
    resetOpenDrafts({
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    });
    const box = { value: "alpha" };
    rememberDraftComposer({
      input: box,
      images: { getImages: () => [], setImages: () => {} },
      resize: { sync: () => {} },
    });
    saveOpenDraft("temporary-a");
    const rekeySession = vi.fn();
    const rekeyStatus = vi.fn();
    const withRekey = createSessionRuntime(
      /** @type {import("./session-runtime.js").SessionRuntimeDeps} */ (
        /** @type {unknown} */ ({
          target: { workspaceId: "w", sessionId: "front", instanceId: "if" },
          extensionUi: { handle: vi.fn(), hasPending: () => false, rekeySession },
          sidebar: { setNeedsInput: vi.fn(), rekeyStatus },
        })
      ),
    );
    await withRekey.handleBackgroundRuntimeEvent({
      target: { workspaceId: "w", sessionId: "temporary-a", instanceId: "ia" },
      event: { type: "session_bound", sessionId: "formal-a" },
    });
    box.value = "";
    restoreOpenDraft("formal-a");
    expect(box.value).toBe("alpha");
    expect(rekeySession).toHaveBeenCalledWith("temporary-a", "formal-a");
    expect(rekeyStatus).toHaveBeenCalledWith("temporary-a", "formal-a");
  });
});
