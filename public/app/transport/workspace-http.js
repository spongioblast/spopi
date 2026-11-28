// ABOUTME: File, git, and search reads go through one host HTTP client.
// ABOUTME: Callers pass a path; this module owns the /api request shape.

/**
 * @typedef {typeof fetch} FetchImpl
 *
 * @typedef {object} FileRequestOptions
 * @property {AbortSignal} [signal]
 * @property {string} [workspaceId]
 * @property {FetchImpl} [fetchImpl]
 *
 * @typedef {object} WriteFileOptions
 * @property {string} [path]
 * @property {string} [content]
 * @property {number} [expectedMtimeMs]
 * @property {boolean} [force]
 * @property {string} [workspaceId]
 * @property {FetchImpl} [fetchImpl]
 *
 * @typedef {object} CreateFileApiOptions
 * @property {() => string | null | undefined} [workspaceId]
 * @property {(workspaceId: string, path: string, showHidden: boolean) => unknown} [listFiles]
 * @property {FetchImpl} [fetchImpl]
 *
 * @typedef {object} ListDirOptions
 * @property {boolean} [showHidden]
 *
 * @typedef {FileRequestOptions & {
 *   caseSensitive?: boolean,
 *   wholeWord?: boolean,
 *   regex?: boolean,
 *   names?: boolean,
 * }} SearchRequestOptions
 */

/**
 * @param {string} base
 * @param {string | null | undefined} path
 * @param {string | null | undefined} workspaceId
 */
function endpoint(base, path, workspaceId) {
  const params = new URLSearchParams();
  if (workspaceId) params.set("workspaceId", workspaceId);
  if (path != null) params.set("path", path);
  const text = params.toString();
  return text ? `${base}?${text}` : base;
}

/**
 * @param {string} path
 * @param {FileRequestOptions} [options]
 */
export function readFile(path, { signal, workspaceId, fetchImpl = fetch } = {}) {
  return fetchImpl(endpoint("/api/files/content", path, workspaceId), { signal });
}

/**
 * Size and mtime only, for noticing a change on disk without reading the file.
 * @param {string} path
 * @param {FileRequestOptions} [options]
 */
function statFile(path, { signal, workspaceId, fetchImpl = fetch } = {}) {
  return fetchImpl(endpoint("/api/files/stat", path, workspaceId), { signal });
}

/**
 * @param {WriteFileOptions} [options]
 */
export function writeFile({
  path,
  content,
  expectedMtimeMs,
  force,
  workspaceId,
  fetchImpl = fetch,
} = {}) {
  return fetchImpl("/api/files/content", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      workspaceId,
      path,
      content,
      expectedMtimeMs,
      force,
    }),
  });
}

/**
 * @param {string} path
 * @param {"file" | "directory"} kind
 * @param {FileRequestOptions} [options]
 */
export function createEntry(path, kind, { workspaceId, fetchImpl = fetch } = {}) {
  return fetchImpl("/api/files/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceId, path, kind }),
  });
}

/**
 * @param {string} from
 * @param {string} to
 * @param {FileRequestOptions} [options]
 */
export function renameEntry(from, to, { workspaceId, fetchImpl = fetch } = {}) {
  return fetchImpl("/api/files/rename", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceId, from, to }),
  });
}

/**
 * @param {string} path
 * @param {FileRequestOptions} [options]
 */
export function deleteEntry(path, { workspaceId, fetchImpl = fetch } = {}) {
  return fetchImpl("/api/files/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceId, path }),
  });
}

/**
 * @param {string | null | undefined} path
 * @param {string | null | undefined} [workspaceId]
 */
export function rawFileUrl(path, workspaceId) {
  return endpoint("/api/files/raw", path, workspaceId);
}

/**
 * @param {string} queryText
 * @param {SearchRequestOptions} [options]
 */
export function search(
  queryText,
  {
    workspaceId,
    signal,
    fetchImpl = fetch,
    caseSensitive = false,
    wholeWord = false,
    regex = false,
    names = false,
  } = {},
) {
  const params = new URLSearchParams();
  params.set("workspaceId", workspaceId || "");
  params.set("q", queryText);
  if (caseSensitive) params.set("case", "true");
  if (wholeWord) params.set("word", "true");
  if (regex) params.set("regex", "true");
  if (names) params.set("names", "1");
  return fetchImpl(`/api/search?${params}`, { signal });
}

/**
 * @param {CreateFileApiOptions} [options]
 */
export function createFileApi({ workspaceId, listFiles, fetchImpl = fetch } = {}) {
  const id = () => workspaceId?.() || "";
  return {
    /**
     * @param {string} path
     * @param {FileRequestOptions} [options]
     */
    readFile(path, options = {}) {
      return readFile(path, { ...options, workspaceId: id(), fetchImpl });
    },
    /**
     * @param {string} path
     * @param {FileRequestOptions} [options]
     */
    readFileContent(path, options) {
      return this.readFile(path, options);
    },
    /**
     * @param {string} path
     * @param {FileRequestOptions} [options]
     */
    statFile(path, options = {}) {
      return statFile(path, { ...options, workspaceId: id(), fetchImpl });
    },
    /**
     * @param {WriteFileOptions} args
     */
    writeFile(args) {
      return writeFile({ ...args, workspaceId: args.workspaceId ?? id(), fetchImpl });
    },
    /**
     * @param {WriteFileOptions} args
     */
    writeFileContent(args) {
      return this.writeFile(args);
    },
    /**
     * @param {string} path
     * @param {"file" | "directory"} kind
     */
    createEntry(path, kind) {
      return createEntry(path, kind, { workspaceId: id(), fetchImpl });
    },
    /**
     * @param {string} from
     * @param {string} to
     */
    renameEntry(from, to) {
      return renameEntry(from, to, { workspaceId: id(), fetchImpl });
    },
    /** @param {string} path */
    deleteEntry(path) {
      return deleteEntry(path, { workspaceId: id(), fetchImpl });
    },
    /**
     * @param {string} path
     */
    rawUrlForPath(path) {
      return rawFileUrl(path, id());
    },
    /**
     * @param {string} path
     * @param {ListDirOptions} [options]
     */
    listDir(path, { showHidden = false } = {}) {
      if (typeof listFiles !== "function") throw new Error("listDir needs listFiles");
      return listFiles(id(), path, showHidden);
    },
    /**
     * @param {string} queryText
     * @param {SearchRequestOptions} [options]
     */
    search(queryText, options = {}) {
      return search(queryText, { ...options, workspaceId: id(), fetchImpl });
    },
  };
}
