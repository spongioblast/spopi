// ABOUTME: Lazy Files tree: expand one directory per host list_files call.
// ABOUTME: Context menu and keys create, rename, and delete; drag moves onto a folder.

import { createFileTypeIcon } from "../editor/file-type-icons.js";
import { t } from "../i18n/i18n.js";
import { runCommandForFile } from "../terminal/run-file.js";
import { createEntry, deleteEntry, renameEntry } from "../transport/workspace-http.js";
import { copyText } from "../ui/clipboard.js";
import { registerContextMenuHost, showContextMenu } from "../ui/context-menu.js";
import { confirmDialog } from "../ui/dialog.js";
import {
  ancestorPaths,
  applyDir,
  applyGitOverlay,
  collapseAll,
  createFileTreeState,
  nextGeneration,
  pathsToReload,
  persistExpandedPaths,
  restoreExpanded,
  toggleExpanded,
  visibleRows,
} from "./file-tree-model.js";
import { parentPath } from "./path-utils.js";

/**
 * @typedef {import("./file-tree-model.js").FileTreeEntry} FileEntry
 * @typedef {import("./file-tree-model.js").FileTreeRow} FileTreeRow
 * @typedef {import("./file-tree-model.js").GitStatusFile} GitStatusFile
 * @typedef {(key: string, params?: Record<string, unknown>) => string} TranslateFn
 * @typedef {{
 *   listFiles: (
 *     workspaceId: string,
 *     path: string,
 *     showHidden: boolean,
 *   ) => Promise<{ entries?: FileEntry[] } | null | undefined>,
 * }} FileTreeGateway
 * @typedef {{
 *   gateway: FileTreeGateway,
 *   workspaceId?: string,
 *   pathEl?: HTMLElement | null,
 *   onFileSelect?: (entry: FileEntry) => void,
 *   onFileOpen?: (entry: FileEntry) => void,
 *   onMention?: (entry: FileEntry) => void,
 *   onReveal?: (path: string) => unknown,
 *   onRun?: (path: string) => unknown,
 *   onCopy?: (text: string) => unknown,
 *   onShowHiddenChange?: (value: boolean) => void,
 *   persistExpanded?: (paths: string[], workspaceId: string) => unknown,
 *   loadExpanded?: (workspaceId: string) => Promise<unknown>,
 *   workspaceInfo?: () => Promise<{ path?: string, info?: { path?: string } } | null | undefined>,
 *   loadGitStatus?: () => Promise<GitStatusFile[]>,
 *   t?: TranslateFn,
 *   fileOps?: {
 *     createEntry: (
 *       workspaceId: string,
 *       path: string,
 *       kind: "file" | "directory",
 *     ) => Promise<Response>,
 *     renameEntry: (workspaceId: string, from: string, to: string) => Promise<Response>,
 *     deleteEntry: (workspaceId: string, path: string) => Promise<Response>,
 *   },
 *   confirm?: (options: {
 *     title?: string,
 *     message?: string,
 *     confirmLabel?: string,
 *     danger?: boolean,
 *   }) => Promise<boolean>,
 *   onError?: (error: unknown) => void,
 * }} FileTreeOptions
 */

export class FileTree {
  #container;
  /** @type {HTMLElement | null} */
  #pathEl;
  #gateway;
  #onFileSelect;
  #onFileOpen;
  #onMention;
  #onReveal;
  #onRun;
  #onCopy;
  #onShowHiddenChange;
  #persistExpanded;
  #loadExpanded;
  #workspaceInfo;
  #loadGitStatus;
  #translate;
  #fileOps;
  #confirm;
  #onError;
  #state;
  #workspaceRoot = "";
  /** @type {string} */
  #dragPath = "";
  /** @type {{ input: HTMLInputElement } | null} */
  #editor = null;
  #editSettled = false;
  loaded = false;
  showHidden = false;

  /**
   * @param {HTMLElement} container
   * @param {FileTreeOptions} [options]
   */
  constructor(
    container,
    {
      gateway,
      workspaceId,
      pathEl = null,
      onFileSelect,
      onFileOpen,
      onMention,
      onReveal,
      onRun,
      onCopy,
      onShowHiddenChange,
      persistExpanded,
      loadExpanded,
      workspaceInfo,
      loadGitStatus,
      t: translate = t,
      fileOps,
      confirm = confirmDialog,
      onError,
    } = /** @type {FileTreeOptions} */ ({}),
  ) {
    this.#container = container;
    this.#pathEl = pathEl;
    this.#gateway = gateway;
    this.#onFileSelect = onFileSelect;
    this.#onFileOpen = onFileOpen;
    this.#onMention = onMention;
    this.#onReveal = onReveal;
    this.#onRun = onRun;
    this.#onCopy = onCopy || copyText;
    this.#onShowHiddenChange = onShowHiddenChange;
    this.#persistExpanded = persistExpanded;
    this.#loadExpanded = loadExpanded;
    this.#workspaceInfo = workspaceInfo;
    this.#loadGitStatus = loadGitStatus;
    this.#translate = translate;
    this.#fileOps = fileOps || {
      createEntry: (id, path, kind) => createEntry(path, kind, { workspaceId: id }),
      renameEntry: (id, from, to) => renameEntry(from, to, { workspaceId: id }),
      deleteEntry: (id, path) => deleteEntry(path, { workspaceId: id }),
    };
    this.#confirm = confirm;
    this.#onError = onError;
    this.#state = createFileTreeState({ workspaceId: workspaceId || "" });
    this.#container.classList.add("file-tree");
    this.#container.setAttribute("role", "tree");
    this.#container.tabIndex = 0;
    this.#container.addEventListener("click", (event) => this.#onClick(event));
    this.#container.addEventListener("dblclick", (event) => this.#onDblClick(event));
    this.#container.addEventListener("contextmenu", (event) => this.#onContext(event));
    registerContextMenuHost(this.#container);
    this.#container.addEventListener("keydown", (event) => this.#onKey(event));
    this.#container.addEventListener("dragover", (event) => this.#onDragOver(event, ""));
    this.#container.addEventListener("drop", (event) => this.#onDrop(event, ""));
  }

  get workspaceId() {
    return this.#state.workspaceId;
  }

  get selectedPath() {
    return this.#state.selectedPath;
  }

  async load() {
    if (this.#loadExpanded) {
      try {
        restoreExpanded(this.#state, await this.#loadExpanded(this.#state.workspaceId));
      } catch {
        restoreExpanded(this.#state, []);
      }
    }
    return this.#reload({ keepSelected: false });
  }

  refresh() {
    return this.#reload({ keepSelected: true });
  }

  /** @param {string} id */
  async setWorkspaceId(id) {
    if (id === this.#state.workspaceId) return;
    this.#state = createFileTreeState({ workspaceId: id || "", showHidden: this.showHidden });
    this.loaded = false;
    await this.load();
  }

  /** @param {boolean} value */
  setShowHidden(value) {
    const next = Boolean(value);
    if (next === this.showHidden) return undefined;
    this.showHidden = next;
    this.#state.showHidden = next;
    this.#onShowHiddenChange?.(next);
    return this.refresh();
  }

  collapseAll() {
    collapseAll(this.#state);
    void this.#persist();
    this.#render();
  }

  /** @param {string} relativePath */
  async revealAndSelect(relativePath) {
    for (const ancestor of ancestorPaths(relativePath)) {
      this.#state.expanded.add(ancestor);
      if (!this.#state.childrenByPath.has(ancestor)) {
        const gen = this.#state.generation;
        await this.#listInto(ancestor, gen);
      }
    }
    this.#state.selectedPath = relativePath;
    this.#render();
  }

  /** @param {{ keepSelected?: boolean }} options */
  async #reload({ keepSelected }) {
    const scrollTop = this.#container.scrollTop;
    const selected = keepSelected ? this.#state.selectedPath : null;
    const gen = nextGeneration(this.#state);
    try {
      const listed = await this.#listInto("", gen);
      if (!listed) return;
      this.loaded = true;
      await this.#rehydrate(gen);
      await this.#overlayGit();
      await this.#refreshLabel();
      if (keepSelected) this.#state.selectedPath = selected;
      this.#render();
      this.#container.scrollTop = scrollTop;
    } catch (error) {
      if (gen !== this.#state.generation) return;
      this.#renderError(error);
    }
  }

  /**
   * @param {string} path
   * @param {number} generation
   */
  async #listInto(path, generation) {
    const response = await this.#gateway.listFiles(this.#state.workspaceId, path, this.showHidden);
    return applyDir(this.#state, path, response?.entries || [], generation);
  }

  /** @param {number} generation */
  async #rehydrate(generation) {
    for (const path of pathsToReload(this.#state)) {
      if (path === "" || generation !== this.#state.generation) continue;
      try {
        const ok = await this.#listInto(path, generation);
        if (!ok) return;
      } catch {
        this.#state.expanded.delete(path);
      }
    }
  }

  async #overlayGit() {
    try {
      const files = this.#loadGitStatus ? await this.#loadGitStatus() : [];
      applyGitOverlay(this.#state, files);
    } catch {
      applyGitOverlay(this.#state, []);
    }
  }

  async #refreshLabel() {
    if (!this.#pathEl) return;
    try {
      const info = (await this.#workspaceInfo?.()) || {};
      this.#workspaceRoot = info.path || info.info?.path || "";
      const name = this.#workspaceRoot.split(/[\\/]/).filter(Boolean).pop() || "/";
      this.#pathEl.textContent = name;
      this.#pathEl.title = this.#workspaceRoot || name;
      this.#pathEl.classList.add("is-workspace-name");
    } catch {
      this.#pathEl.textContent = "/";
    }
  }

  async #persist() {
    try {
      await this.#persistExpanded?.(persistExpandedPaths(this.#state), this.#state.workspaceId);
    } catch {
      // Persistence is best-effort.
    }
  }

  /** @param {string} path */
  async #expandPath(path) {
    const { expanded, needsLoad } = toggleExpanded(this.#state, path);
    if (expanded && needsLoad) {
      const gen = nextGeneration(this.#state);
      try {
        await this.#listInto(path, gen);
      } catch {
        this.#state.expanded.delete(path);
      }
    }
    await this.#persist();
    this.#render();
  }

  #render() {
    const rows = visibleRows(this.#state);
    this.#container.replaceChildren();
    if (!rows.length) {
      const empty = document.createElement("div");
      empty.className = "file-tree-empty";
      empty.textContent = this.#translate("files.empty") || "Empty folder";
      this.#container.append(empty);
      return;
    }
    for (const row of rows) this.#container.append(this.#rowEl(row));
  }

  /** @param {unknown} error */
  #renderError(error) {
    const wrap = document.createElement("div");
    wrap.className = "file-tree-error";
    const message = document.createElement("span");
    const detail =
      error && typeof error === "object" && "message" in error ? String(error.message) : "";
    message.textContent = detail || this.#translate("files.failedLoad") || "Failed to load";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "ui-button ui-button--sm";
    retry.textContent = this.#translate("files.retry") || "Retry";
    retry.addEventListener("click", () => this.refresh());
    wrap.append(message, retry);
    this.#container.replaceChildren(wrap);
  }

  /** @param {FileTreeRow} row */
  #rowEl(row) {
    const el = document.createElement("div");
    el.className = "file-tree-row";
    el.setAttribute("role", "treeitem");
    el.setAttribute("aria-label", row.name || "");
    el.setAttribute("aria-level", String(row.depth + 1));
    el.setAttribute("aria-selected", String(row.path === this.#state.selectedPath));
    if (row.kind === "directory") el.setAttribute("aria-expanded", String(row.expanded));
    el.dataset.path = row.path;
    el.dataset.kind = row.kind;
    el.dataset.depth = String(row.depth);
    el.style.paddingLeft = `${6 + row.depth * 12}px`;

    const chevron = document.createElement("span");
    chevron.className = "file-tree-chevron";
    chevron.textContent = row.kind === "directory" ? (row.expanded ? "▼" : "▶") : "";
    const icon = document.createElement("span");
    icon.className = "file-tree-icon";
    icon.append(
      createFileTypeIcon(
        { name: row.name, isDirectory: row.kind === "directory", expanded: row.expanded },
        { size: 14 },
      ),
    );
    const name = document.createElement("span");
    name.className = "file-name";
    name.textContent = row.name || "";
    el.append(chevron, icon, name);
    if (row.kind === "directory" && row.gitStatus) {
      el.dataset.git = row.gitStatus;
      const dot = document.createElement("span");
      dot.className = "file-git-dot";
      dot.title = this.#translate("files.git.inside");
      el.append(dot);
    }
    if (row.kind === "file" && row.gitCode) {
      if (row.gitStatus) el.dataset.git = row.gitStatus;
      const badge = document.createElement("span");
      badge.className = "file-git-badge";
      badge.dataset.gitStatus = row.gitCode;
      badge.textContent = row.gitCode;
      const label = row.gitStatus ? this.#translate(`files.git.${row.gitStatus}`) : "";
      if (label) badge.title = label;
      el.append(badge);
    }
    if (this.#onMention) {
      const onMention = this.#onMention;
      const mention = document.createElement("button");
      mention.type = "button";
      mention.className = "file-tree-mention";
      const glyph = document.createElement("span");
      glyph.setAttribute("aria-hidden", "true");
      glyph.textContent = "@";
      mention.append(glyph);
      mention.title = this.#translate("files.mentionInChat") || "Mention in chat";
      mention.setAttribute("aria-label", this.#translate("files.mentionInChat"));
      mention.addEventListener("click", (event) => {
        event.stopPropagation();
        onMention({ name: row.name, relativePath: row.path, kind: row.kind });
      });
      el.append(mention);
    }
    el.draggable = true;
    el.addEventListener("dragstart", (event) => {
      if (event.target instanceof HTMLInputElement) {
        event.preventDefault();
        return;
      }
      this.#dragPath = row.path;
    });
    el.addEventListener("dragend", () => {
      this.#dragPath = "";
      this.#clearDropTarget();
    });
    const dropParent = row.kind === "directory" ? row.path : (parentPath(row.path) ?? "");
    el.addEventListener("dragover", (event) => this.#onDragOver(event, dropParent));
    el.addEventListener("drop", (event) => this.#onDrop(event, dropParent));
    return el;
  }

  /**
   * @param {Event} event
   * @returns {HTMLElement | null}
   */
  #rowFromEvent(event) {
    const target = event.target;
    if (
      !target ||
      typeof target !== "object" ||
      !("closest" in target) ||
      typeof target.closest !== "function"
    ) {
      return null;
    }
    const row = target.closest(".file-tree-row");
    if (!row || !("dataset" in row)) return null;
    return /** @type {HTMLElement} */ (row);
  }

  /** @param {string} path */
  #select(path) {
    this.#state.selectedPath = path;
    this.#render();
  }

  /** @param {string} path */
  #entry(path) {
    const parent = parentPath(path) ?? "";
    return (this.#state.childrenByPath.get(parent) || []).find(
      (item) => item.relativePath === path,
    );
  }

  /** @param {MouseEvent} event */
  #onClick(event) {
    const target = event.target;
    if (target instanceof HTMLInputElement) return;
    const row = this.#rowFromEvent(event);
    if (!row || row.dataset.editing === "true") return;
    const path = row.dataset.path;
    if (!path) return;
    const kind = row.dataset.kind;
    this.#select(path);
    if (kind === "directory") {
      event.stopPropagation();
      void this.#expandPath(path);
      return;
    }
    const entry = this.#entry(path);
    if (entry) this.#onFileSelect?.(entry);
  }

  /** @param {MouseEvent} event */
  #onDblClick(event) {
    const row = this.#rowFromEvent(event);
    if (row?.dataset.kind !== "file") return;
    const path = row.dataset.path;
    if (!path) return;
    const entry = this.#entry(path);
    if (entry) this.#onFileOpen?.(entry);
  }

  /** @param {MouseEvent} event */
  #onContext(event) {
    event.preventDefault();
    const row = this.#rowFromEvent(event);
    if (!row) {
      showContextMenu({ event, items: this.#blankItems() });
      return;
    }
    const path = row.dataset.path;
    if (!path) return;
    this.#select(path);
    showContextMenu({ event, items: this.#rowItems(path, row.dataset.kind) });
  }

  #utilityItems() {
    return [
      { label: this.#translate("files.refresh") || "Refresh", action: () => void this.refresh() },
      {
        label: this.#translate("files.collapseAll") || "Collapse all",
        action: () => this.collapseAll(),
      },
    ];
  }

  /**
   * @param {string} parent
   */
  #createItems(parent) {
    return [
      {
        label: this.#translate("files.newFile"),
        action: () => void this.#beginCreate(parent, "file"),
      },
      {
        label: this.#translate("files.newFolder"),
        action: () => void this.#beginCreate(parent, "directory"),
      },
    ];
  }

  #blankItems() {
    return [...this.#createItems(""), { separator: true }, ...this.#utilityItems()];
  }

  /**
   * @param {string} path
   * @param {string | undefined} kind
   */
  #rowItems(path, kind) {
    const entry = this.#entry(path) || { name: path.split("/").pop(), relativePath: path, kind };
    const absolute = [this.#workspaceRoot.replace(/[\\/]+$/, ""), path].filter(Boolean).join("/");
    return [
      {
        label: this.#translate("files.open") || "Open",
        action: () => {
          if (kind === "directory") void this.#expandPath(path);
          else this.#onFileOpen?.(entry);
        },
      },
      {
        label: this.#translate("files.revealInExplorer") || "Reveal in Explorer",
        action: () => this.#onReveal?.(path),
      },
      ...(kind === "file" && this.#onRun && runCommandForFile(path)
        ? [
            {
              label: this.#translate("files.runInTerminal") || "Run in terminal",
              action: () => {
                const onRun = this.#onRun;
                if (onRun) onRun(path);
              },
            },
          ]
        : []),
      { separator: true },
      {
        label: this.#translate("files.copyPath") || "Copy path",
        action: () => this.#onCopy?.(absolute),
      },
      {
        label: this.#translate("files.copyRelativePath") || "Copy relative path",
        action: () => this.#onCopy?.(path),
      },
      {
        label: this.#translate("files.mentionInChat") || "Mention in chat",
        action: () => this.#onMention?.(entry),
      },
      { separator: true },
      ...this.#createItems(kind === "directory" ? path : (parentPath(path) ?? "")),
      {
        label: this.#translate("files.rename"),
        action: () => this.#beginRename(path),
      },
      {
        label: this.#translate("files.delete"),
        action: () => void this.#confirmDelete(path),
      },
      { separator: true },
      ...this.#utilityItems(),
    ];
  }

  /** @param {KeyboardEvent} event */
  #onKey(event) {
    if (event.target instanceof HTMLInputElement) return;
    if (event.key === "F2" || event.key === "Delete") {
      const path = this.#state.selectedPath;
      if (!path) return;
      event.preventDefault();
      if (event.key === "F2") this.#beginRename(path);
      else void this.#confirmDelete(path);
      return;
    }
    const rows = visibleRows(this.#state);
    if (!rows.length) return;
    const index = Math.max(
      0,
      rows.findIndex((row) => row.path === this.#state.selectedPath),
    );
    const current = rows[index];
    const keys = new Set([
      "ArrowDown",
      "ArrowUp",
      "Home",
      "End",
      "ArrowRight",
      "ArrowLeft",
      "Enter",
    ]);
    if (!keys.has(event.key)) return;
    event.preventDefault();
    if (event.key === "ArrowDown") this.#select(rows[Math.min(rows.length - 1, index + 1)].path);
    if (event.key === "ArrowUp") this.#select(rows[Math.max(0, index - 1)].path);
    if (event.key === "Home") this.#select(rows[0].path);
    if (event.key === "End") this.#select(rows[rows.length - 1].path);
    if (event.key === "Enter") {
      if (current.kind === "directory") void this.#expandPath(current.path);
      else {
        const opened = this.#entry(current.path);
        if (opened) this.#onFileOpen?.(opened);
      }
    }
    if (event.key === "ArrowRight" && current.kind === "directory") {
      if (!current.expanded) void this.#expandPath(current.path);
      else {
        const child = rows[index + 1];
        if (child && child.depth > current.depth) this.#select(child.path);
      }
    }
    if (event.key === "ArrowLeft") {
      if (current.kind === "directory" && current.expanded) void this.#expandPath(current.path);
      else {
        const parent = parentPath(current.path);
        if (parent != null) this.#select(parent || rows[0].path);
      }
    }
  }

  /**
   * @param {DragEvent} event
   * @param {string} parent
   */
  #onDragOver(event, parent) {
    if (!this.#dragPath) return;
    const row = this.#rowFromEvent(event);
    if (parent === "" && row) return;
    if (!canMove(this.#dragPath, parent)) return;
    event.preventDefault();
    event.stopPropagation();
    this.#clearDropTarget();
    row?.classList.add("is-drop-target");
  }

  /**
   * @param {DragEvent} event
   * @param {string} parent
   */
  #onDrop(event, parent) {
    if (!this.#dragPath) return;
    const row = this.#rowFromEvent(event);
    if (parent === "" && row) return;
    event.preventDefault();
    event.stopPropagation();
    this.#clearDropTarget();
    const from = this.#dragPath;
    this.#dragPath = "";
    if (!canMove(from, parent)) return;
    const name = from.split("/").filter(Boolean).pop();
    if (!name) return;
    void this.#runOp(() => this.#commitRename(from, parent ? `${parent}/${name}` : name));
  }

  #clearDropTarget() {
    for (const node of this.#container.querySelectorAll(".is-drop-target")) {
      node.classList.remove("is-drop-target");
    }
  }

  /**
   * @param {string} parent
   * @param {"file" | "directory"} kind
   */
  async #beginCreate(parent, kind) {
    this.#cancelEdit();
    if (parent && !this.#state.expanded.has(parent)) {
      this.#state.expanded.add(parent);
      if (!this.#state.childrenByPath.has(parent)) {
        try {
          await this.#listInto(parent, this.#state.generation);
        } catch {
          this.#state.expanded.delete(parent);
        }
      }
      await this.#persist();
      this.#render();
    }
    const parentRow = parent ? this.#rowByPath(parent) : null;
    const depth = parentRow ? Number(parentRow.dataset.depth || 0) + 1 : 0;
    this.#container.querySelector(".file-tree-empty")?.remove();
    const row = this.#editorRow(depth);
    const input = this.#nameInput("");
    row.append(input);
    if (parentRow) parentRow.after(row);
    else this.#container.prepend(row);
    this.#editor = { input };
    this.#editSettled = false;
    this.#bindEditor(input, () => this.#finishCreate(parent, kind, input));
  }

  /** @param {string} path */
  #beginRename(path) {
    this.#cancelEdit();
    const row = this.#rowByPath(path);
    const nameEl = row?.querySelector(".file-name");
    if (!row || !(nameEl instanceof HTMLElement)) return;
    row.dataset.editing = "true";
    const name = path.split("/").filter(Boolean).pop() || path;
    const input = this.#nameInput(name);
    nameEl.replaceWith(input);
    this.#editor = { input };
    this.#editSettled = false;
    this.#bindEditor(input, () => this.#finishRename(path, input));
  }

  /**
   * @param {HTMLInputElement} input
   * @param {() => void} commit
   */
  #bindEditor(input, commit) {
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (this.#editSettled) return;
      this.#editSettled = true;
      if (event.key === "Enter") commit();
      else this.#cancelEdit();
    });
    input.addEventListener("blur", () => {
      if (this.#editSettled) return;
      this.#editSettled = true;
      this.#cancelEdit();
    });
    input.addEventListener("click", (event) => event.stopPropagation());
    input.focus();
    input.select();
  }

  /**
   * @param {string} parent
   * @param {"file" | "directory"} kind
   * @param {HTMLInputElement} input
   */
  #finishCreate(parent, kind, input) {
    const name = input.value.trim();
    if (!plainName(name)) {
      this.#cancelEdit();
      if (name) this.#showOpError(new Error("invalid_name"));
      return;
    }
    void this.#runOp(async () => {
      const path = parent ? `${parent}/${name}` : name;
      await assertOk(await this.#fileOps.createEntry(this.#state.workspaceId, path, kind));
      if (parent) this.#state.expanded.add(parent);
      this.#state.selectedPath = path;
      await this.#persist();
      await this.refresh();
    });
  }

  /**
   * @param {string} path
   * @param {HTMLInputElement} input
   */
  #finishRename(path, input) {
    const name = input.value.trim();
    if (!plainName(name)) {
      this.#cancelEdit();
      if (name) this.#showOpError(new Error("invalid_name"));
      return;
    }
    const parent = parentPath(path) ?? "";
    const to = parent ? `${parent}/${name}` : name;
    if (to === path) {
      this.#cancelEdit();
      return;
    }
    void this.#runOp(() => this.#commitRename(path, to));
  }

  /**
   * @param {string} from
   * @param {string} to
   */
  async #commitRename(from, to) {
    await assertOk(await this.#fileOps.renameEntry(this.#state.workspaceId, from, to));
    remapExpanded(this.#state, from, to);
    this.#state.selectedPath = to;
    this.#dispatchPaths("spopi-file-renamed", { from, to });
    await this.#persist();
    await this.refresh();
  }

  /** @param {string} path */
  async #confirmDelete(path) {
    const name = path.split("/").filter(Boolean).pop() || path;
    const ok = await this.#confirm({
      title: this.#translate("files.deleteTitle"),
      message: this.#translate("files.deleteConfirm", { name }),
      confirmLabel: this.#translate("files.delete"),
      danger: true,
    });
    if (!ok) return;
    await this.#runOp(async () => {
      await assertOk(await this.#fileOps.deleteEntry(this.#state.workspaceId, path));
      forgetExpanded(this.#state, path);
      this.#dispatchPaths("spopi-file-deleted", { path });
      await this.#persist();
      await this.refresh();
    });
  }

  /** @param {() => Promise<void>} op */
  async #runOp(op) {
    try {
      await op();
    } catch (error) {
      this.#render();
      this.#showOpError(error);
      this.#onError?.(error);
    }
  }

  #cancelEdit() {
    if (!this.#editor) return;
    this.#editor = null;
    this.#editSettled = true;
    this.#render();
  }

  /**
   * @param {string} type
   * @param {Record<string, string>} detail
   */
  #dispatchPaths(type, detail) {
    this.#container.dispatchEvent(new CustomEvent(type, { bubbles: true, detail }));
  }

  /** @param {unknown} error */
  #showOpError(error) {
    const code = error instanceof Error ? error.message : "";
    const key = OP_ERROR_KEYS[code] || "files.opFailed";
    const note = document.createElement("div");
    note.className = "file-tree-op-error";
    note.textContent = this.#translate(key);
    this.#container.prepend(note);
  }

  /** @param {string} path @returns {HTMLElement | null} */
  #rowByPath(path) {
    const row = this.#container.querySelector(`[data-path="${cssEscape(path)}"]`);
    return row instanceof HTMLElement ? row : null;
  }

  /** @param {number} depth */
  #editorRow(depth) {
    const row = document.createElement("div");
    row.className = "file-tree-row";
    row.dataset.editing = "true";
    row.style.paddingLeft = `${6 + depth * 12}px`;
    return row;
  }

  /** @param {string} value */
  #nameInput(value) {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "file-tree-name-input";
    input.placeholder = this.#translate("files.namePlaceholder");
    input.setAttribute("aria-label", this.#translate("files.namePlaceholder"));
    input.value = value;
    input.spellcheck = false;
    return input;
  }
}

/** @type {Record<string, string>} */
const OP_ERROR_KEYS = {
  already_exists: "files.alreadyExists",
  protected_path: "files.protectedPath",
  invalid_name: "files.invalidName",
  workspace_root: "files.workspaceRoot",
  path_outside_workspace: "files.outsideWorkspace",
};

/** @param {string} name */
function plainName(name) {
  return (
    Boolean(name) &&
    name !== "." &&
    name !== ".." &&
    !name.includes("/") &&
    !name.includes("\\") &&
    !name.includes("\0")
  );
}

/**
 * @param {string} from
 * @param {string} parent
 */
function canMove(from, parent) {
  if (!from || parent === from || parent.startsWith(`${from}/`)) return false;
  const name = from.split("/").filter(Boolean).pop();
  if (!name) return false;
  const next = parent ? `${parent}/${name}` : name;
  return next !== from;
}

/**
 * @param {string} path
 * @param {string} from
 * @param {string} to
 */
function remapPath(path, from, to) {
  if (path === from) return to;
  const prefix = `${from}/`;
  if (path.startsWith(prefix)) return `${to}/${path.slice(prefix.length)}`;
  return path;
}

/**
 * @param {import("./file-tree-model.js").FileTreeState} state
 * @param {string} from
 * @param {string} to
 */
function remapExpanded(state, from, to) {
  /** @type {Set<string>} */
  const next = new Set();
  for (const path of state.expanded) next.add(remapPath(path, from, to));
  state.expanded = next;
  if (state.selectedPath) state.selectedPath = remapPath(state.selectedPath, from, to);
}

/**
 * @param {import("./file-tree-model.js").FileTreeState} state
 * @param {string} path
 */
function forgetExpanded(state, path) {
  const prefix = `${path}/`;
  for (const item of [...state.expanded]) {
    if (item === path || item.startsWith(prefix)) state.expanded.delete(item);
  }
  const selected = state.selectedPath;
  if (selected && (selected === path || selected.startsWith(prefix))) {
    state.selectedPath = parentPath(path) || null;
  }
}

/** @param {Response} response */
async function assertOk(response) {
  if (response.ok) return;
  let code = `HTTP ${response.status}`;
  try {
    const body = await response.json();
    if (
      body &&
      typeof body === "object" &&
      "error" in body &&
      body.error &&
      typeof body.error === "object" &&
      "code" in body.error &&
      typeof body.error.code === "string"
    ) {
      code = body.error.code;
    }
  } catch {
    // The status is enough when the host sent no JSON.
  }
  throw new Error(code);
}

/** @param {string} value */
function cssEscape(value) {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
  return value.replace(/["\\]/g, "\\$&");
}
