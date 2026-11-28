// ABOUTME: Homepage, repository, and npm links for a package.
// ABOUTME: Browse and the installed row use the same buttons.

import { escapeHtml } from "../ui/sanitize-markup.js";

/** @type {Readonly<Record<"npm" | "github" | "link", string>>} */
const LINK_SVGS = {
  npm: '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M0 0v24h24v-24h-24zm19.2 19.2h-2.4v-9.6h-4.8v9.6h-7.2v-14.4h14.4v14.4z"/></svg>',
  github:
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z"/></svg>',
  link: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
};

/**
 * @param {unknown} url
 * @returns {string | null}
 */
function normalizeRepoUrl(url) {
  if (typeof url !== "string" || !url.trim()) return null;
  return url
    .trim()
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/^git@github\.com:/, "https://github.com/")
    .replace(/\.git$/, "");
}

/**
 * @param {"npm" | "github" | "link"} kind
 * @param {string} label
 * @param {string} url
 * @param {(url: string) => void} open
 */
function linkButton(kind, label, url, open) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "pkg-browse-link";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.innerHTML = `${LINK_SVGS[kind] || LINK_SVGS.link}<span>${escapeHtml(label)}</span>`;
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    open(url);
  });
  return button;
}

/**
 * @param {{
 *   npm?: string | null,
 *   repository?: string | null,
 *   homepage?: string | null,
 *   includeNpm?: boolean,
 *   open: (url: string) => void,
 * }} links
 * @returns {HTMLDivElement | null}
 */
export function renderPackageDocLinks({ npm, repository, homepage, includeNpm = false, open }) {
  const container = document.createElement("div");
  container.className = "pkg-browse-links";
  if (includeNpm && npm) container.append(linkButton("npm", "npm", npm, open));
  const repo = normalizeRepoUrl(repository);
  if (repo) {
    const github = /github\.com/i.test(repo);
    container.append(
      linkButton(github ? "github" : "link", github ? "GitHub" : "repo", repo, open),
    );
  }
  const home = normalizeRepoUrl(homepage);
  if (home && home !== repo) container.append(linkButton("link", "homepage", home, open));
  return container.childElementCount ? container : null;
}
