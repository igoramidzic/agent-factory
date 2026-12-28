/**
 * Model names to AI SDK language models.
 *
 * A configured name is `provider:model`, e.g. `anthropic:claude-opus-5-5`.
 * A name without a prefix belongs to `AF_MODEL_PROVIDER`.
 *
 * Providers are created on first use, so a key is needed only for a provider some
 * model name actually points at. Adding a provider is one entry in `factories`
 * and one `@ai-sdk/*` package; the agent loop does not change.
 */

import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createVertex } from "@ai-sdk/google-vertex";
import { createVertexAnthropic } from "@ai-sdk/google-vertex/anthropic";
import { isTracing, type Env, type LanguageModel, type ModelRegistry } from "@af/core";
import { defaultSettingsMiddleware, wrapLanguageModel } from "ai";
import { tracedModel } from "./traced";

type ModelFactory = (modelId: string) => LanguageModel;

/** The settings that name a provider's account. */
export type ModelSettings = Pick<
  Env,
  | "AF_MODEL_PROVIDER"
  | "ANTHROPIC_API_KEY"
  | "GOOGLE_GENERATIVE_AI_API_KEY"
  | "GOOGLE_VERTEX_PROJECT"
  | "GOOGLE_VERTEX_LOCATION"
>;

export function requireKey(key: string | undefined, provider: string, variable: string): string {
  if (!key) throw new Error(`Model provider "${provider}" needs ${variable}.`);
  return key;
}

export interface ModelRegistryOptions {
  /** Replaces the HTTP client of every provider; for tests. */
  fetch?: typeof globalThis.fetch;
}

function factories(
  env: ModelSettings,
  options: ModelRegistryOptions,
): Record<string, () => ModelFactory> {
  const http = options.fetch ? { fetch: options.fetch } : {};
  return {
    anthropic: () => {
      const provider = createAnthropic({
        apiKey: requireKey(env.ANTHROPIC_API_KEY, "anthropic", "ANTHROPIC_API_KEY"),
        ...http,
      });
      const middleware = defaultSettingsMiddleware({
        settings: {
          maxOutputTokens: 32_000,
          providerOptions: {
            anthropic: { cacheControl: { type: "ephemeral" }, fallbacks: "default" },
          },
        },
      });
      return (modelId) => wrapLanguageModel({ model: provider(modelId), middleware });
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
      const settings = {
        project: requireKey(env.GOOGLE_VERTEX_PROJECT, "vertex", "GOOGLE_VERTEX_PROJECT"),
        location: env.GOOGLE_VERTEX_LOCATION,
        ...http,
      };
      const google = createVertex(settings);
      const anthropic = createVertexAnthropic(settings);
      return (modelId) => {
        if (!modelId.startsWith("claude-")) return google(modelId);
        return wrapLanguageModel({
          model: anthropic(modelId),
          middleware: {
            specificationVersion: "v4",
            // Vertex Claude ignores strict tools. Pi still validates every call locally.
            transformParams: async ({ params }) => ({
              ...params,
              tools: params.tools?.map((tool) =>
                tool.type === "function" ? { ...tool, strict: undefined } : tool,
              ),
            }),
          },
        });
      };
    },
  };
}

/** `provider:model` split at the first colon; a bare name gets the default provider. */
export function parseModelName(name: string, defaultProvider: string): [string, string] {
  const colon = name.indexOf(":");
  if (colon < 0) return [defaultProvider, name];
  return [name.slice(0, colon), name.slice(colon + 1)];
}

export function createModelRegistry(
  env: ModelSettings,
  options: ModelRegistryOptions = {},
): ModelRegistry {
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
      const model = factory(modelId);
      return isTracing() ? tracedModel(model) : model;
    },
  };
}
