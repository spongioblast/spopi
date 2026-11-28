// ABOUTME: Tests the package config dialog.
// ABOUTME: A missing file, invalid JSON, and a save.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "../i18n/i18n.js";
import { openPackageConfigDialog } from "./package-config-dialog.js";

const enMessages = JSON.parse(readFileSync(join(process.cwd(), "public/locales/en.json"), "utf8"));

beforeEach(async () => {
  globalThis.fetch = vi.fn(async (input) => {
    if (String(input).includes("/locales/en.json")) {
      return new Response(JSON.stringify(enMessages));
    }
    return new Response("{}", { status: 404 });
  });
  await createI18n();
  document.body.innerHTML = `<div id="dialog-container"></div>`;
});

describe("package config dialog", () => {
  it("shows an empty file that saving will create", async () => {
    const control = {
      readPackageConfig: vi.fn(async () => ({
        content: "",
        path: "C:/agent/web-search.json",
        missing: true,
      })),
      writePackageConfig: vi.fn(async () => true),
      openExternal: vi.fn(async () => true),
    };
    const dialog = openPackageConfigDialog({
      name: "pi-web-access",
      docsUrl: "https://example.com/docs",
      control,
    });
    await dialog.ready;
    const root = /** @type {HTMLElement} */ (dialog.element);
    expect(root.querySelector(".pkg-config-note")?.hidden).toBe(false);
    expect(root.querySelector(".pkg-config-note")?.textContent).toContain("Saving creates it");
    expect(/** @type {HTMLTextAreaElement} */ (root.querySelector("textarea")).value).toBe("");
    root.querySelector(".pkg-browse-link")?.dispatchEvent(new MouseEvent("click"));
    expect(control.openExternal).toHaveBeenCalledWith("https://example.com/docs");
    dialog.close();
  });

  it("refuses invalid JSON and saves valid JSON", async () => {
    const control = {
      readPackageConfig: vi.fn(async () => ({
        content: '{"key":1}',
        path: "C:/agent/web-search.json",
        missing: false,
      })),
      writePackageConfig: vi.fn(async () => true),
    };
    const dialog = openPackageConfigDialog({ name: "pi-web-access", control });
    await dialog.ready;
    const root = /** @type {HTMLElement} */ (dialog.element);
    expect(root.querySelector(".pkg-config-note")?.hidden).toBe(true);
    const textarea = /** @type {HTMLTextAreaElement} */ (root.querySelector("textarea"));
    textarea.value = '{"apiKey":';
    root.querySelector(".ui-button--primary")?.dispatchEvent(new MouseEvent("click"));
    expect(control.writePackageConfig).not.toHaveBeenCalled();
    expect(root.textContent).toContain("Invalid JSON");
    expect(root.textContent).not.toContain("sk-");

    textarea.value = '{"key":2}';
    root.querySelector(".ui-button--primary")?.dispatchEvent(new MouseEvent("click"));
    await vi.waitFor(() =>
      expect(control.writePackageConfig).toHaveBeenCalledWith("pi-web-access", '{"key":2}'),
    );
    dialog.close();
  });
});
