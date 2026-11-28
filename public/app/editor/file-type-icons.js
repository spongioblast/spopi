// ABOUTME: Resolves a file or folder name to a glyph and builds the inline SVG.
// ABOUTME: Special name, then directory, then extension, then a plain file. No network, no emoji.

import { FILE_TYPE_GLYPHS } from "./file-type-glyphs.js";

const SVG_NS = "http://www.w3.org/2000/svg";

/** Names the resolver can return. Each one has a glyph in file-type-glyphs.js. */
export const FILE_TYPE_ICON_NAMES = Object.keys(FILE_TYPE_GLYPHS);

/** @type {Record<string, string>} */
const SPECIAL_DIRECTORIES = {
  ".git": "folder-git",
  ".github": "folder-git",
  src: "folder-src",
  source: "folder-src",
  docs: "folder-docs",
  doc: "folder-docs",
  documentation: "folder-docs",
  test: "folder-test",
  tests: "folder-test",
  __tests__: "folder-test",
  spec: "folder-test",
  specs: "folder-test",
  node_modules: "folder-node",
  ".vscode": "folder-vscode",
  ".pi": "folder-pi",
};

const SHELL_DOTFILES = new Set([
  ".bashrc",
  ".bash_profile",
  ".bash_login",
  ".zshrc",
  ".zprofile",
  ".zlogin",
  ".profile",
  ".kshrc",
]);

const GIT_FILES = new Set([".gitignore", ".gitattributes", ".gitmodules", ".gitkeep", ".mailmap"]);

const CONFIG_FILES = new Set([
  "tsconfig.json",
  "jsconfig.json",
  "biome.json",
  "biome.jsonc",
  ".editorconfig",
  ".npmrc",
  ".nvmrc",
  ".babelrc",
]);

/** @type {Record<string, string>} */
const EXTENSION_MAP = {
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  txt: "text",
  text: "text",
  log: "log",
  sqlite: "database",
  sqlite3: "database",
  db: "database",
  sql: "sql",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  fish: "shell",
  ksh: "shell",
  ps1: "shell",
  psm1: "shell",
  psd1: "shell",
  bat: "shell",
  cmd: "shell",
  json: "json",
  jsonc: "json",
  json5: "json",
  yaml: "config",
  yml: "config",
  toml: "config",
  ini: "config",
  cfg: "config",
  conf: "config",
  properties: "config",
  lock: "lock",
  lockb: "lock",
  env: "env",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  ico: "image",
  bmp: "image",
  avif: "image",
  heic: "image",
  tif: "image",
  tiff: "image",
  svg: "svg",
  mp4: "video",
  mov: "video",
  webm: "video",
  mkv: "video",
  avi: "video",
  m4v: "video",
  mp3: "audio",
  wav: "audio",
  ogg: "audio",
  flac: "audio",
  aac: "audio",
  m4a: "audio",
  zip: "archive",
  tar: "archive",
  gz: "archive",
  tgz: "archive",
  bz2: "archive",
  xz: "archive",
  "7z": "archive",
  rar: "archive",
  jar: "archive",
  pdf: "pdf",
  doc: "word",
  docx: "word",
  odt: "word",
  rtf: "word",
  xls: "sheet",
  xlsx: "sheet",
  xlsm: "sheet",
  ods: "sheet",
  csv: "sheet",
  tsv: "sheet",
  ppt: "slides",
  pptx: "slides",
  odp: "slides",
  html: "markup",
  htm: "markup",
  xhtml: "markup",
  xml: "markup",
  css: "css",
  scss: "css",
  sass: "css",
  less: "css",
  js: "js",
  mjs: "js",
  cjs: "js",
  jsx: "react",
  ts: "ts",
  mts: "ts",
  cts: "ts",
  tsx: "react",
  py: "python",
  pyw: "python",
  pyi: "python",
  rs: "rust",
  go: "go",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  c: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  "c++": "cpp",
  cs: "csharp",
  h: "header",
  hh: "header",
  hpp: "header",
  hxx: "header",
  "h++": "header",
  rb: "ruby",
  php: "php",
  swift: "swift",
  lua: "lua",
  vue: "vue",
  svelte: "svelte",
  ipynb: "notebook",
  ttf: "font",
  otf: "font",
  woff: "font",
  woff2: "font",
  exe: "binary",
  dll: "binary",
  so: "binary",
  dylib: "binary",
  bin: "binary",
  wasm: "binary",
  pem: "cert",
  crt: "cert",
  cer: "cert",
  key: "cert",
  p12: "cert",
  pfx: "cert",
  diff: "diff",
  patch: "diff",
  mk: "makefile",
};

/**
 * @param {string} name
 * @returns {boolean}
 */
function isReadme(name) {
  return name === "readme" || name.startsWith("readme.") || name.startsWith("readme-");
}

/**
 * @param {string} name
 * @returns {boolean}
 */
function isLicense(name) {
  return /^(license|licence|copying|unlicense)(\.|-|_|$)/.test(name);
}

/**
 * @param {string} name
 * @returns {boolean}
 */
function isDocker(name) {
  if (name === "dockerfile" || name.startsWith("dockerfile.")) return true;
  if (name === "containerfile" || name.startsWith("containerfile.")) return true;
  if (name === ".dockerignore") return true;
  return (
    name === "compose.yml" ||
    name === "compose.yaml" ||
    name === "docker-compose.yml" ||
    name === "docker-compose.yaml" ||
    name.startsWith("docker-compose.")
  );
}

/**
 * @param {string} name
 * @returns {boolean}
 */
function isMakefile(name) {
  return name === "makefile" || name === "gnumakefile" || name.startsWith("makefile.");
}

/**
 * @param {string} name
 * @returns {boolean}
 */
function isEnvFile(name) {
  return name === ".env" || name.startsWith(".env.") || name.startsWith(".env-");
}

/**
 * @param {string} name
 * @returns {boolean}
 */
function isLockFile(name) {
  return (
    name.endsWith(".lock") ||
    name.endsWith(".lockb") ||
    name.endsWith("-lock.json") ||
    name.endsWith("-lock.yaml") ||
    name.endsWith("-lock.yml") ||
    name === "shrinkwrap.json" ||
    name === "npm-shrinkwrap.json" ||
    name === "go.sum"
  );
}

/**
 * @param {string} name
 * @returns {boolean}
 */
function isConfigFile(name) {
  if (CONFIG_FILES.has(name)) return true;
  if (name.includes(".config.")) return true;
  return (
    name.startsWith(".eslintrc") || name.startsWith(".prettierrc") || name.startsWith(".babelrc")
  );
}

/**
 * File-only names. A directory keeps a folder glyph even when the name matches.
 * @param {string} name
 * @returns {string}
 */
function specialFile(name) {
  if (isReadme(name)) return "readme";
  if (isLicense(name)) return "license";
  if (isDocker(name)) return "docker";
  if (isMakefile(name)) return "makefile";
  if (GIT_FILES.has(name)) return "git";
  if (isEnvFile(name)) return "env";
  if (name.endsWith(".d.ts")) return "ts";
  if (isLockFile(name)) return "lock";
  if (SHELL_DOTFILES.has(name)) return "shell";
  if (isConfigFile(name)) return "config";
  if (name === "gemfile" || name === "rakefile") return "ruby";
  if (name === "go.mod") return "go";
  return "";
}

/**
 * @param {string} name
 * @param {boolean} expanded
 * @returns {string}
 */
function specialDirectory(name, expanded) {
  const base = SPECIAL_DIRECTORIES[name];
  if (!base) return "";
  return expanded ? `${base}-open` : base;
}

/**
 * @param {string} name
 * @returns {string}
 */
function extensionOf(name) {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "";
  return name.slice(dot + 1);
}

/**
 * Icon name for a file or folder. Special file or folder name, then a generic
 * directory, then the extension, then the plain file. Matching is case-insensitive.
 * @param {object} [descriptor]
 * @param {string} [descriptor.name]
 * @param {boolean} [descriptor.isDirectory]
 * @param {boolean} [descriptor.expanded]
 * @returns {string}
 */
export function resolveFileTypeIcon({ name, isDirectory = false, expanded = false } = {}) {
  const lower = (name || "").toLowerCase();
  const special = isDirectory ? specialDirectory(lower, expanded) : specialFile(lower);
  if (special) return special;
  if (isDirectory) return expanded ? "folder-open" : "folder";
  const ext = extensionOf(lower);
  if (ext && EXTENSION_MAP[ext]) return EXTENSION_MAP[ext];
  return "file";
}

/**
 * Trusted inline SVG for a resolved icon name, or for a file/folder descriptor.
 * A string is an icon name, not a filename. Unknown names use the plain file.
 * Colours stay on the artwork. The element is aria-hidden and defaults to 16px.
 * @param {string | { name?: string, isDirectory?: boolean, expanded?: boolean }} descriptor
 * @param {object} [options]
 * @param {number} [options.size]
 * @returns {SVGSVGElement}
 */
export function createFileTypeIcon(descriptor, { size = 16 } = {}) {
  const iconName = typeof descriptor === "string" ? descriptor : resolveFileTypeIcon(descriptor);
  const definition = FILE_TYPE_GLYPHS[iconName] || FILE_TYPE_GLYPHS.file;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("focusable", "false");
  for (const [tag, attributes] of definition) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attributes)) {
      if (key === "_text") node.textContent = String(value);
      else node.setAttribute(key, String(value));
    }
    svg.appendChild(node);
  }
  return svg;
}
