/** What the requests to a model came to, where the one who sends them only hears that they failed. */

import type { LanguageModel, ModelUsage } from "@af/core";
import { APICallError, wrapLanguageModel, type LanguageModelMiddleware } from "ai";

/**
 * Why a provider did not answer. `limit`: the account has used up what it may. `key`: it does not
 * let this account in. `unknown_model`: it has no model of this name for it. `busy`: too much is
 * asked of it right now. `rejected`: it does not take the request. `unreachable`: no answer came.
 */
export type ModelFailure = "limit" | "key" | "unknown_model" | "busy" | "rejected" | "unreachable";

export interface WatchedModel {
  model: LanguageModel;
  /** The IDs of the models that answered. A provider can let another one take over. */
  served: Set<string>;
  /** All tokens, those of requests that led to nothing included. */
  usage: ModelUsage;
  /**
   * Why the last request failed. Null once a later one went well. A provider's own words can hold
   * parts of the request.
   */
  failure: ModelFailure | null;
  /** Milliseconds that went to requests which failed or got no answer. */
  lost: number;
}

/** Providers say this with one code or another. It does not end by trying again. */
const USED_UP = /usage limits?\b|credit balance|spend(?:ing)? limit|per_?day/i;

export function modelFailure(error: unknown): ModelFailure {
  if (!APICallError.isInstance(error) || !error.statusCode) return "unreachable";
  const { statusCode: status, message, responseBody = "" } = error;
  if (USED_UP.test(message) || USED_UP.test(responseBody)) return "limit";
  // Gemini also speaks of billing when too much was asked within a minute, which passes.
  if (status !== 429 && /billing/i.test(message)) return "limit";
  if (status === 401 || status === 403) return "key";
  if (status === 404) return "unknown_model";
  if (status === 429 || status === 529) return "busy";
  return status < 500 ? "rejected" : "unreachable";
}

export function watchModel(model: LanguageModel): WatchedModel {
  const seen: Omit<WatchedModel, "model"> = {
    served: new Set(),
    usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
    failure: null,
    lost: 0,
  };
  let failures = 0;
  const middleware: LanguageModelMiddleware = {
    specificationVersion: "v4",
    async wrapStream({ doStream }) {
      const started = Date.now();
      const before = failures;
      const failed = (error: unknown) => {
        failures++;
        seen.failure = modelFailure(error);
        seen.lost += Date.now() - started;
      };
      let result: Awaited<ReturnType<typeof doStream>>;
      try {
        result = await doStream();
      } catch (error) {
        failed(error);
        throw error;
      }
      return {
        ...result,
        stream: result.stream.pipeThrough(
          new TransformStream({
            transform(part, controller) {
              if (part.type === "response-metadata" && part.modelId) seen.served.add(part.modelId);
              if (part.type === "error") failed(part.error);
              if (part.type === "finish") {
                const { inputTokens, outputTokens } = part.usage;
                seen.usage.inputTokens += inputTokens.total ?? 0;
                seen.usage.cachedInputTokens += inputTokens.cacheRead ?? 0;
                seen.usage.outputTokens += outputTokens.total ?? 0;
                // Of two at once, one that goes well says nothing about the other's failure.
                if (failures === before) seen.failure = null;
              }
              controller.enqueue(part);
            },
          }),
        ),
      };
    },
  };
  return Object.assign(seen, {
    model: wrapLanguageModel({
      // A name alone would go to a provider that nobody configured here.
      model: model as Exclude<LanguageModel, string>,
      middleware,
    }),
  });
}
