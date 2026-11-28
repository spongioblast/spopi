// ABOUTME: Search query helpers and hit grouping for Find in files.
// ABOUTME: The host runs the search; this module only shapes the request.

import { search } from "../transport/workspace-http.js";

/**
 * @typedef {{ path?: string, line?: number, text?: string }} SearchHit
 */

/**
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeSearchQuery(value) {
  return String(value || "").trim();
}

/**
 * @param {SearchHit[]} [hits]
 * @returns {{ path: string, hits: SearchHit[] }[]}
 */
export function groupHitsByFile(hits = []) {
  /** @type {Map<string, SearchHit[]>} */
  const groups = new Map();
  for (const hit of hits) {
    const path = hit.path || "";
    const bucket = groups.get(path);
    if (bucket) bucket.push(hit);
    else groups.set(path, [hit]);
  }
  return [...groups.entries()].map(([path, items]) => ({ path, hits: items }));
}

/**
 * @param {{
 *   query?: unknown,
 *   workspaceId?: string,
 *   fetchImpl?: typeof fetch,
 *   caseSensitive?: boolean,
 *   wholeWord?: boolean,
 *   regex?: boolean,
 *   names?: boolean,
 * }} [options]
 */
export async function searchWorkspace({
  query,
  workspaceId,
  fetchImpl = fetch,
  caseSensitive = false,
  wholeWord = false,
  regex = false,
  names = false,
} = {}) {
  const q = normalizeSearchQuery(query);
  if (!q) return { query: q, hits: [], backend: "none", truncated: false };
  const response = await search(q, {
    workspaceId,
    fetchImpl,
    caseSensitive,
    wholeWord,
    regex,
    names,
  });
  if (!response.ok) {
    let code = "search_failed";
    try {
      const body = await response.json();
      if (body && typeof body === "object" && "error" in body) {
        const error = /** @type {{ error?: { code?: unknown } }} */ (body).error;
        if (error && typeof error.code === "string" && error.code) code = error.code;
      }
    } catch {
      // The status already says the search failed.
    }
    throw new Error(code);
  }
  return response.json();
}
