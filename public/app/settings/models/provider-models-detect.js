// ABOUTME: The Detect models panel under a custom provider's Models list.
// ABOUTME: It reads the server through the bridge; adding models and context fixes go through the provider editor.

import { t } from "../../i18n/i18n.js";
import { formatContextTokens } from "../settings-custom-provider.js";
import { asConfigOpResponse, errorMessage } from "./config-op-response.js";

/**
 * @typedef {import("./provider-editor.js").ProviderEditorDeps} ProviderEditorDeps
 * @typedef {import("./provider-editor.js").SetupOffer} SetupOffer
 *
 * @typedef {{
 *   id: string,
 *   name?: string,
 *   contextWindow?: number,
 *   maxTokens?: number,
 *   configured: boolean,
 * }} DetectedModel
 *
 * @typedef {{ id: string, saved: number, served: number }} ContextMismatch
 *
 * @typedef {object} ProviderModelsDetectDeps
 * @property {ProviderEditorDeps} deps
 * @property {string} providerName
 * @property {(providerName: string, modelId: string, contextWindow: number) => Promise<boolean>} setModelContext
 * @property {() => boolean} [hasUnsavedChanges]
 */

/**
 * Asks the saved server which models it serves, then shows new ones and context mismatches.
 * @param {HTMLElement} section
 * @param {HTMLButtonElement} button
 * @param {ProviderModelsDetectDeps} detectDeps
 */
export async function openProviderModelsDetect(section, button, detectDeps) {
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = t("models.detecting");
  try {
    const response = asConfigOpResponse(
      await detectDeps.deps
        .call("detect_provider_models", { provider: detectDeps.providerName })
        .catch((error) => ({ ok: false, error: errorMessage(error) })),
    );
    renderDetectPanel(section, detectDeps, response);
  } finally {
    button.disabled = false;
    button.textContent = t("models.detect");
  }
}

/**
 * @param {HTMLElement} section
 * @param {ProviderModelsDetectDeps} detectDeps
 * @param {import("./config-op-response.js").ConfigOpResponse | null} response
 */
function renderDetectPanel(section, detectDeps, response) {
  section.querySelector(".models-detect")?.remove();
  const panel = document.createElement("div");
  panel.className = "models-detect";
  const head = document.createElement("div");
  head.className = "models-detect-head";
  const close = document.createElement("button");
  close.type = "button";
  close.className = "ui-icon-button ui-icon-button--ghost ui-icon-button--sm models-detect-close";
  close.setAttribute("aria-label", t("models.detectClose"));
  close.textContent = "×";
  close.addEventListener("click", () => panel.remove());
  head.appendChild(close);
  panel.appendChild(head);

  const error = document.createElement("p");
  error.className = "models-detect-error";
  error.hidden = true;
  const showError = (/** @type {string} */ message) => {
    error.textContent = message;
    error.hidden = !message;
  };

  if (!response?.ok) {
    showError(response?.error || t("models.key.testFailed", { error: "" }));
    panel.appendChild(error);
    placePanel(section, panel);
    return;
  }

  const blocked = () => Boolean(detectDeps.hasUnsavedChanges?.());
  if (blocked()) {
    const hint = document.createElement("p");
    hint.className = "models-detect-hint";
    hint.textContent = t("models.unsaved");
    panel.appendChild(hint);
  }

  const data = response.data ?? {};
  const models = asList(data.models)
    .map(asDetectedModel)
    .filter((model) => model && !model.configured);
  const mismatches = asList(data.mismatches)
    .map(asMismatch)
    .filter((row) => row !== null);
  const server = typeof data.server === "string" ? data.server : "";

  if (models.length === 0) {
    const none = document.createElement("p");
    none.className = "models-detect-none";
    none.textContent = t("models.detectNone");
    panel.appendChild(none);
  } else {
    const list = document.createElement("ul");
    list.className = "models-detect-list";
    /** @type {HTMLInputElement[]} */
    const boxes = [];
    for (const model of models) {
      if (!model) continue;
      const row = document.createElement("li");
      row.className = "models-detect-row";
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.className = "models-detect-check";
      box.value = model.id;
      box.checked = true;
      const id = document.createElement("span");
      id.className = "models-detect-id";
      id.textContent = model.id;
      label.append(box, id);
      if (model.contextWindow) {
        const context = document.createElement("span");
        context.className = "models-detect-context";
        context.textContent = formatContextTokens(model.contextWindow);
        label.appendChild(context);
      }
      row.appendChild(label);
      list.appendChild(row);
      boxes.push(box);
    }
    const add = document.createElement("button");
    add.type = "button";
    add.className = "ui-button ui-button--primary ui-button--sm models-detect-add";
    add.textContent = t("models.detectAdd");
    const syncAdd = () => {
      const unsaved = blocked();
      add.disabled = unsaved || boxes.every((box) => !box.checked);
      if (unsaved) add.title = t("models.unsaved");
    };
    for (const box of boxes) box.addEventListener("change", syncAdd);
    syncAdd();
    add.addEventListener("click", () => {
      void addSelected(detectDeps, boxes, server, add, showError, syncAdd);
    });
    panel.append(list, add);
  }

  if (mismatches.length > 0) {
    const list = document.createElement("ul");
    list.className = "models-detect-list";
    for (const mismatch of mismatches) {
      if (!mismatch) continue;
      const row = document.createElement("li");
      row.className = "models-detect-mismatch";
      const text = document.createElement("span");
      const servedLabel = formatContextTokens(mismatch.served);
      text.textContent = t("models.detectContextMismatch", {
        model: mismatch.id,
        saved: formatContextTokens(mismatch.saved),
        served: servedLabel,
      });
      const use = document.createElement("button");
      use.type = "button";
      use.className = "ui-button ui-button--ghost ui-button--sm models-detect-use";
      use.textContent = t("models.detectUseContext", { context: servedLabel });
      if (blocked()) {
        use.disabled = true;
        use.title = t("models.unsaved");
      }
      use.addEventListener("click", () => {
        void applyServedContext(detectDeps, mismatch, use, showError);
      });
      row.append(text, use);
      list.appendChild(row);
    }
    panel.appendChild(list);
  }

  panel.appendChild(error);
  placePanel(section, panel);
}

/**
 * @param {HTMLElement} section
 * @param {HTMLElement} panel
 */
function placePanel(section, panel) {
  const header = section.querySelector(".models-config-models-header");
  if (header) header.after(panel);
  else section.prepend(panel);
}

/**
 * @param {ProviderModelsDetectDeps} detectDeps
 * @param {HTMLInputElement[]} boxes
 * @param {string} server
 * @param {HTMLButtonElement} add
 * @param {(message: string) => void} showError
 * @param {() => void} syncAdd
 */
async function addSelected(detectDeps, boxes, server, add, showError, syncAdd) {
  if (detectDeps.hasUnsavedChanges?.()) {
    showError(t("models.unsaved"));
    syncAdd();
    return;
  }
  const modelIds = boxes.filter((box) => box.checked && box.value).map((box) => box.value);
  if (modelIds.length === 0) return;
  add.disabled = true;
  showError("");
  const response = asConfigOpResponse(
    await detectDeps.deps
      .call("add_provider_models", { provider: detectDeps.providerName, modelIds })
      .catch((error) => ({ ok: false, error: errorMessage(error) })),
  );
  const added = asStringList(response?.data?.added);
  if (!response?.ok || added.length === 0) {
    showError(response?.error || t("models.detectNone"));
    syncAdd();
    return;
  }
  const { view } = detectDeps.deps;
  /** @type {SetupOffer} */
  const offer = { provider: detectDeps.providerName, modelIds: added };
  if (typeof response.data?.server === "string" && response.data.server) {
    offer.server = response.data.server;
  } else if (server) {
    offer.server = server;
  }
  view.offerSetup = offer;
  const highlight = { provider: detectDeps.providerName, modelId: added[0] };
  // The reload renders once before the file is back and clears this highlight.
  view.highlight = highlight;
  await detectDeps.deps.reloadModelsConfig();
  await detectDeps.deps.onModelConfigurationChanged?.({ providers: [detectDeps.providerName] });
  view.highlight = highlight;
  await detectDeps.deps.loadApiKeysPanel({ preserveUi: true });
}

/**
 * @param {ProviderModelsDetectDeps} detectDeps
 * @param {ContextMismatch} mismatch
 * @param {HTMLButtonElement} use
 * @param {(message: string) => void} showError
 */
async function applyServedContext(detectDeps, mismatch, use, showError) {
  if (detectDeps.hasUnsavedChanges?.()) {
    showError(t("models.unsaved"));
    use.disabled = true;
    use.title = t("models.unsaved");
    return;
  }
  use.disabled = true;
  showError("");
  const ok = await detectDeps.setModelContext(
    detectDeps.providerName,
    mismatch.id,
    mismatch.served,
  );
  if (!ok) {
    showError(t("models.saveFailed"));
    use.disabled = false;
  }
}

/** @param {unknown} value */
function asList(value) {
  return Array.isArray(value) ? value : [];
}

/** @param {unknown} value */
function asStringList(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => typeof item === "string" && item);
}

/**
 * @param {unknown} value
 * @returns {DetectedModel | null}
 */
function asDetectedModel(value) {
  if (!value || typeof value !== "object") return null;
  const record = /** @type {Record<string, unknown>} */ (value);
  const id = typeof record.id === "string" ? record.id.trim() : "";
  if (!id) return null;
  const name = typeof record.name === "string" && record.name ? record.name : "";
  const contextWindow =
    typeof record.contextWindow === "number" && record.contextWindow > 0 ? record.contextWindow : 0;
  const maxTokens =
    typeof record.maxTokens === "number" && record.maxTokens > 0 ? record.maxTokens : 0;
  return {
    id,
    ...(name ? { name } : {}),
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxTokens ? { maxTokens } : {}),
    configured: record.configured === true,
  };
}

/**
 * @param {unknown} value
 * @returns {ContextMismatch | null}
 */
function asMismatch(value) {
  if (!value || typeof value !== "object") return null;
  const record = /** @type {Record<string, unknown>} */ (value);
  const id = typeof record.id === "string" ? record.id.trim() : "";
  if (!id || typeof record.saved !== "number" || typeof record.served !== "number") return null;
  return { id, saved: record.saved, served: record.served };
}
