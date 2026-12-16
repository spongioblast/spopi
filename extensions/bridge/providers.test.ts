// ABOUTME: API key and custom provider handlers.
// ABOUTME: Each operation is called on its handler with a temporary Pi agent directory.
// @vitest-environment node

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConfigContext, SpopiConfigResult } from "./paths";
import type { BridgeHandler } from "./types";

vi.mock("@earendil-works/pi-coding-agent", () => ({
  createAgentSession: vi.fn(),
  ModelRuntime: { create: vi.fn() },
  SessionManager: { inMemory: vi.fn(), listAll: vi.fn(), open: vi.fn() },
  getAgentDir: () =>
    process.env.PI_CODING_AGENT_DIR?.trim() || join(process.env.HOME || "", ".pi", "agent"),
  SettingsManager: { create: vi.fn() },
}));
vi.mock("./session-title", () => ({
  generateTitleForSession: vi.fn().mockResolvedValue("Generated title"),
}));
const tempHomes: string[] = [];

async function loadConfigWithTempHome() {
  const home = mkdtempSync(join(tmpdir(), "spopi-handler-"));
  tempHomes.push(home);
  vi.resetModules();
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.PI_CODING_AGENT_DIR = join(home, ".pi", "agent");
  process.env.APPDATA = join(home, "AppData", "Roaming");
  const { handlers } = await import("./providers.ts");
  async function handleSpopiConfig(
    op: string,
    params: unknown,
    ctx: unknown,
  ): Promise<SpopiConfigResult> {
    try {
      const table = handlers as Record<string, BridgeHandler>;
      const handler = table[op];
      if (!handler) return { ok: false, error: `Unknown configuration operation: ${op}` };
      return await handler((ctx ?? {}) as ConfigContext, (params ?? {}) as Record<string, unknown>);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, error: message };
    }
  }
  return { home, handleSpopiConfig, handlers };
}

function writeModels(home: string, doc: unknown) {
  const dir = join(home, ".pi", "agent");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "models.json"), `${JSON.stringify(doc, null, 2)}\n`);
}

function stubModelsFetch(payload: unknown) {
  const fetchImpl = vi.fn(async (url: string) => {
    if (String(url).includes("/v1/models")) {
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("{}", { status: 404 });
  });
  const original = globalThis.fetch;
  globalThis.fetch = fetchImpl as unknown as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  for (const home of tempHomes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

describe("spopi config auth operations", () => {
  it("stores and removes API keys without requiring registry authStorage", async () => {
    vi.stubEnv("HOME", "");
    const { home, handleSpopiConfig } = await loadConfigWithTempHome();
    const authPath = join(home, ".pi", "agent", "auth.json");

    await expect(
      handleSpopiConfig("set_api_key", { provider: "openai", apiKey: "sk-test" }, {}),
    ).resolves.toEqual({ ok: true, data: { provider: "openai" } });

    expect(JSON.parse(readFileSync(authPath, "utf8"))).toEqual({
      openai: { type: "api_key", key: "sk-test" },
    });

    await expect(handleSpopiConfig("remove_api_key", { provider: "openai" }, {})).resolves.toEqual({
      ok: true,
      data: { provider: "openai" },
    });

    expect(existsSync(authPath)).toBe(true);
    expect(JSON.parse(readFileSync(authPath, "utf8"))).toEqual({});
  });

  it("updates the active registry credential store before refreshing", async () => {
    const { handleSpopiConfig } = await loadConfigWithTempHome();
    const credentials = {
      modify: vi.fn(
        async (_provider: string, _mutate: (store: unknown) => Promise<unknown>) => undefined,
      ),
      delete: vi.fn(async (_provider: string) => undefined),
    };
    const registry = {
      runtime: { credentials },
      refresh: vi.fn(async () => undefined),
    };

    await expect(
      handleSpopiConfig(
        "set_api_key",
        { provider: "anthropic", apiKey: "sk-ant-test" },
        {
          modelRegistry: registry as never,
        },
      ),
    ).resolves.toEqual({ ok: true, data: { provider: "anthropic" } });

    expect(credentials.modify).toHaveBeenCalledWith("anthropic", expect.any(Function));
    const [, applyMutation] = credentials.modify.mock.calls[0] ?? [];
    expect(applyMutation).toBeTypeOf("function");
    await expect(applyMutation?.(undefined)).resolves.toEqual({
      type: "api_key",
      key: "sk-ant-test",
    });
    expect(registry.refresh).toHaveBeenCalledTimes(1);

    await expect(
      handleSpopiConfig(
        "remove_api_key",
        { provider: "anthropic" },
        {
          modelRegistry: registry as never,
        },
      ),
    ).resolves.toEqual({ ok: true, data: { provider: "anthropic" } });

    expect(credentials.delete).toHaveBeenCalledWith("anthropic");
    expect(registry.refresh).toHaveBeenCalledTimes(2);
  });
});

describe("spopi config custom provider operations", () => {
  it("saves a relay provider into models.json and stores the API key", async () => {
    const { home, handleSpopiConfig } = await loadConfigWithTempHome();
    const credentials = {
      modify: vi.fn(async () => undefined),
      delete: vi.fn(async () => undefined),
    };
    const registry = {
      runtime: { credentials },
      refresh: vi.fn(async () => undefined),
      // Remaining CatalogRegistry surface is irrelevant to this operation but
      // must be present for the type.
      getAll: vi.fn(() => []),
      getAvailable: vi.fn(async () => []),
      getProviderAuthStatus: vi.fn(() => ({ configured: false, source: "none", label: "" })),
      getProviderDisplayName: vi.fn((provider: string) => provider),
    };

    const result = await handleSpopiConfig(
      "save_custom_provider",
      {
        providerId: "My Relay",
        baseUrl: "https://relay.example.com/v1",
        apiKey: "sk-test",
        protocol: "openai-completions",
        models: [{ id: "gpt-4o-mini", contextWindow: 32768, maxTokens: 4096 }],
      },
      { modelRegistry: registry as never },
    );

    expect(result).toMatchObject({
      ok: true,
      data: {
        providerId: "my-relay",
        protocol: "openai-completions",
        modelCount: 1,
        keyStored: true,
      },
    });
    const saved = JSON.parse(readFileSync(join(home, ".pi", "agent", "models.json"), "utf8"));
    expect(saved.providers["my-relay"]).toMatchObject({
      baseUrl: "https://relay.example.com/v1",
      api: "openai-completions",
      models: [
        expect.objectContaining({ id: "gpt-4o-mini", contextWindow: 32768, maxTokens: 4096 }),
      ],
    });
    expect(saved.providers["my-relay"].apiKey).toBeUndefined();
    expect(credentials.modify).toHaveBeenCalledWith("my-relay", expect.any(Function));
  });

  it("detects an OpenAI-compatible relay", async () => {
    const { handleSpopiConfig } = await loadConfigWithTempHome();
    const fetchImpl = vi.fn(async (url: string) => {
      if (String(url).includes("/v1/models")) {
        return new Response(
          JSON.stringify({
            object: "list",
            data: [{ id: "gpt-4o-mini", context_window: 32768 }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as unknown as typeof fetch;
    try {
      const result = await handleSpopiConfig(
        "detect_custom_provider",
        { baseUrl: "https://relay.example.com/v1", apiKey: "sk-test" },
        {},
      );
      expect(result.ok).toBe(true);
      expect(result).toMatchObject({
        data: {
          protocol: "openai-completions",
          models: [expect.objectContaining({ id: "gpt-4o-mini" })],
        },
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("detects configured models and a context window that drifted", async () => {
    const { home, handleSpopiConfig } = await loadConfigWithTempHome();
    writeModels(home, {
      providers: {
        local: {
          baseUrl: "http://127.0.0.1:8000/v1",
          api: "openai-completions",
          apiKey: "none",
          models: [
            { id: "deepseek-x", contextWindow: 409600, maxTokens: 8192 },
            { id: "same-model", contextWindow: 131072 },
          ],
        },
      },
    });
    const restore = stubModelsFetch({
      object: "list",
      data: [
        { id: "deepseek-x", max_model_len: 524288, owned_by: "vllm" },
        { id: "same-model", context_window: 131072, owned_by: "vllm" },
        { id: "qwen-next", context_window: 131072, owned_by: "vllm" },
        { id: "whisper-large", max_model_len: 448, owned_by: "vllm" },
      ],
    });
    try {
      const result = await handleSpopiConfig("detect_provider_models", { provider: "local" }, {});
      expect(result).toMatchObject({
        ok: true,
        data: {
          server: "vllm",
          models: [
            { id: "deepseek-x", contextWindow: 524288, configured: true },
            { id: "same-model", contextWindow: 131072, configured: true },
            { id: "qwen-next", contextWindow: 131072, configured: false },
          ],
          mismatches: [{ id: "deepseek-x", saved: 409600, served: 524288 }],
        },
      });
      const ids = (result as { data?: { models?: Array<{ id: string }> } }).data?.models?.map(
        (model) => model.id,
      );
      expect(ids).not.toContain("whisper-large");
    } finally {
      restore();
    }
  });

  it("appends newly served models and leaves the saved provider entry alone", async () => {
    const { home, handleSpopiConfig } = await loadConfigWithTempHome();
    const existingModel = {
      id: "deepseek-x",
      name: "DeepSeek",
      contextWindow: 409600,
      maxTokens: 8192,
      reasoning: true,
    };
    writeModels(home, {
      providers: {
        local: {
          baseUrl: "http://127.0.0.1:8000/v1",
          api: "openai-completions",
          apiKey: "none",
          authHeader: true,
          compat: { supportsDeveloperRole: false },
          models: [existingModel],
        },
        other: { baseUrl: "http://other.example/v1", models: [{ id: "keep" }] },
      },
    });
    const registry = {
      runtime: { credentials: { modify: vi.fn(), delete: vi.fn() } },
      refresh: vi.fn(async () => undefined),
      getAll: vi.fn(() => []),
      getAvailable: vi.fn(async () => []),
      getProviderAuthStatus: vi.fn(() => ({ configured: false, source: "none", label: "" })),
      getProviderDisplayName: vi.fn((provider: string) => provider),
    };
    const restore = stubModelsFetch({
      object: "list",
      data: [
        { id: "deepseek-x", max_model_len: 524288, owned_by: "vllm" },
        { id: "qwen-next", context_window: 131072, max_tokens: 4096, owned_by: "vllm" },
      ],
    });
    try {
      const result = await handleSpopiConfig(
        "add_provider_models",
        { provider: "local", modelIds: ["qwen-next", "deepseek-x", "missing"] },
        { modelRegistry: registry as never },
      );
      expect(result).toMatchObject({
        ok: true,
        data: { added: ["qwen-next"], server: "vllm", refreshed: true },
      });
      const saved = JSON.parse(readFileSync(join(home, ".pi", "agent", "models.json"), "utf8"));
      expect(saved.providers.local).toMatchObject({
        baseUrl: "http://127.0.0.1:8000/v1",
        api: "openai-completions",
        apiKey: "none",
        authHeader: true,
        compat: { supportsDeveloperRole: false },
      });
      expect(saved.providers.local.models[0]).toEqual(existingModel);
      expect(saved.providers.local.models[1]).toMatchObject({
        id: "qwen-next",
        contextWindow: 131072,
        maxTokens: 4096,
      });
      expect(saved.providers.local.models).toHaveLength(2);
      expect(saved.providers.other).toEqual({
        baseUrl: "http://other.example/v1",
        models: [{ id: "keep" }],
      });
      expect(registry.refresh).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it("rejects adding models that are unknown or already configured", async () => {
    const { home, handleSpopiConfig } = await loadConfigWithTempHome();
    writeModels(home, {
      providers: {
        local: {
          baseUrl: "http://127.0.0.1:8000/v1",
          api: "openai-completions",
          apiKey: "none",
          models: [{ id: "deepseek-x", contextWindow: 409600 }],
        },
      },
    });
    const before = readFileSync(join(home, ".pi", "agent", "models.json"), "utf8");
    const restore = stubModelsFetch({
      object: "list",
      data: [{ id: "deepseek-x", max_model_len: 524288 }],
    });
    try {
      const result = await handleSpopiConfig(
        "add_provider_models",
        { provider: "local", modelIds: ["deepseek-x", "missing"] },
        {},
      );
      expect(result.ok).toBe(false);
      expect(result).toMatchObject({
        error: expect.stringMatching(/No new models to add/),
      });
      expect(readFileSync(join(home, ".pi", "agent", "models.json"), "utf8")).toBe(before);
    } finally {
      restore();
    }
  });

  it("rejects a custom-provider test that has no protocol", async () => {
    const { handleSpopiConfig } = await loadConfigWithTempHome();
    const error = {
      ok: false,
      error: "protocol must be openai-completions or anthropic-messages",
    };
    await expect(handleSpopiConfig("test_custom_provider", {}, {})).resolves.toEqual(error);
  });
});
