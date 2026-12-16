// ABOUTME: Custom provider detection and API key storage.
// ABOUTME: Keys land in Pi's auth store or auth.json.

import * as fs from "node:fs";
import {
  buildModelsJsonProviderEntry,
  defaultReasoning,
  detectProviderProtocol,
  fetchUpstreamModels,
  isLikelyNonChatModel,
  KEYLESS_API_KEY,
  type ModelsJsonDocument,
  type ModelsJsonProvider,
  mergeProviderIntoModelsJson,
  normalizeBaseUrl,
  type ProbeModel,
  type ProviderProtocol,
  resolveProviderId,
  serverFromModels,
  testProviderConnectivity,
} from "../custom-provider-probe";
import { configureOneModel } from "../provider-model-setup";
import { readJsonFile } from "./json-file";
import {
  asProviderProtocol,
  type CatalogModel,
  type CatalogRegistry,
  configTools,
  invalidateModelCatalogCache,
  parseProbeModels,
  refreshRegistryBestEffort,
  resolveProviderApiKeyForHealthCheck,
} from "./model-catalog";
import { removeStoredApiKey, setStoredApiKey } from "./oauth-manager";
import { asString, modelsConfigPath } from "./paths";
import { writeConfigFile } from "./settings-io";
import type { BridgeHandlers } from "./types";

function readModelsJson(): ModelsJsonDocument {
  if (!fs.existsSync(modelsConfigPath())) return { providers: {} };
  try {
    const parsed = readJsonFile(modelsConfigPath());
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as ModelsJsonDocument)
      : { providers: {} };
  } catch {
    return { providers: {} };
  }
}

/**
 * Saved models.json entry, its probe protocol, and the key a health check would send.
 * `KEYLESS_API_KEY` is empty: a keyless local server sends no auth header.
 */
async function resolveSavedProviderProbe(
  registry: CatalogRegistry | undefined,
  provider: string,
  modelId = "",
): Promise<{
  doc: ModelsJsonDocument;
  entry: ModelsJsonProvider;
  baseUrl: string;
  protocol: ProviderProtocol;
  apiKey: string;
}> {
  if (!provider) throw new Error("provider is required");
  const doc = readModelsJson();
  const entry = doc.providers?.[provider];
  if (!entry?.baseUrl) throw new Error(`Provider ${provider} has no baseUrl in models.json`);
  const api = typeof entry.api === "string" ? entry.api : "";
  if (api && api !== "openai-completions" && api !== "anthropic-messages") {
    throw new Error(
      `Provider ${provider} uses ${api}. Detection works with OpenAI-compatible and Anthropic servers.`,
    );
  }
  const protocol: ProviderProtocol =
    api === "anthropic-messages" ? "anthropic-messages" : "openai-completions";
  const listed =
    modelId && registry
      ? registry
          .getAll()
          .find((candidate) => candidate.provider === provider && candidate.id === modelId)
      : undefined;
  const model: CatalogModel = listed ?? {
    provider,
    ...(modelId ? { id: modelId } : {}),
    baseUrl: entry.baseUrl,
    api: api || undefined,
  };
  const raw = registry
    ? await resolveProviderApiKeyForHealthCheck(registry, provider, model)
    : typeof entry.apiKey === "string"
      ? entry.apiKey
      : undefined;
  const apiKey = !raw || raw === KEYLESS_API_KEY ? "" : raw;
  return { doc, entry, baseUrl: entry.baseUrl, protocol, apiKey };
}

function chatProbeModels(models: ProbeModel[], protocol: ProviderProtocol): ProbeModel[] {
  if (protocol !== "openai-completions") return models;
  return models.filter((model) => !isLikelyNonChatModel(model.id, model.contextWindow));
}

export const handlers = {
  set_api_key: async (ctx, params) => {
    const { registry } = configTools(ctx);

    const provider = asString(params.provider);
    const apiKey = asString(params.apiKey);
    if (!provider) throw new Error("provider is required");
    if (!apiKey) throw new Error("apiKey is required");
    await setStoredApiKey(registry, provider, apiKey);
    if (registry) {
      await registry.refresh();
      invalidateModelCatalogCache();
    }
    return { ok: true, data: { provider } };
  },
  remove_api_key: async (ctx, params) => {
    const { registry } = configTools(ctx);

    const provider = asString(params.provider);
    if (!provider) throw new Error("provider is required");
    await removeStoredApiKey(registry, provider);
    if (registry) {
      await registry.refresh();
      invalidateModelCatalogCache();
    }
    return { ok: true, data: { provider } };
  },
  detect_custom_provider: async (_ctx, params) => {
    const preferredRaw = asString(params.preferred) || "auto";
    const preferred =
      preferredRaw === "openai-completions" || preferredRaw === "anthropic-messages"
        ? preferredRaw
        : "auto";
    const result = await detectProviderProtocol({
      baseUrl: asString(params.baseUrl),
      apiKey: asString(params.apiKey),
      preferred,
    });
    if (result.protocol !== "unknown") {
      const protocol = result.protocol;
      result.models = result.models.map((model) => ({
        ...model,
        reasoning: defaultReasoning(model.id, protocol),
      }));
    }
    return { ok: true, data: result };
  },
  test_custom_provider: async (_ctx, params) => {
    const result = await testProviderConnectivity({
      baseUrl: asString(params.baseUrl),
      apiKey: asString(params.apiKey),
      protocol: asProviderProtocol(params.protocol),
      modelId: asString(params.modelId) || undefined,
    });
    return { ok: true, data: result };
  },
  setup_custom_model: async (ctx, params) => {
    const { registry } = configTools(ctx);
    const provider = asString(params.provider).trim();
    const modelId = asString(params.modelId).trim();
    if (!provider || !modelId) throw new Error("provider and modelId are required");
    const saved = await resolveSavedProviderProbe(registry, provider, modelId);
    if (saved.protocol !== "openai-completions") {
      throw new Error("Set up model works with OpenAI-compatible servers");
    }
    const result = await configureOneModel({
      baseUrl: saved.baseUrl,
      apiKey: saved.apiKey,
      modelId,
      server: asString(params.server) || undefined,
    });
    return { ok: true, data: result };
  },
  detect_provider_models: async (ctx, params) => {
    const { registry } = configTools(ctx);
    const provider = asString(params.provider).trim();
    const saved = await resolveSavedProviderProbe(registry, provider);
    const fetched = await fetchUpstreamModels({
      baseUrl: saved.baseUrl,
      apiKey: saved.apiKey,
      protocol: saved.protocol,
    });
    const visible = chatProbeModels(fetched.models, saved.protocol);
    const savedById = new Map(
      (saved.entry.models ?? [])
        .filter((model) => typeof model.id === "string" && model.id)
        .map((model) => [model.id, model]),
    );
    const models = visible.map((model) => ({
      id: model.id,
      ...(model.name ? { name: model.name } : {}),
      ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
      ...(model.maxTokens ? { maxTokens: model.maxTokens } : {}),
      configured: savedById.has(model.id),
    }));
    // A missing saved window is Pi's default, not a stored value that drifted.
    const mismatches = visible.flatMap((model) => {
      const configured = savedById.get(model.id);
      if (!configured || model.contextWindow === undefined) return [];
      if (typeof configured.contextWindow !== "number") return [];
      if (configured.contextWindow === model.contextWindow) return [];
      return [{ id: model.id, saved: configured.contextWindow, served: model.contextWindow }];
    });
    const server = serverFromModels(fetched.models);
    return {
      ok: true as const,
      data: { models, mismatches, ...(server ? { server } : {}) },
    };
  },
  add_provider_models: async (ctx, params) => {
    const { registry } = configTools(ctx);
    const provider = asString(params.provider).trim();
    const requested: string[] = [];
    const seen = new Set<string>();
    if (Array.isArray(params.modelIds)) {
      for (const item of params.modelIds) {
        const id = asString(item);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        requested.push(id);
      }
    }
    const saved = await resolveSavedProviderProbe(registry, provider);
    const fetched = await fetchUpstreamModels({
      baseUrl: saved.baseUrl,
      apiKey: saved.apiKey,
      protocol: saved.protocol,
    });
    const served = new Map(fetched.models.map((model) => [model.id, model]));
    const configured = new Set(
      (saved.entry.models ?? []).map((model) => model.id).filter((id): id is string => Boolean(id)),
    );
    const fresh: ProbeModel[] = [];
    for (const id of requested) {
      if (configured.has(id)) continue;
      const model = served.get(id);
      if (!model) continue;
      if (
        saved.protocol === "openai-completions" &&
        isLikelyNonChatModel(model.id, model.contextWindow)
      ) {
        continue;
      }
      fresh.push({ ...model, reasoning: defaultReasoning(model.id, saved.protocol) });
    }
    if (fresh.length === 0) {
      throw new Error(
        "No new models to add. They are missing from the server or already configured.",
      );
    }
    // Only the built model rows are kept. An empty key leaves the existing entry's auth alone.
    const built = buildModelsJsonProviderEntry({
      baseUrl: saved.baseUrl,
      protocol: saved.protocol,
      models: fresh,
      apiKey: "",
    });
    const existing = Array.isArray(saved.entry.models) ? saved.entry.models : [];
    saved.entry.models = [...existing, ...built.models];
    writeConfigFile(modelsConfigPath(), `${JSON.stringify(saved.doc, null, 2)}\n`);
    const refreshed = await refreshRegistryBestEffort(registry);
    const server = serverFromModels(fetched.models);
    return {
      ok: true as const,
      data: {
        added: built.models.map((model) => model.id),
        ...(server ? { server } : {}),
        refreshed,
      },
    };
  },
  save_custom_provider: async (ctx, params) => {
    const { registry } = configTools(ctx);

    const protocol = asProviderProtocol(params.protocol);
    const baseUrl = normalizeBaseUrl(asString(params.baseUrl));
    const providerId = resolveProviderId(
      asString(params.providerId),
      baseUrl,
      asString(params.server) || undefined,
    );
    const models = parseProbeModels(params);
    if (models.length === 0) throw new Error("Select at least one model");
    const apiKey = asString(params.apiKey).trim();
    const storeKey = params.storeKey !== false;
    const includeApiKeyInFile = params.includeApiKeyInFile === true;
    const entry = buildModelsJsonProviderEntry({
      baseUrl,
      protocol,
      models,
      apiKey,
      includeApiKeyInFile,
    });
    const merged = mergeProviderIntoModelsJson(readModelsJson(), providerId, entry);
    writeConfigFile(modelsConfigPath(), `${JSON.stringify(merged, null, 2)}\n`);
    let keyStored = false;
    if (storeKey && apiKey) {
      await setStoredApiKey(registry, providerId, apiKey);
      keyStored = true;
    }
    const refreshed = await refreshRegistryBestEffort(registry);
    return {
      ok: true,
      data: {
        providerId,
        baseUrl,
        protocol,
        modelCount: models.length,
        keyStored,
        refreshed,
        path: modelsConfigPath(),
      },
    };
  },
} satisfies BridgeHandlers;
