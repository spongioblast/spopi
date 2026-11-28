// ABOUTME: Holds the session tree panel and the tree built from the latest get_entries snapshot.
// ABOUTME: One model feeds the Info sidebar, the tree tab, and session switch.

/** @type {{ paint: (tree: unknown, options?: { open?: boolean }) => void, show: () => void } | null} */
let host = null;
/** @type {string} */
let leafId = "";
let summarizeNext = false;
/** @type {((entryId: string, text: string) => void) | null} */
let editHandler = null;
/** @type {object | null} */
let lastCtx = null;
/** @type {ReturnType<typeof createSessionTreeModel> | null} */
let model = null;

/**
 * @typedef {{ id?: string, parentId?: string | null, type?: string, message?: Record<string, unknown> }} TreeEntry
 * @typedef {{ tree: unknown[], entries: TreeEntry[], leafId: string | null, lastEntryId: string, gap?: boolean }} TreeSnapshot
 * @typedef {{
 *   request: (cmd: { type: string, since?: string }, target?: unknown) => Promise<unknown>,
 *   getTarget: () => unknown,
 * }} TreeModelDeps
 */

/**
 * @param {{ paint: (tree: unknown, options?: { open?: boolean }) => void, show: () => void }} next
 */
export function registerSessionTree(next) {
  host = next;
}

/** @param {(entryId: string, text: string) => void} handler */
export function registerTreeEdit(handler) {
  editHandler = handler;
}

export function markSummarizeNavigate() {
  summarizeNext = true;
}

export function consumeSummarizeNavigate() {
  const value = summarizeNext;
  summarizeNext = false;
  return value;
}

export function currentTreeLeaf() {
  return model?.snapshot().leafId || leafId;
}

/**
 * @param {string} entryId
 * @param {string} text
 */
export function editFromTree(entryId, text) {
  editHandler?.(entryId, text);
}

/**
 * @param {TreeModelDeps} deps
 */
export function startSessionTreeModel(deps) {
  model = createSessionTreeModel(deps);
  return model;
}

export function sessionTreeModel() {
  return model;
}

export function resyncSessionTree() {
  return model?.resync() ?? Promise.resolve(null);
}

/**
 * @param {unknown} entry
 */
export function applyTreeAppend(entry) {
  const next = model?.applyAppended(entry);
  if (next?.gap) return model?.resync();
  if (next) paintSnapshot(next, { open: false });
  return next;
}

/**
 * @param {object} ctx
 * @param {{ open?: boolean }} [options]
 */
export async function refreshSessionTree(ctx, { open = false } = {}) {
  lastCtx = ctx;
  const bag =
    /** @type {{ runtime?: { request?: TreeModelDeps["request"] }, getTarget?: () => unknown, sessionRuntime?: { dispatch?: (action: { type: string, tree?: unknown }) => void } }} */ (
      ctx
    );
  if (!model && bag.runtime?.request && bag.getTarget) {
    startSessionTreeModel({
      request: (cmd, target) => bag.runtime?.request?.(cmd, target) ?? Promise.resolve(null),
      getTarget: () => bag.getTarget?.(),
    });
  }
  try {
    const snapshot = await model?.load();
    if (!snapshot) return;
    leafId = snapshot.leafId || "";
    bag.sessionRuntime?.dispatch?.({ type: "tree", tree: snapshot });
    paintSnapshot(snapshot, { open });
  } catch {
    // Keep the last tree when the session has no snapshot yet.
  }
}

export function openRegisteredTree() {
  if (lastCtx) return refreshSessionTree(lastCtx, { open: true });
  host?.show();
}

/**
 * @param {TreeModelDeps} deps
 */
export function createSessionTreeModel({ request, getTarget }) {
  /** @type {unknown[]} */
  let tree = [];
  /** @type {TreeEntry[]} */
  let entries = [];
  /** @type {string | null} */
  let activeLeaf = null;
  /** @type {string} */
  let lastEntryId = "";
  /** @type {Set<(snapshot: TreeSnapshot) => void>} */
  const listeners = new Set();

  function snapshot() {
    return { tree, entries, leafId: activeLeaf, lastEntryId, gap: false };
  }

  function emit() {
    const next = snapshot();
    for (const listener of listeners) listener(next);
  }

  /**
   * @param {unknown} result
   */
  function dataOf(result) {
    if (!result || typeof result !== "object" || !("response" in result)) return null;
    const data = /** @type {{ response?: { success?: boolean, data?: unknown } }} */ (result)
      .response;
    if (data?.success === false || !data?.data || typeof data.data !== "object") return null;
    return /** @type {{ tree?: unknown[], entries?: TreeEntry[], leafId?: string | null }} */ (
      data.data
    );
  }

  /**
   * @param {{ entries: TreeEntry[], leafId?: string | null }} data
   */
  function store(data) {
    entries = data.entries;
    tree = treeFromEntries(entries);
    activeLeaf =
      typeof data.leafId === "string" ? data.leafId : data.leafId === null ? null : activeLeaf;
    const last = entries.at(-1);
    lastEntryId = typeof last?.id === "string" ? last.id : lastEntryId;
    leafId = activeLeaf || "";
    emit();
    return snapshot();
  }

  async function load() {
    const data = dataOf(await request({ type: "get_entries" }, getTarget()));
    if (!data || !Array.isArray(data.entries)) throw new Error("get_entries failed");
    return store({ entries: data.entries, leafId: data.leafId ?? null });
  }

  /**
   * @param {unknown} entry
   * @param {{ silent?: boolean }} [options]
   */
  function applyAppended(entry, { silent = false } = {}) {
    if (!entry || typeof entry !== "object") return snapshot();
    const next = /** @type {TreeEntry} */ (entry);
    if (typeof next.id !== "string") return snapshot();
    if (entries.some((item) => item.id === next.id)) return snapshot();
    const parentId = typeof next.parentId === "string" ? next.parentId : "";
    if (parentId && entries.length && !entries.some((item) => item.id === parentId)) {
      return { ...snapshot(), gap: true };
    }
    entries = [...entries, next];
    lastEntryId = next.id;
    tree = treeFromEntries(entries);
    if (!silent) emit();
    return snapshot();
  }

  async function resync() {
    if (!lastEntryId) return load();
    try {
      const data = dataOf(await request({ type: "get_entries", since: lastEntryId }, getTarget()));
      if (!data || !Array.isArray(data.entries)) throw new Error("gap");
      for (const entry of data.entries) {
        const applied = applyAppended(entry, { silent: true });
        if (applied.gap) throw new Error("unknown parent");
      }
      activeLeaf = typeof data.leafId === "string" ? data.leafId : activeLeaf;
      leafId = activeLeaf || "";
      emit();
      return snapshot();
    } catch {
      return load();
    }
  }

  /**
   * @param {string} [id]
   * @returns {TreeEntry[]}
   */
  function getBranch(id) {
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    /** @type {TreeEntry[]} */
    const chain = [];
    const seen = new Set();
    let current = id || activeLeaf || "";
    while (current && !seen.has(current)) {
      seen.add(current);
      const entry = byId.get(current);
      if (!entry) break;
      chain.push(entry);
      current = typeof entry.parentId === "string" ? entry.parentId : "";
    }
    chain.reverse();
    return chain;
  }

  /**
   * @param {(snapshot: TreeSnapshot) => void} listener
   */
  function subscribe(listener) {
    listeners.add(listener);
    listener(snapshot());
    return () => listeners.delete(listener);
  }

  function dispose() {
    listeners.clear();
    tree = [];
    entries = [];
    activeLeaf = null;
    lastEntryId = "";
  }

  return { load, applyAppended, resync, getBranch, subscribe, dispose, snapshot };
}

/**
 * @param {TreeSnapshot} snapshot
 * @param {{ open?: boolean }} options
 */
function paintSnapshot(snapshot, options) {
  host?.paint({ tree: snapshot.tree, leafId: snapshot.leafId }, options);
}

/**
 * Messages on the active branch. Session entries carry the message body.
 *
 * @param {string} [id]
 */
export function branchMessages(id) {
  const current = model;
  if (!current) return [];
  return current.getBranch(id).flatMap((entry) => {
    if (entry.type !== "message" || !entry.message) return [];
    return [{ ...entry.message, entryId: entry.id }];
  });
}

/**
 * @typedef {{ entry: TreeEntry, children: TreeNode[], label?: string, labelTimestamp?: string }} TreeNode
 */

/**
 * Pi's `get_tree` shape, built from the flat `get_entries` list. A long chat nests one level per
 * entry, deeper than the host's JSON reader accepts, so the tree is assembled here without
 * recursion. As in Pi, a label entry names its target and an entry whose parent is missing
 * becomes a root.
 *
 * @param {TreeEntry[]} entries
 * @returns {TreeNode[]}
 */
export function treeFromEntries(entries) {
  /** @type {Map<string, { label: string, labelTimestamp?: string }>} */
  const labels = new Map();
  for (const entry of entries) {
    const record = /** @type {{ targetId?: unknown, label?: unknown, timestamp?: unknown }} */ (
      entry
    );
    if (entry?.type !== "label" || typeof record.targetId !== "string") continue;
    if (typeof record.label === "string" && record.label) {
      const labelTimestamp = typeof record.timestamp === "string" ? record.timestamp : undefined;
      labels.set(record.targetId, { label: record.label, labelTimestamp });
    } else {
      labels.delete(record.targetId);
    }
  }
  /** @type {Map<string, TreeNode>} */
  const nodes = new Map();
  for (const entry of entries) {
    if (typeof entry?.id !== "string") continue;
    nodes.set(entry.id, { entry, children: [], ...labels.get(entry.id) });
  }
  /** @type {TreeNode[]} */
  const roots = [];
  for (const node of nodes.values()) {
    const parentId = node.entry.parentId;
    const parent = typeof parentId === "string" ? nodes.get(parentId) : undefined;
    (parent && parent !== node ? parent.children : roots).push(node);
  }
  return roots;
}
