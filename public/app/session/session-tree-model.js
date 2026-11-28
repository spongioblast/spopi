// ABOUTME: Flatten Pi get_tree / branch_summary payloads for the session tree center tab.
// ABOUTME: The host sends those payloads; this module does not call the network.

/**
 * @typedef {{
 *   id: string,
 *   parentId: string | null,
 *   depth: number,
 *   label: string,
 *   branch: string | null,
 *   type: string,
 *   children: number,
 *   role?: string,
 *   text?: string,
 *   leaf?: boolean,
 * }} FlatTreeNode
 */

/**
 * @param {unknown} value
 * @returns {string}
 */
function textOf(value) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map((part) =>
      part && typeof part === "object" && "text" in part ? String(part.text ?? "") : "",
    )
    .join("");
}

/**
 * @typedef {{
 *   id?: string,
 *   entryId?: string,
 *   hash?: string,
 *   summary?: string,
 *   label?: string,
 *   branch?: string,
 *   branchId?: string,
 *   type?: string,
 *   role?: string,
 *   children?: Array<unknown>,
 *   tree?: Array<unknown>,
 *   leafId?: string | null,
 *   entry?: { id?: string, type?: string, role?: string, summary?: string, message?: { role?: string, content?: unknown } },
 * }} TreeInput
 */

/**
 * Depth-first, parents before children. Depth grows only where a node forks, so a linear chat stays
 * flat. A loop rather than recursion: a long chat nests one level per entry, deeper than the
 * WebView call stack.
 *
 * @param {unknown} node
 * @param {string | null} [parentId]
 * @param {number} [depth]
 * @param {Array<FlatTreeNode>} [acc]
 * @param {string | null} [leafId]
 * @returns {Array<FlatTreeNode>}
 */
export function flattenTree(node, parentId = null, depth = 0, acc = [], leafId = null) {
  if (!node || typeof node !== "object") return acc;
  const root = /** @type {TreeInput} */ (node);
  if (Array.isArray(root.tree)) {
    const current = typeof root.leafId === "string" ? root.leafId : leafId;
    for (const child of root.tree) flattenTree(child, null, 0, acc, current);
    return acc;
  }
  /** @type {Array<{ node: unknown, parentId: string | null, depth: number }>} */
  const stack = [{ node, parentId, depth }];
  while (stack.length) {
    const next = /** @type {{ node: unknown, parentId: string | null, depth: number }} */ (
      stack.pop()
    );
    if (!next.node || typeof next.node !== "object") continue;
    const record = /** @type {TreeInput} */ (next.node);
    const entry =
      record.entry && typeof record.entry === "object"
        ? /** @type {NonNullable<TreeInput["entry"]>} */ (record.entry)
        : null;
    const id = entry?.id || record.id || record.entryId || record.hash || `node-${acc.length}`;
    const role = entry?.message?.role || entry?.role || record.role || "";
    const text = textOf(entry?.message?.content) || record.summary || "";
    const label =
      (typeof record.label === "string" && record.label) ||
      entry?.summary ||
      record.summary ||
      text ||
      record.id ||
      id;
    const children = Array.isArray(record.children) ? record.children : [];
    acc.push({
      id,
      parentId: next.parentId,
      depth: next.depth,
      label,
      branch: record.branch || record.branchId || null,
      type: entry?.type || record.type || (role === "user" ? "user" : "assistant"),
      children: children.length,
      role,
      text,
      leaf: Boolean(leafId && id === leafId),
    });
    const childDepth = children.length > 1 ? next.depth + 1 : next.depth;
    for (let index = children.length - 1; index >= 0; index -= 1) {
      stack.push({ node: children[index], parentId: id, depth: childDepth });
    }
  }
  return acc;
}

/**
 * @param {string | null | undefined} [modelId]
 * @returns {string}
 */
export function retryWithModelCommand(modelId) {
  const id = String(modelId || "").trim();
  return id ? `/model ${id}` : "/model";
}

/**
 * @param {string} entryId
 * @returns {{ type: string, entryId: string, targetId: string }}
 */
export function navigateTreePayload(entryId) {
  return { type: "navigate_tree", entryId, targetId: entryId };
}
