// ABOUTME: Reads a JSON file the way Pi does, accepting a leading UTF-8 byte order mark.
// ABOUTME: Node keeps the mark in the text and JSON.parse rejects it; Pi strips it.

import { readFileSync } from "node:fs";

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Throws like `JSON.parse` when the file is missing or not valid JSON. */
export function readJsonFile(filePath: string): unknown {
  return JSON.parse(stripBom(readFileSync(filePath, "utf8")));
}
