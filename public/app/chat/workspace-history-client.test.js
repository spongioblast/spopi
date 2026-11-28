// ABOUTME: Tests workspaceHistoryCommands.
// ABOUTME: Covers public/app/chat/workspace-history-client.js.

import { describe, expect, it } from "vitest";
import { workspaceHistoryCommands } from "./workspace-history-client.js";

describe("workspaceHistoryCommands", () => {
  it("keeps commands whose source is pi-workspace-history", () => {
    expect(
      workspaceHistoryCommands([
        { name: "undo", sourceInfo: { source: "npm:pi-workspace-history" } },
        { name: "compact", sourceInfo: { source: "npm:other" } },
        { name: "status", sourceInfo: { path: "C:/ext/pi-workspace-history/index.js" } },
        { name: "extra", sourceInfo: { source: "npm:pi-workspace-history-extra" } },
      ]),
    ).toEqual(["undo", "status"]);
  });
});
