// ABOUTME: Tests resolveFileTypeIcon precedence and the glyph element contract.
// ABOUTME: Every icon name builds an SVG. Special names beat extensions. Unknown names fall back.
// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  createFileTypeIcon,
  FILE_TYPE_ICON_NAMES,
  resolveFileTypeIcon,
} from "./file-type-icons.js";

/** @type {Array<[object, string]>} */
const CASES = [
  [{ name: "lib", isDirectory: true }, "folder"],
  [{ name: "lib", isDirectory: true, expanded: true }, "folder-open"],
  [{ name: "src", isDirectory: true }, "folder-src"],
  [{ name: "SRC", isDirectory: true, expanded: true }, "folder-src-open"],
  [{ name: "docs", isDirectory: true }, "folder-docs"],
  [{ name: "tests", isDirectory: true, expanded: true }, "folder-test-open"],
  [{ name: "node_modules", isDirectory: true }, "folder-node"],
  [{ name: ".vscode", isDirectory: true }, "folder-vscode"],
  [{ name: ".pi", isDirectory: true, expanded: true }, "folder-pi-open"],
  [{ name: ".git", isDirectory: true }, "folder-git"],
  [{ name: ".github", isDirectory: true, expanded: true }, "folder-git-open"],
  [{ name: "src" }, "file"],
  [{ name: "package.json", isDirectory: true }, "folder"],
  [{ name: "package.json" }, "json"],
  [{ name: "package-lock.json" }, "lock"],
  [{ name: "bun.lock" }, "lock"],
  [{ name: "bun.lockb" }, "lock"],
  [{ name: "yarn.lock" }, "lock"],
  [{ name: "pnpm-lock.yaml" }, "lock"],
  [{ name: "Cargo.lock" }, "lock"],
  [{ name: ".gitignore" }, "git"],
  [{ name: ".gitattributes" }, "git"],
  [{ name: "Dockerfile" }, "docker"],
  [{ name: "dockerfile.dev" }, "docker"],
  [{ name: "docker-compose.yml" }, "docker"],
  [{ name: "compose.yaml" }, "docker"],
  [{ name: "README.md" }, "readme"],
  [{ name: "Readme.rst" }, "readme"],
  [{ name: "LICENSE" }, "license"],
  [{ name: "LICENSE.md" }, "license"],
  [{ name: "COPYING" }, "license"],
  [{ name: "Makefile" }, "makefile"],
  [{ name: "GNUmakefile" }, "makefile"],
  [{ name: ".env" }, "env"],
  [{ name: ".env.local" }, "env"],
  [{ name: "types.d.ts" }, "ts"],
  [{ name: "vite.config.ts" }, "config"],
  [{ name: "tsconfig.json" }, "config"],
  [{ name: ".bashrc" }, "shell"],
  [{ name: "Gemfile" }, "ruby"],
  [{ name: "go.mod" }, "go"],
  [{ name: "go.sum" }, "lock"],
  [{ name: "notes.md" }, "markdown"],
  [{ name: "notes.txt" }, "text"],
  [{ name: "run.log" }, "log"],
  [{ name: "data.sqlite" }, "database"],
  [{ name: "data.sqlite3" }, "database"],
  [{ name: "query.sql" }, "sql"],
  [{ name: "run.sh" }, "shell"],
  [{ name: "run.ps1" }, "shell"],
  [{ name: "run.bat" }, "shell"],
  [{ name: "app.json" }, "json"],
  [{ name: "config.yaml" }, "config"],
  [{ name: "Cargo.toml" }, "config"],
  [{ name: "app.ini" }, "config"],
  [{ name: "photo.png" }, "image"],
  [{ name: "icon.svg" }, "svg"],
  [{ name: "clip.mp4" }, "video"],
  [{ name: "song.mp3" }, "audio"],
  [{ name: "pack.zip" }, "archive"],
  [{ name: "pack.tar.gz" }, "archive"],
  [{ name: "pack.7z" }, "archive"],
  [{ name: "spec.pdf" }, "pdf"],
  [{ name: "doc.docx" }, "word"],
  [{ name: "sheet.xlsx" }, "sheet"],
  [{ name: "rows.csv" }, "sheet"],
  [{ name: "rows.tsv" }, "sheet"],
  [{ name: "deck.pptx" }, "slides"],
  [{ name: "index.html" }, "markup"],
  [{ name: "feed.xml" }, "markup"],
  [{ name: "app.css" }, "css"],
  [{ name: "app.js" }, "js"],
  [{ name: "app.mjs" }, "js"],
  [{ name: "app.ts" }, "ts"],
  [{ name: "app.tsx" }, "react"],
  [{ name: "app.jsx" }, "react"],
  [{ name: "main.py" }, "python"],
  [{ name: "lib.rs" }, "rust"],
  [{ name: "main.go" }, "go"],
  [{ name: "Main.java" }, "java"],
  [{ name: "App.kt" }, "kotlin"],
  [{ name: "a.c" }, "c"],
  [{ name: "a.cpp" }, "cpp"],
  [{ name: "a.cc" }, "cpp"],
  [{ name: "a.cs" }, "csharp"],
  [{ name: "a.h" }, "header"],
  [{ name: "a.hpp" }, "header"],
  [{ name: "a.rb" }, "ruby"],
  [{ name: "a.php" }, "php"],
  [{ name: "a.swift" }, "swift"],
  [{ name: "a.lua" }, "lua"],
  [{ name: "a.vue" }, "vue"],
  [{ name: "a.svelte" }, "svelte"],
  [{ name: "nb.ipynb" }, "notebook"],
  [{ name: "face.ttf" }, "font"],
  [{ name: "face.woff2" }, "font"],
  [{ name: "app.exe" }, "binary"],
  [{ name: "app.wasm" }, "binary"],
  [{ name: "cert.pem" }, "cert"],
  [{ name: "id.key" }, "cert"],
  [{ name: "change.diff" }, "diff"],
  [{ name: "change.patch" }, "diff"],
  [{ name: "weird.zzz" }, "file"],
  [{ name: "noext" }, "file"],
];

describe("resolveFileTypeIcon precedence", () => {
  it("maps special names, directories, and extensions", () => {
    for (const [descriptor, expected] of CASES) {
      const got = resolveFileTypeIcon(descriptor);
      expect(`${JSON.stringify(descriptor)} -> ${got}`).toBe(
        `${JSON.stringify(descriptor)} -> ${expected}`,
      );
      expect(FILE_TYPE_ICON_NAMES).toContain(expected);
    }
  });

  it("is case-insensitive and stable for the same name", () => {
    expect(resolveFileTypeIcon({ name: "ReadMe.MD" })).toBe("readme");
    expect(resolveFileTypeIcon({ name: "DOCKERFILE" })).toBe("docker");
    const descriptor = { name: "README.md" };
    expect(resolveFileTypeIcon(descriptor)).toBe(resolveFileTypeIcon(descriptor));
  });
});

describe("createFileTypeIcon element contract", () => {
  it("builds an aria-hidden 16px svg for every icon name", () => {
    for (const name of FILE_TYPE_ICON_NAMES) {
      const icon = createFileTypeIcon(name);
      expect(icon.tagName.toLowerCase()).toBe("svg");
      expect(icon.getAttribute("aria-hidden")).toBe("true");
      expect(icon.getAttribute("viewBox")).toBe("0 0 20 20");
      expect(icon.getAttribute("width")).toBe("16");
      expect(icon.getAttribute("height")).toBe("16");
      expect(icon.getAttribute("focusable")).toBe("false");
      expect(icon.childElementCount).toBeGreaterThan(0);
      expect(icon.querySelector("image")).toBeNull();
      const fills = [...icon.querySelectorAll("[fill]")].map((node) => node.getAttribute("fill"));
      expect(fills.some((fill) => fill && fill !== "currentColor" && fill !== "none")).toBe(true);
      for (const text of icon.querySelectorAll("text")) {
        const value = (text.textContent || "").replace(/\s/g, "");
        expect(value.length).toBeLessThanOrEqual(3);
        expect(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(value)).toBe(false);
      }
    }
  });

  it("honours the requested size and defaults to 16", () => {
    expect(createFileTypeIcon({ name: "a.js" }).getAttribute("width")).toBe("16");
    expect(createFileTypeIcon({ name: "a.js" }, { size: 12 }).getAttribute("width")).toBe("12");
  });

  it("falls back to the plain file glyph for an unknown name or extension", () => {
    expect(createFileTypeIcon("definitely-not-an-icon").innerHTML).toBe(
      createFileTypeIcon("file").innerHTML,
    );
    expect(createFileTypeIcon({ name: "weird.zzz" }).innerHTML).toBe(
      createFileTypeIcon("file").innerHTML,
    );
  });

  it("uses the special glyph rather than the extension glyph", () => {
    expect(createFileTypeIcon({ name: "README.md" }).innerHTML).toBe(
      createFileTypeIcon("readme").innerHTML,
    );
    expect(createFileTypeIcon({ name: "docker-compose.yml" }).innerHTML).toBe(
      createFileTypeIcon("docker").innerHTML,
    );
    expect(createFileTypeIcon({ name: ".gitignore" }).innerHTML).toBe(
      createFileTypeIcon("git").innerHTML,
    );
  });
});
