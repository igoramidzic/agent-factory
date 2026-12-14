/**
 * Model names to AI SDK language models.
 *
 * A configured name is `provider:model`, for example `anthropic:claude-opus-5-5`,
 * `google:gemini-3-pro`, `vertex:gemini-3-pro` or `openai:gpt-5.2`. A name without a prefix belongs to
 * `AF_MODEL_PROVIDER`, so existing settings such as `claude-opus-5-5` keep working.
 *
 * Providers are created on first use, so a key is needed only for a provider some
 * model name actually points at. Adding a provider is one entry in `factories`
 * and one `@ai-sdk/*` package; the agent loop does not change.
 */

import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createVertex } from "@ai-sdk/google-vertex";
import { createOpenAI } from "@ai-sdk/openai";
import type { Env, LanguageModel, ModelRegistry } from "@af/core";
import { defaultSettingsMiddleware, wrapLanguageModel } from "ai";

type ModelFactory = (modelId: string) => LanguageModel;

function requireKey(key: string | undefined, provider: string, variable: string): string {
  if (!key) throw new Error(`Model provider "${provider}" needs ${variable}.`);
  return key;
}

/** The settings the factory always wants from Anthropic. */
const anthropicDefaults = defaultSettingsMiddleware({
  settings: {
    maxOutputTokens: 32_000,
    providerOptions: {
      anthropic: {
        // Automatic prompt caching. The loop's history only ever grows at the
        // end, which is the prefix-stable shape caching needs.
        cacheControl: { type: "ephemeral" },
        // When a safety classifier declines a turn, the API re-runs it on its
        // recommended fallback model instead of failing the task. The served
        // model is reported per run and recorded with each review round.
        fallbacks: "default",
      },
    },
  },
});

export interface ModelRegistryOptions {
  /** Replaces the HTTP client of every provider; for tests. */
  fetch?: typeof globalThis.fetch;
}

function factories(env: Env, options: ModelRegistryOptions): Record<string, () => ModelFactory> {
  const http = options.fetch ? { fetch: options.fetch } : {};
  return {
    anthropic: () => {
      const provider = createAnthropic({
        apiKey: requireKey(env.ANTHROPIC_API_KEY, "anthropic", "ANTHROPIC_API_KEY"),
        ...http,
      });
      return (modelId) =>
        wrapLanguageModel({ model: provider(modelId), middleware: anthropicDefaults });
    },
    google: () => {
      const provider = createGoogle({
        apiKey: requireKey(
          env.GOOGLE_GENERATIVE_AI_API_KEY,
          "google",
          "GOOGLE_GENERATIVE_AI_API_KEY",
        ),
        ...http,
      });
      return (modelId) => provider(modelId);
    },
    vertex: () => {
      const provider = createVertex({
        project: requireKey(env.GOOGLE_VERTEX_PROJECT, "vertex", "GOOGLE_VERTEX_PROJECT"),
        location: env.GOOGLE_VERTEX_LOCATION,
        ...http,
      });
      return (modelId) => provider(modelId);
    },
    openai: () => {
      const provider = createOpenAI({
        apiKey: requireKey(env.OPENAI_API_KEY, "openai", "OPENAI_API_KEY"),
        ...http,
      });
      return (modelId) => provider(modelId);
    },
  };
}

/** `provider:model` split at the first colon; a bare name gets the default provider. */
export function parseModelName(name: string, defaultProvider: string): [string, string] {
  const colon = name.indexOf(":");
  if (colon < 0) return [defaultProvider, name];
  return [name.slice(0, colon), name.slice(colon + 1)];
}

export function createModelRegistry(env: Env, options: ModelRegistryOptions = {}): ModelRegistry {
  const known = factories(env, options);
  const created = new Map<string, ModelFactory>();
  return {
    languageModel(name) {
      const [providerId, modelId] = parseModelName(name, env.AF_MODEL_PROVIDER);
      let factory = created.get(providerId);
      if (!factory) {
        const make = known[providerId];
        if (!make) {
          throw new Error(
            `Unknown model provider "${providerId}" in model name "${name}". Known: ${Object.keys(known).join(", ")}.`,
          );
        }
        factory = make();
        created.set(providerId, factory);
      }
      if (!modelId) throw new Error(`Model name "${name}" has no model after the provider.`);
      return factory(modelId);
    },
  };
}
