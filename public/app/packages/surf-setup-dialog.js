// ABOUTME: The Set up Surf dialog: load the extension, connect its id, then test.
// ABOUTME: Close changes nothing. The state is read from Surf, not stored here.

import { t } from "../i18n/i18n.js";
import { copyText } from "../ui/clipboard.js";
import { openDialog } from "../ui/dialog.js";
import { el } from "../ui/dom.js";
import { select } from "../ui/settings-controls.js";
import { hasGuidedSetup } from "./packages-recommended.js";
import { runSurfTest, surfTestText } from "./surf-test-result.js";

const EXTENSION_ID = /^[a-p]{32}$/;

export const GUIDED_SETUP_EVENT = "spopi-guided-setup";

/**
 * @param {unknown} source
 */
export function requestGuidedSetup(source) {
  document.dispatchEvent(
    new CustomEvent(GUIDED_SETUP_EVENT, { detail: { source: String(source || "") } }),
  );
}

/** @type {(() => void) | null} */
let unbindGuidedSetup = null;

/**
 * @param {{
 *   control?: SurfControl | null,
 *   openDependencies?: () => void,
 * }} [deps]
 */
export function mountGuidedSetupListener({ control, openDependencies } = {}) {
  unbindGuidedSetup?.();
  /** @param {Event} event */
  const onEvent = (event) => {
    const source = /** @type {CustomEvent} */ (event).detail?.source;
    if (!hasGuidedSetup(source)) return;
    openSurfSetupDialog({ control, openDependencies });
  };
  document.addEventListener(GUIDED_SETUP_EVENT, onEvent);
  unbindGuidedSetup = () => document.removeEventListener(GUIDED_SETUP_EVENT, onEvent);
  return unbindGuidedSetup;
}

/**
 * @typedef {{
 *   id: string,
 *   name: string,
 *   snap?: boolean,
 * }} SurfBrowser
 *
 * @typedef {{
 *   installed?: boolean,
 *   enabled?: boolean,
 *   extensionId?: string,
 *   browsers?: SurfBrowser[],
 *   snap?: boolean,
 *   test?: { ok?: boolean, detail?: string, reason?: string } | null,
 * }} SurfStatus
 *
 * @typedef {{
 *   surfStatus?: (options?: { test?: boolean }) => Promise<SurfStatus>,
 *   surfExtensionPath?: () => Promise<string>,
 *   surfConnect?: (id: string, browser: string) => Promise<{ ok?: boolean, lines?: string[] }>,
 *   openBrowserExtensions?: (browser: string) => Promise<unknown>,
 *   checkDependencies?: (options?: { quick?: boolean }) => Promise<{ npm?: { state?: string } } | null>,
 * }} SurfControl
 */

/**
 * @param {{
 *   control?: SurfControl | null,
 *   openDependencies?: () => void,
 *   container?: HTMLElement | null,
 * }} [deps]
 */
export function openSurfSetupDialog({ control, openDependencies, container } = {}) {
  const body = /** @type {HTMLElement} */ (el("div", { class: "pkg-setup" }));
  const nodeNote = /** @type {HTMLElement} */ (el("div", { class: "pkg-setup-node" }));
  nodeNote.hidden = true;
  const steps = /** @type {HTMLElement} */ (el("ol", { class: "pkg-setup-steps" }));
  const loadStep = step("load", t("packages.surf.stepLoad"));
  const connectStep = step("connect", t("packages.surf.stepConnect"));
  const testStep = step("test", t("packages.surf.stepTest"));
  steps.append(loadStep.item, connectStep.item, testStep.item);
  body.append(nodeNote, steps);

  /** @type {SurfStatus} */
  let status = {};
  /** @type {import("./surf-test-result.js").SurfProbe | null} */
  let tested = null;
  let testing = false;
  let draftId = "";
  /** @type {HTMLInputElement | null} */
  let idInput = null;

  /** @type {ReturnType<typeof openDialog>} */
  let handle;
  handle = openDialog({
    title: t("packages.surf.title"),
    body,
    className: "pkg-setup-dialog",
    container,
    actions: [
      {
        label: t("shell.dialog.close"),
        onClick: () => handle.close(),
      },
    ],
  });

  const ready = refresh();
  return { ...handle, ready };

  async function refresh() {
    const [next, npm, folder] = await Promise.all([
      control?.surfStatus?.({ test: false }).catch(() => ({})),
      control?.checkDependencies?.({ quick: true }).catch(() => null),
      control?.surfExtensionPath?.().catch(() => ""),
    ]);
    status = next && typeof next === "object" ? next : {};
    const npmState = npm?.npm?.state;
    const nodeMissing = npmState === "missing" || npmState === "error";
    paintNode(nodeMissing);
    paintLoad(
      Array.isArray(status.browsers) ? status.browsers : [],
      folder || "",
      Boolean(status.snap),
    );
    paintConnect(Array.isArray(status.browsers) ? status.browsers : []);
    paintTest();
  }

  /**
   * @param {boolean} missing
   */
  function paintNode(missing) {
    nodeNote.replaceChildren();
    nodeNote.hidden = !missing;
    if (!missing) return;
    const text = el("p", { class: "pkg-setup-warn", text: t("packages.surf.nodeMissing") });
    const open = button(t("packages.surf.openDependencies"), () => {
      handle.close();
      openDependencies?.();
    });
    nodeNote.append(text, open);
  }

  /**
   * @param {SurfBrowser[]} browsers
   * @param {string} folder
   * @param {boolean} snap
   */
  function paintLoad(browsers, folder, snap) {
    loadStep.body.replaceChildren();
    const usable = browsers.filter((browser) => browser?.id);
    loadStep.item.dataset.state = usable.length && folder ? "ready" : "blocked";
    if (snap || usable.some((browser) => browser.snap)) {
      loadStep.body.append(el("p", { class: "pkg-setup-warn", text: t("packages.surf.snap") }));
    }
    if (!usable.length) {
      loadStep.body.append(
        el("p", { class: "pkg-setup-warn", text: t("packages.surf.noBrowser") }),
      );
    }
    for (const browser of usable) {
      const open = button(
        t("packages.surf.openExtensions", { browser: browser.name || browser.id }),
        () => {
          void control?.openBrowserExtensions?.(browser.id);
        },
      );
      loadStep.body.append(open);
    }
    const path = el("code", { class: "pkg-setup-path", text: folder });
    const copy = button(t("settings.copyConfigPath"), () => {
      void copyText(folder);
    });
    copy.disabled = !folder;
    loadStep.body.append(path, copy);
  }

  /**
   * @param {SurfBrowser[]} browsers
   */
  function paintConnect(browsers) {
    const registered = String(status.extensionId || "").trim();
    connectStep.item.dataset.state = registered ? "done" : "needed";
    const keep = idInput?.value ?? draftId;
    connectStep.body.replaceChildren();
    if (registered) {
      connectStep.body.append(
        el("p", {
          class: "pkg-setup-ok",
          text: `${t("packages.surf.connected")} ${registered}`,
        }),
      );
    }
    idInput = /** @type {HTMLInputElement} */ (
      el("input", {
        class: "ui-input",
        type: "text",
        "aria-label": t("packages.surf.extensionId"),
      })
    );
    idInput.value = keep || registered;
    idInput.addEventListener("input", () => {
      draftId = idInput?.value || "";
    });
    const error = /** @type {HTMLElement} */ (
      el("p", { class: "pkg-setup-warn", text: t("packages.surf.invalidId") })
    );
    error.hidden = true;
    const browserSelect =
      browsers.length > 1
        ? select({
            label: t("packages.surf.extensionId"),
            options: browsers.map((browser) => ({
              value: browser.id,
              label: browser.name || browser.id,
            })),
            value: browsers[0]?.id,
          })
        : null;
    const output = /** @type {HTMLElement} */ (el("p", { class: "pkg-setup-result" }));
    output.hidden = true;
    const connect = button(t("packages.surf.connect"), () => {
      const id = (idInput?.value || "").trim();
      draftId = id;
      const valid = EXTENSION_ID.test(id);
      error.hidden = valid;
      if (!valid) return;
      const browser = browserSelect?.value || browsers[0]?.id || "";
      void control?.surfConnect?.(id, browser).then(async (result) => {
        const lines = (result?.lines || []).filter(Boolean);
        output.hidden = Boolean(result?.ok) || lines.length === 0;
        output.textContent = lines.join("\n");
        if (result?.ok) await refresh();
      });
    });
    connect.disabled = browsers.length === 0;
    for (const node of [idInput, browserSelect, error, connect, output]) {
      if (node) connectStep.body.append(node);
    }
  }

  function paintTest() {
    testStep.body.replaceChildren();
    testStep.item.dataset.state = testing
      ? "busy"
      : tested
        ? tested.ok
          ? "done"
          : "failed"
        : "idle";
    if (testing) {
      testStep.body.append(el("p", { class: "pkg-setup-busy", text: t("packages.surf.testing") }));
    } else if (tested) {
      testStep.body.append(
        el("p", {
          class: tested.ok ? "pkg-setup-ok" : "pkg-setup-warn",
          text: surfTestText(tested),
        }),
      );
    }
    const test = button(t("packages.surf.test"), () => {
      testing = true;
      paintTest();
      void runSurfTest(control).then(({ probe, status: next }) => {
        testing = false;
        tested = probe;
        if (next) status = { ...status, ...next, test: undefined };
        paintTest();
      });
    });
    test.disabled = testing;
    testStep.body.append(test);
  }
}

/**
 * @param {string} name
 * @param {string} text
 */
function step(name, text) {
  const item = /** @type {HTMLElement} */ (el("li", { class: "pkg-setup-step" }));
  item.dataset.step = name;
  item.dataset.state = "idle";
  const label = el("p", { text });
  const body = /** @type {HTMLElement} */ (el("div", { class: "pkg-setup-step-body" }));
  item.append(label, body);
  return { item, body };
}

/**
 * @param {string} label
 * @param {() => void} onClick
 */
function button(label, onClick) {
  const node = /** @type {HTMLButtonElement} */ (
    el("button", { type: "button", class: "ui-button ui-button--sm", text: label })
  );
  node.addEventListener("click", onClick);
  return node;
}
