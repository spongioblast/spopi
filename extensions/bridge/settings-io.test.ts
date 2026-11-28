// ABOUTME: Two settings writers racing through the shared lock keep both updates.
// ABOUTME: The lock directory matches Pi's SettingsManager protocol.

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readConfigFile, updateSettingsFile, writeConfigFile } from "./settings-io";

describe("settings lock", () => {
  it("keeps both increments when two writers race", async () => {
    const dir = mkdtempSync(join(tmpdir(), "spopi-settings-lock-"));
    const settingsPath = join(dir, "settings.json");
    await Promise.all(
      [0, 1].map(() =>
        updateSettingsFile(settingsPath, (current) => ({
          ...current,
          n: Number(current.n ?? 0) + 1,
        })),
      ),
    );
    expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({ n: 2 });
  });
});

describe("config editor files", () => {
  it("hands the editor text without a byte order mark, so saving it back is valid JSON", () => {
    const dir = mkdtempSync(join(tmpdir(), "spopi-config-bom-"));
    const modelsPath = join(dir, "models.json");
    writeFileSync(modelsPath, '\ufeff{ "providers": {} }');
    const { content } = readConfigFile(modelsPath, "{}");
    expect(content).toBe('{ "providers": {} }');
    expect(() => writeConfigFile(modelsPath, content)).not.toThrow();
  });
});
