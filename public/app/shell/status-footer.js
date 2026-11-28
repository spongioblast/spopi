// ABOUTME: Paints extension setStatus keys as chips in the dock status row.
// ABOUTME: The composer already shows the guard key, so that one is omitted.

/** The composer already shows this key as the guard chip. */
const COMPOSER_OWNED = new Set(["pi-permission-system"]);

/** @type {HTMLElement | null} */
let host = null;
/** @type {(() => { commands?: Array<{ sourceInfo?: { source?: string, path?: string } }> } | null) | null} */
let catalogLookup = null;

/**
 * @param {(() => { commands?: Array<{ sourceInfo?: { source?: string, path?: string } }> } | null) | null | undefined} getCatalog
 */
export function setStatusCatalog(getCatalog) {
  catalogLookup = typeof getCatalog === "function" ? getCatalog : null;
}

/**
 * @param {string} key
 * @returns {string}
 */
function packageFor(key) {
  const commands = catalogLookup?.()?.commands || [];
  const hit = commands.find((command) => {
    const source = `${command.sourceInfo?.source || ""} ${command.sourceInfo?.path || ""}`;
    return source.includes(key);
  });
  const source = hit?.sourceInfo?.source || "";
  return source.startsWith("npm:") ? source.slice(4) : source;
}
/** @type {Record<string, string>} */
let latest = {};

/**
 * @param {HTMLElement | null | undefined} root
 */
export function registerStatusFooter(root) {
  if (!root || !("querySelector" in root)) return () => {};
  host = root;
  paintStatusFooter(latest);
  return () => {
    if (host === root) host = null;
  };
}

/**
 * @param {Record<string, string> | null | undefined} keys
 */
export function paintStatusFooter(keys) {
  latest = keys && typeof keys === "object" ? { ...keys } : {};
  const root = host;
  if (!root || !("querySelector" in root)) return;
  let slot = root.querySelector(".extension-status");
  if (!slot || !("replaceChildren" in slot)) {
    slot = document.createElement("span");
    slot.className = "extension-status";
    root.prepend(slot);
  }
  slot.replaceChildren();
  for (const [key, text] of Object.entries(keys || {})) {
    if (!text || COMPOSER_OWNED.has(key)) continue;
    const chip = document.createElement("span");
    chip.className = "extension-status-chip";
    chip.dataset.statusKey = key;
    chip.textContent = text;
    const pkg = packageFor(key);
    chip.title = pkg ? `${key} · ${pkg}` : key;
    slot.append(chip);
  }
}
