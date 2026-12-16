// ABOUTME: Tests Detect models on an existing custom provider.
// ABOUTME: public/app/settings/models/provider-models-detect.js
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { createI18n } from "../../i18n/i18n.js";
import { createProviderEditor } from "./provider-editor.js";
import { renderProviderModelsList } from "./provider-models-list.js";

const enMessages = JSON.parse(readFileSync(join(process.cwd(), "public/locales/en.json"), "utf8"));

beforeAll(async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) => {
      if (String(url).includes("/locales/en.json")) {
        return new Response(JSON.stringify(enMessages), { status: 200 });
      }
      return new Response("", { status: 404 });
    }),
  );
  await createI18n();
});

afterEach(() => {
  document.body.replaceChildren();
});

function listDeps(view) {
  return {
    deps: {
      view,
      call: vi.fn(),
      renderModelsConfigLayout: vi.fn(),
      reloadModelsConfig: vi.fn(async () => {}),
      loadApiKeysPanel: vi.fn(async () => {}),
      inlineModelsTextarea: () => null,
      inlineModelsSave: () => null,
      inlineModelsError: () => null,
    },
    openModel: vi.fn(),
    deleteModel: vi.fn(async () => {}),
    setModelContext: vi.fn(async () => true),
  };
}

describe("provider models detect", () => {
  test("shows Detect models only when the provider has a base URL", () => {
    const main = document.createElement("div");
    const view = {
      selected: null,
      providerDraft: null,
      modelDraft: null,
      highlight: null,
      offerSetup: null,
    };
    renderProviderModelsList(main, "builtin", { models: [{ id: "gpt" }] }, listDeps(view));
    expect(main.querySelector(".models-model-add")).not.toBeNull();
    expect(main.querySelector(".models-model-detect")).toBeNull();

    const empty = document.createElement("div");
    renderProviderModelsList(
      empty,
      "local",
      { baseUrl: "http://127.0.0.1:8000/v1", models: [] },
      listDeps(view),
    );
    expect(empty.querySelector(".models-model-detect").textContent).toBe("Detect models");
    expect(empty.querySelector(".models-model-add")).not.toBeNull();
    expect(empty.querySelector(".models-config-models-empty")).not.toBeNull();
  });

  test("lists new models and a context mismatch, then adds the checked ones", async () => {
    const doc = {
      providers: {
        local: {
          baseUrl: "http://127.0.0.1:8000/v1",
          api: "openai-completions",
          apiKey: "none",
          models: [
            {
              id: "deepseek-x",
              name: "DeepSeek",
              contextWindow: 409600,
              maxTokens: 600000,
              reasoning: true,
              samplingParams: { temperature: 0.6 },
            },
          ],
        },
        other: { models: [{ id: "keep" }] },
      },
    };
    const textarea = { value: JSON.stringify(doc, null, 2) };
    const view = {
      selected: { type: "provider", provider: "local" },
      providerDraft: null,
      modelDraft: null,
      highlight: null,
      offerSetup: null,
    };
    const call = vi.fn(async (op, params) => {
      if (op === "get_provider_key_status") {
        return { ok: true, data: { source: "placeholder" } };
      }
      if (op === "detect_provider_models") {
        return {
          ok: true,
          data: {
            server: "vllm",
            models: [
              { id: "deepseek-x", contextWindow: 524288, configured: true },
              { id: "qwen-next", contextWindow: 131072, configured: false },
              { id: "llama-local", contextWindow: 8192, configured: false },
            ],
            mismatches: [{ id: "deepseek-x", saved: 409600, served: 524288 }],
          },
        };
      }
      if (op === "add_provider_models") {
        return { ok: true, data: { added: params.modelIds, server: "vllm" } };
      }
      if (op === "write_models_config") return { ok: true };
      throw new Error(`Unexpected operation: ${op}`);
    });
    const reloadModelsConfig = vi.fn(async () => {});
    const loadApiKeysPanel = vi.fn(async () => {});
    const onModelConfigurationChanged = vi.fn(async () => {});
    const editor = createProviderEditor({
      view,
      call,
      renderModelsConfigLayout: vi.fn(),
      reloadModelsConfig,
      loadApiKeysPanel,
      onModelConfigurationChanged,
      inlineModelsTextarea: () => textarea,
      inlineModelsSave: () => null,
      inlineModelsError: () => null,
      catalogModels: () => [],
    });
    const main = document.createElement("div");
    document.body.appendChild(main);
    editor.renderProviderView(main, "local");

    expect(main.querySelector(".models-model-detect")).not.toBeNull();
    main.querySelector(".models-model-detect").click();
    await vi.waitFor(() => expect(main.querySelector(".models-detect")).not.toBeNull());

    const ids = [...main.querySelectorAll(".models-detect-id")].map((node) => node.textContent);
    expect(ids).toEqual(["qwen-next", "llama-local"]);
    expect(main.querySelector(".models-detect-row").textContent).toContain("128k");
    expect(main.querySelector(".models-detect-mismatch").textContent).toContain(
      "deepseek-x: saved context 400k, the server reports 512k",
    );
    expect(main.querySelector(".models-detect-use").textContent).toBe("Use 512k");

    const boxes = [...main.querySelectorAll(".models-detect-check")];
    boxes[1].checked = false;
    main.querySelector(".models-detect-add").click();
    await vi.waitFor(() =>
      expect(view.offerSetup).toEqual({
        provider: "local",
        server: "vllm",
        modelIds: ["qwen-next"],
      }),
    );
    expect(call).toHaveBeenCalledWith("add_provider_models", {
      provider: "local",
      modelIds: ["qwen-next"],
    });
    expect(view.highlight).toEqual({ provider: "local", modelId: "qwen-next" });
    expect(reloadModelsConfig).toHaveBeenCalled();
    expect(onModelConfigurationChanged).toHaveBeenCalledWith({ providers: ["local"] });
    expect(loadApiKeysPanel).toHaveBeenCalledWith({ preserveUi: true });
  });

  test("Use context writes the server context window and lowers max tokens", async () => {
    const doc = {
      providers: {
        local: {
          baseUrl: "http://127.0.0.1:8000/v1",
          api: "openai-completions",
          models: [
            {
              id: "deepseek-x",
              name: "DeepSeek",
              contextWindow: 409600,
              maxTokens: 600000,
              reasoning: true,
              samplingParams: { temperature: 0.6 },
            },
          ],
        },
        other: { models: [{ id: "keep" }] },
      },
    };
    const textarea = { value: JSON.stringify(doc, null, 2) };
    /** @type {string} */
    let written = "";
    const view = {
      selected: { type: "provider", provider: "local" },
      providerDraft: null,
      modelDraft: null,
      highlight: null,
      offerSetup: null,
    };
    const call = vi.fn(async (op, params) => {
      if (op === "get_provider_key_status") {
        return { ok: true, data: { source: "placeholder" } };
      }
      if (op === "detect_provider_models") {
        return {
          ok: true,
          data: {
            models: [{ id: "deepseek-x", contextWindow: 524288, configured: true }],
            mismatches: [{ id: "deepseek-x", saved: 409600, served: 524288 }],
          },
        };
      }
      if (op === "write_models_config") {
        written = params.content;
        return { ok: true };
      }
      throw new Error(`Unexpected operation: ${op}`);
    });
    const editor = createProviderEditor({
      view,
      call,
      renderModelsConfigLayout: vi.fn(),
      reloadModelsConfig: vi.fn(async () => {}),
      loadApiKeysPanel: vi.fn(async () => {}),
      onModelConfigurationChanged: vi.fn(async () => {}),
      inlineModelsTextarea: () => textarea,
      inlineModelsSave: () => null,
      inlineModelsError: () => null,
      catalogModels: () => [],
    });
    const main = document.createElement("div");
    document.body.appendChild(main);
    editor.renderProviderView(main, "local");
    main.querySelector(".models-model-detect").click();
    await vi.waitFor(() => expect(main.querySelector(".models-detect-use")).not.toBeNull());
    expect(main.querySelector(".models-detect-none").textContent).toBe(
      "No new models on the server.",
    );

    main.querySelector(".models-detect-use").click();
    await vi.waitFor(() => expect(written).not.toBe(""));
    const saved = JSON.parse(written);
    expect(saved.providers.local.models[0]).toEqual({
      id: "deepseek-x",
      name: "DeepSeek",
      contextWindow: 524288,
      maxTokens: 524288,
      reasoning: true,
      samplingParams: { temperature: 0.6 },
    });
    expect(saved.providers.local.baseUrl).toBe("http://127.0.0.1:8000/v1");
    expect(saved.providers.other).toEqual({ models: [{ id: "keep" }] });
  });
});
