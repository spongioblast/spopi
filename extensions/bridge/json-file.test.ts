// ABOUTME: Tests that Pi config files with a UTF-8 byte order mark still parse.
// ABOUTME: PowerShell 5.1 and some Windows editors write one; Pi reads such files.
// @vitest-environment node

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readJsonFile } from "./json-file";
import { listedModelKeys } from "./model-catalog";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fileWithBom(name: string, value: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "spopi-bom-"));
  dirs.push(dir);
  const file = join(dir, name);
  writeFileSync(file, `\uFEFF${JSON.stringify(value)}`, "utf8");
  return file;
}

describe("JSON files with a byte order mark", () => {
  it("parse like files without one", () => {
    const file = fileWithBom("settings.json", { defaultModel: "fake-1" });
    expect(readJsonFile(file)).toEqual({ defaultModel: "fake-1" });
  });

  it("keep the models listed in models.json visible", () => {
    const file = fileWithBom("models.json", {
      providers: { fake: { models: [{ id: "fake-1" }] } },
    });
    expect([...listedModelKeys(file)]).toEqual(["fake/fake-1"]);
  });
});
