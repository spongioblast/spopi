// ABOUTME: File search inside the Files panel, scoped to the active workspace.
// ABOUTME: Names, case, word, and regex toggles stay on this mount.

import { onLocaleChange } from "../i18n/i18n.js";
import { groupHitsByFile, normalizeSearchQuery } from "./search-model.js";

/**
 * @typedef {import("./search-model.js").SearchHit} SearchHit
 * @typedef {{
 *   input?: HTMLInputElement | null,
 *   clearButton?: HTMLElement | null,
 *   results?: HTMLElement | null,
 *   tree?: HTMLElement | null,
 *   pathEl?: HTMLElement | null,
 *   search?: (query: {
 *     query: string,
 *     names?: boolean,
 *     caseSensitive?: boolean,
 *     wholeWord?: boolean,
 *     regex?: boolean,
 *   }) => Promise<{ hits?: SearchHit[] } | null | undefined>,
 *   onOpenFile?: (path: string, line?: number) => void,
 *   t?: (key: string, params?: Record<string, unknown>) => string,
 * }} FileSearchOptions
 */

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Match toggles are kept on this mount only. File search did not persist
 * state in `ui.*`, so these switches are not preferences.
 * @param {FileSearchOptions} [options]
 */
export function mountFileSearch({
  input,
  clearButton,
  results,
  tree,
  pathEl,
  search,
  onOpenFile,
  t = (key) => key,
} = {}) {
  if (!input || !results) return null;
  const searchInput = input;
  const hitList = results;
  /** @type {ReturnType<typeof setTimeout> | 0} */
  let timer = 0;
  let epoch = 0;
  const flags = { namesOnly: false, caseSensitive: false, wholeWord: false, regex: false };
  const controls = buildControls();
  const wrap = searchInput.closest(".file-search-wrap");
  if (wrap) wrap.insertAdjacentElement("afterend", controls.root);
  else searchInput.insertAdjacentElement("afterend", controls.root);
  paintLabels();
  const stopLocale = onLocaleChange(() => paintLabels());

  /** @param {boolean} visible */
  const showTree = (visible) => {
    tree?.classList.toggle("hidden", !visible);
    pathEl?.classList.toggle("hidden", !visible);
    hitList.classList.toggle("hidden", visible);
  };

  const currentQuery = () => ({
    query: normalizeSearchQuery(searchInput.value),
    names: flags.namesOnly,
    caseSensitive: flags.caseSensitive,
    wholeWord: flags.wholeWord,
    regex: flags.regex,
  });

  const run = async () => {
    const ticket = ++epoch;
    const request = currentQuery();
    clearButton?.classList.toggle("hidden", !request.query);
    hitList.replaceChildren();
    if (!request.query) {
      showTree(true);
      return;
    }
    showTree(false);
    if (typeof search !== "function") throw new TypeError("search is not a function");
    try {
      const found = await search(request);
      if (ticket !== epoch) return;
      renderHits(hitList, groupHitsByFile(found?.hits || []), onOpenFile, t);
    } catch (error) {
      if (ticket !== epoch) return;
      showNote(hitList, failureText(error, t));
    }
  };

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void run(), 200);
  };

  /**
   * @param {HTMLButtonElement} button
   * @param {"namesOnly" | "caseSensitive" | "wholeWord" | "regex"} key
   */
  const bindToggle = (button, key) => {
    button.addEventListener("click", () => {
      flags[key] = !flags[key];
      paintLabels();
      clearTimeout(timer);
      void run();
    });
  };
  bindToggle(controls.namesButton, "namesOnly");
  bindToggle(controls.caseButton, "caseSensitive");
  bindToggle(controls.wordButton, "wholeWord");
  bindToggle(controls.regexButton, "regex");

  searchInput.addEventListener("input", schedule);
  searchInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    clearTimeout(timer);
    void run();
  });
  clearButton?.addEventListener("click", () => {
    searchInput.value = "";
    clearTimeout(timer);
    void run();
    searchInput.focus();
  });

  function paintLabels() {
    labelToggle(controls.namesButton, flags.namesOnly, t("search.namesOnly"));
    controls.namesButton.replaceChildren(documentGlyph(!flags.namesOnly));
    labelToggle(controls.caseButton, flags.caseSensitive, t("search.matchCase"));
    labelToggle(controls.wordButton, flags.wholeWord, t("search.wholeWord"));
    labelToggle(controls.regexButton, flags.regex, t("search.useRegex"));
  }

  showTree(true);
  return {
    focus: () => searchInput.focus(),
    destroy() {
      clearTimeout(timer);
      stopLocale();
      controls.root.remove();
    },
  };

  function buildControls() {
    const root = document.createElement("div");
    root.className = "file-search-options";
    const toggles = document.createElement("div");
    toggles.className = "file-search-toggles";
    const namesButton = flagButton("names");
    const caseButton = flagButton("case", "Aa");
    const wordButton = flagButton("word", "ab");
    const regexButton = flagButton("regex", ".*");
    toggles.append(namesButton, caseButton, wordButton, regexButton);
    root.append(toggles);
    return { root, namesButton, caseButton, wordButton, regexButton };
  }
}

/**
 * @param {string} flag
 * @param {string} [glyph]
 */
function flagButton(flag, glyph = "") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "file-search-toggle";
  button.dataset.searchFlag = flag;
  if (glyph) button.textContent = glyph;
  button.setAttribute("aria-pressed", "false");
  return button;
}

/** Document outline, with text lines when searching file contents too. @param {boolean} withLines */
function documentGlyph(withLines) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const paths = ["M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z", "M14 2v6h6"];
  if (withLines) paths.push("M8 13h8", "M8 17h5");
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

/**
 * @param {HTMLButtonElement} button
 * @param {boolean} pressed
 * @param {string} label
 */
function labelToggle(button, pressed, label) {
  button.setAttribute("aria-pressed", String(pressed));
  button.title = label;
  button.setAttribute("aria-label", label);
}

/**
 * @param {HTMLElement} results
 * @param {{ path: string, hits: SearchHit[] }[]} groups
 * @param {((path: string, line?: number) => void) | undefined} onOpenFile
 * @param {(key: string, params?: Record<string, unknown>) => string} t
 */
function renderHits(results, groups, onOpenFile, t) {
  results.replaceChildren();
  if (groups.length === 0) {
    showNote(results, t("search.noHits"));
    return;
  }
  for (const group of groups) {
    const heading = document.createElement("button");
    heading.type = "button";
    heading.className = "search-hit-file";
    heading.textContent = group.path;
    heading.title = group.path;
    heading.addEventListener("click", () => onOpenFile?.(group.path));
    results.appendChild(heading);
    for (const hit of group.hits) {
      if (!hit.line) continue;
      const row = document.createElement("button");
      row.type = "button";
      row.className = "search-hit";
      const line = document.createElement("span");
      line.className = "search-hit-line";
      line.textContent = String(hit.line);
      const text = document.createElement("span");
      text.className = "search-hit-text";
      text.textContent = hit.text || "";
      row.title = `${line.textContent} ${text.textContent}`.trim();
      row.append(line, text);
      row.addEventListener("click", () => onOpenFile?.(group.path, hit.line));
      results.appendChild(row);
    }
  }
}

/**
 * @param {HTMLElement} results
 * @param {string} text
 */
function showNote(results, text) {
  results.replaceChildren();
  const note = document.createElement("p");
  note.className = "dock-empty";
  note.textContent = text;
  results.append(note);
}

/**
 * @param {unknown} error
 * @param {(key: string, params?: Record<string, unknown>) => string} t
 */
function failureText(error, t) {
  const code = error instanceof Error ? error.message : String(error ?? "");
  if (code === "regex_needs_ripgrep") return t("search.regexNeedsRipgrep");
  if (code === "invalid_regex") return t("search.invalidRegex");
  return code;
}
