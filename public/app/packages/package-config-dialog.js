// ABOUTME: Edits one known package config file as raw JSON.
// ABOUTME: The host resolves the path from the package name. The text is not logged.

import { t } from "../i18n/i18n.js";
import { createFileEditor } from "../settings/configuration-settings.js";
import { openDialog } from "../ui/dialog.js";
import { el } from "../ui/dom.js";

/**
 * @param {unknown} content
 * @returns {string | null}
 */
function packageConfigJsonError(content) {
  try {
    JSON.parse(String(content ?? ""));
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `Invalid JSON: ${message}`;
  }
}

/**
 * @param {{
 *   name: string,
 *   docsUrl?: string | null,
 *   control?: {
 *     readPackageConfig?: (name: string) => Promise<{ content?: string, path?: string, missing?: boolean }>,
 *     writePackageConfig?: (name: string, content: string) => Promise<unknown>,
 *     openExternal?: (url: string) => Promise<unknown>,
 *   } | null,
 *   container?: HTMLElement | null,
 * }} options
 */
export function openPackageConfigDialog({ name, docsUrl, control, container }) {
  const body = /** @type {HTMLElement} */ (el("div", { class: "pkg-config" }));
  if (docsUrl) {
    const docs = /** @type {HTMLButtonElement} */ (
      el("button", {
        type: "button",
        class: "pkg-browse-link",
        text: t("packages.config.docs"),
      })
    );
    docs.addEventListener("click", () => {
      void control?.openExternal?.(docsUrl);
    });
    body.append(el("p", { class: "pkg-config-docs" }, [docs]));
  }
  const note = /** @type {HTMLElement} */ (
    el("p", { class: "pkg-config-note", text: t("packages.config.missing") })
  );
  note.hidden = true;
  const pathEl = /** @type {HTMLElement} */ (el("code", { class: "pkg-config-path" }));
  const textarea = /** @type {HTMLTextAreaElement} */ (
    el("textarea", { class: "ui-textarea settings-config-textarea", rows: "12" })
  );
  const errorEl = /** @type {HTMLElement} */ (el("p", { class: "pkg-config-error hidden" }));
  const save = /** @type {HTMLButtonElement} */ (
    el("button", {
      type: "button",
      class: "ui-button ui-button--primary ui-button--sm",
      text: t("actions.save"),
    })
  );
  body.append(note, pathEl, textarea, errorEl, save);

  const gateway = {
    /**
     * @param {string} op
     * @param {Record<string, unknown>} [params]
     */
    async call(op, params) {
      try {
        if (op === "read_package_config") {
          const frame = await control?.readPackageConfig?.(String(params?.name || name));
          return {
            ok: true,
            data: {
              content: frame?.content ?? "",
              path: frame?.path ?? "",
              missing: Boolean(frame?.missing),
            },
          };
        }
        if (op === "write_package_config") {
          await control?.writePackageConfig?.(
            String(params?.name || name),
            String(params?.content ?? ""),
          );
          return { ok: true };
        }
        return { ok: false, error: "Unknown operation" };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, error: message };
      }
    },
  };

  const editor = createFileEditor({
    configGateway: gateway,
    pathEl,
    textareaEl: textarea,
    errorEl,
    saveBtn: save,
    readOp: "read_package_config",
    writeOp: "write_package_config",
    params: { name },
    validate: packageConfigJsonError,
    onLoaded(payload) {
      note.hidden = !payload.missing;
    },
  });

  /** @type {ReturnType<typeof openDialog>} */
  let handle;
  handle = openDialog({
    title: t("packages.config.dialogTitle", { name }),
    body,
    className: "pkg-config-dialog",
    container,
    initialFocus: textarea,
    actions: [{ label: t("shell.dialog.close"), onClick: () => handle.close() }],
  });
  const ready = editor.load();
  return { ...handle, ready, element: handle.element };
}
