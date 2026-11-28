// ABOUTME: Moves or closes preview tabs when the file tree renames or deletes a path.
// ABOUTME: Listens for spopi-file-renamed and spopi-file-deleted; it does not render the tree.

/**
 * @typedef {{
 *   id: string,
 *   filePath: string,
 *   dirty?: boolean,
 * }} PathTab
 * @typedef {{
 *   state: {
 *     getTabs: () => PathTab[],
 *     updateTab: (id: string, patch: { filePath?: string, fileName?: string, conflict?: boolean }) => unknown,
 *     closeTab: (id: string) => unknown,
 *     persist: () => void,
 *   },
 *   _closeTab?: (id: string) => unknown,
 * }} PathPreviewPanel
 */

/**
 * A preview panel, or a test double with the same tab state methods.
 * @param {PathPreviewPanel} panel
 * @param {EventTarget} [target]
 * @returns {() => void}
 */
export function watchFilePreviewPaths(panel, target = document) {
  /** @param {Event} event */
  const onRename = (event) => {
    const detail = detailRecord(event);
    const from = slash(detail?.from);
    const to = slash(detail?.to);
    if (!from || !to || from === to) return;
    let changed = false;
    for (const tab of panel.state.getTabs()) {
      const next = renamedPath(slash(tab.filePath), from, to);
      if (!next) continue;
      const fileName = next.split("/").filter(Boolean).pop() || next;
      panel.state.updateTab(tab.id, { filePath: next, fileName });
      changed = true;
    }
    if (changed) panel.state.persist();
  };

  /** @param {Event} event */
  const onDelete = async (event) => {
    const path = slash(detailRecord(event)?.path);
    if (!path) return;
    const tabs = panel.state.getTabs().filter((tab) => covers(slash(tab.filePath), path));
    for (const tab of tabs) {
      if (tab.dirty) {
        panel.state.updateTab(tab.id, { conflict: true });
        continue;
      }
      if (typeof panel._closeTab === "function") await panel._closeTab(tab.id);
      else panel.state.closeTab(tab.id);
    }
  };

  target.addEventListener("spopi-file-renamed", onRename);
  target.addEventListener("spopi-file-deleted", onDelete);
  return () => {
    target.removeEventListener("spopi-file-renamed", onRename);
    target.removeEventListener("spopi-file-deleted", onDelete);
  };
}

/** @param {Event} event */
function detailRecord(event) {
  if (!(event instanceof CustomEvent) || !event.detail || typeof event.detail !== "object") {
    return null;
  }
  return /** @type {{ from?: unknown, to?: unknown, path?: unknown }} */ (event.detail);
}

/** @param {unknown} value */
function slash(value) {
  return String(value ?? "")
    .replaceAll("\\", "/")
    .replace(/^\/+/, "");
}

/**
 * @param {string} path
 * @param {string} from
 * @param {string} to
 * @returns {string}
 */
function renamedPath(path, from, to) {
  if (path === from) return to;
  const prefix = `${from}/`;
  if (path.startsWith(prefix)) return `${to}/${path.slice(prefix.length)}`;
  return "";
}

/**
 * @param {string} path
 * @param {string} root
 */
function covers(path, root) {
  return path === root || path.startsWith(`${root}/`);
}
