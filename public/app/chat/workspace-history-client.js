// ABOUTME: Lists slash commands that belong to pi-workspace-history.
// ABOUTME: Restore and checkpoint text live with the commands themselves.

/**
 * Commands whose sourceInfo belongs to pi-workspace-history.
 * A longer name such as pi-workspace-history-extra does not match.
 * @param {Array<{ name?: string, sourceInfo?: { source?: string, path?: string } }>} [commands]
 */
export function workspaceHistoryCommands(commands = []) {
  return commands
    .filter((command) => sourceIsWorkspaceHistory(command.sourceInfo))
    .map((command) => command.name)
    .filter((name) => typeof name === "string");
}

/**
 * @param {{ source?: string, path?: string } | null | undefined} sourceInfo
 */
function sourceIsWorkspaceHistory(sourceInfo) {
  const source = String(sourceInfo?.source || "").replace(/^npm:/, "");
  if (source === "pi-workspace-history" || source.startsWith("pi-workspace-history@")) return true;
  const parts = String(sourceInfo?.path || "")
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean);
  return parts.includes("pi-workspace-history");
}
