// ABOUTME: Tests the installed package row's setup badge, commands, and docs.
// ABOUTME: The command button fills the composer and does not send.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "../i18n/i18n.js";
import { insertPackageCommand } from "./package-commands.js";
import { notePackageHealth } from "./package-health.js";
import { renderPackageDetail, renderPackageList } from "./package-master-detail.js";
import { mountPackageManager } from "./packages-installed.js";
import { GUIDED_SETUP_EVENT } from "./surf-setup-dialog.js";

const enMessages = JSON.parse(readFileSync(join(process.cwd(), "public/locales/en.json"), "utf8"));

beforeEach(async () => {
  globalThis.fetch = vi.fn(async (input) => {
    if (String(input).includes("/locales/en.json")) {
      return new Response(JSON.stringify(enMessages));
    }
    return new Response("{}", { status: 404 });
  });
  await createI18n();
  document.body.innerHTML = "";
  notePackageHealth([]);
});

/**
 * @param {Record<string, unknown>} [extra]
 */
function pkg(extra = {}) {
  return {
    source: "npm:pi-web-access",
    scope: "global",
    installedPath: "C:/agent/npm/pi-web-access",
    packageName: "pi-web-access",
    version: "1.0.0",
    description: "Web",
    disabled: false,
    status: "loaded",
    counts: {},
    resources: [{ name: "web", relativePath: "extensions/web.js" }],
    index: 0,
    updateAvailable: false,
    homepage: "https://example.com/docs",
    repository: "https://github.com/acme/pi-web-access",
    ...extra,
  };
}

describe("package row sections", () => {
  it("badges Setup needed only when the extension id is missing", () => {
    const list = document.createElement("div");
    renderPackageList(
      list,
      [
        pkg({
          packageName: "surf-cli",
          source: "npm:surf-cli",
          guidedSetup: true,
          extensionId: "",
        }),
        pkg({ guidedSetup: true, extensionId: "eephfmagafmglkahpommaflgnepcaijl" }),
      ],
      { selectedKey: null, onSelect: () => {} },
    );
    const rows = [...list.querySelectorAll(".pkg-manager-sidebar-row")];
    expect(rows[0]?.querySelector(".pkg-setup-badge")?.textContent).toBe("Setup needed");
    expect(rows[1]?.querySelector(".pkg-setup-badge")).toBeNull();
  });

  it("lists commands and inserts one into the composer without sending", () => {
    notePackageHealth([
      {
        name: "pi-web-access",
        state: "loaded",
        commands: [{ name: "search", description: "Search the web" }],
      },
    ]);
    const inserted = [];
    const detail = document.createElement("div");
    renderPackageDetail(detail, pkg(), {
      busyKey: null,
      canManage: true,
      updatingAll: false,
      cwd: "",
      onToggle: () => {},
      onUpdate: () => {},
      onRemove: () => {},
      hasChat: () => true,
      onInsertCommand: (name) => inserted.push(name),
      openExternal: () => {},
    });
    expect(detail.textContent).toContain("Commands");
    expect(detail.textContent).toContain("/search");
    expect(detail.textContent).toContain("Search the web");
    expect(detail.textContent).toContain("Docs");
    expect(detail.querySelector(".pkg-browse-link")?.getAttribute("aria-label")).toBe("GitHub");
    detail.querySelector(".pkg-command")?.dispatchEvent(new MouseEvent("click"));
    expect(inserted).toEqual(["search"]);

    const form = document.createElement("form");
    const input = document.createElement("textarea");
    form.append(input);
    const submitted = vi.fn((/** @type {Event} */ event) => event.preventDefault());
    form.addEventListener("submit", submitted);
    expect(insertPackageCommand(input, "search")).toBe(true);
    expect(input.value).toBe("/search");
    expect(submitted).not.toHaveBeenCalled();

    renderPackageDetail(detail, pkg(), {
      busyKey: null,
      canManage: true,
      updatingAll: false,
      cwd: "",
      onToggle: () => {},
      onUpdate: () => {},
      onRemove: () => {},
      hasChat: () => false,
      onInsertCommand: (name) => inserted.push(name),
    });
    const button = /** @type {HTMLButtonElement} */ (detail.querySelector(".pkg-command"));
    expect(button.disabled).toBe(true);
    button.dispatchEvent(new MouseEvent("click"));
    expect(inserted).toEqual(["search"]);
  });

  it("opens Surf setup from the installed row", async () => {
    document.body.innerHTML = `
      <div id="pkg-manager-section"><div id="pkg-manager-toolbar"></div>
        <div id="pkg-manager-groups"></div><div id="pkg-manager-detail"></div>
      </div>`;
    const sources = [];
    document.addEventListener(GUIDED_SETUP_EVENT, (event) => {
      sources.push(/** @type {CustomEvent} */ (event).detail.source);
    });
    const manager = mountPackageManager({
      control: {
        listPiPackages: vi.fn(async () => [
          {
            source: "npm:surf-cli",
            scope: "global",
            installedPath: "C:/agent/npm/surf-cli",
            packageName: "surf-cli",
            guidedSetup: true,
            extensionId: "",
          },
        ]),
        checkPiPackageUpdates: vi.fn(async () => []),
        surfStatus: vi.fn(async () => ({ extensionId: "" })),
      },
    });
    await manager.load();
    [...document.querySelectorAll("#pkg-manager-detail button")]
      .find((button) => button.textContent === "Set up")
      ?.dispatchEvent(new MouseEvent("click"));
    expect(sources).toEqual(["npm:surf-cli"]);
  });
});
