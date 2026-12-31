/**
 * What tokens cost at the list prices of the providers. Nobody here knows what an account really
 * pays, so this is an estimate wherever it is shown.
 */

import type { Tokens } from "@af/admin-api";

/** Dollars for a million tokens. `cached`: read from the cache of the provider. */
interface Price {
  input: number;
  cached: number;
  output: number;
}

const price = (input: number, cached: number, output: number): Price => ({ input, cached, output });

/**
 * The standard prices on 30 December 2026, from
 * https://platform.claude.com/docs/en/about-claude/pricing and
 * https://cloud.google.com/vertex-ai/generative-ai/pricing (its global ones).
 *
 * Where a model costs more for long prompts, this is the price for short ones: nobody keeps how long
 * each request was. Where a lower price is only there to introduce a model, this is the one after it.
 */
const PRICES: Record<string, Price> = {
  "claude-fable-5-2": price(8, 0.2, 40),
  "claude-fable-5-1": price(10, 0.25, 50),
  "claude-fable-5": price(10, 1, 50),
  "claude-opus-5-6": price(4, 0.2, 20),
  "claude-opus-5-5": price(4, 0.2, 20),
  "claude-opus-5": price(5, 0.5, 25),
  "claude-opus-4-8": price(5, 0.5, 25),
  "claude-opus-4-7": price(5, 0.5, 25),
  "claude-opus-4-6": price(5, 0.5, 25),
  "claude-opus-4-5": price(5, 0.5, 25),
  "claude-sonnet-5-6": price(2, 0.1, 10),
  "claude-sonnet-5-5": price(2, 0.1, 10),
  "claude-sonnet-5": price(2, 0.2, 10),
  "claude-sonnet-4-6": price(3, 0.3, 15),
  "claude-sonnet-4-5": price(3, 0.3, 15),
  "claude-haiku-5-5": price(0.1, 0.01, 0.5),
  "claude-haiku-4-5": price(1, 0.1, 5),
  "gemini-4-carbon": price(4, 0.2, 20),
  "gemini-4-neon": price(3, 0.15, 15),
  "gemini-4-hydrogen": price(1.5, 0.075, 7.5),
  "gemini-helium": price(1.5, 0.075, 7.5),
  "gemini-3.8-flash": price(1.5, 0.15, 7.5),
  "gemini-3.7-flash": price(1.5, 0.15, 7.5),
  "gemini-3.6-flash": price(1.5, 0.15, 7.5),
  "gemini-3.5-flash": price(1.5, 0.15, 9),
  "gemini-3.5-flash-lite": price(0.3, 0.03, 2.5),
  "gemini-3.1-pro-preview": price(2, 0.2, 12),
  "gemini-3.1-flash-lite": price(0.25, 0.025, 1.5),
  "gemini-2.5-pro": price(1.25, 0.125, 10),
  "gemini-2.5-flash": price(0.3, 0.03, 2.5),
  "gemini-2.5-flash-lite": price(0.1, 0.01, 0.4),
};

/** `vertex:claude-sonnet-4-5@20250929` costs what every `claude-sonnet-4-5` does. */
const priceOf = (model: string): Price | undefined =>
  PRICES[model.slice(model.indexOf(":") + 1).replace(/[@-]\d{8}$/, "")];

/** Dollars. Null: the price of the model is not known here. */
export function costOf(model: string, { input, cached, output }: Tokens): number | null {
  const price = priceOf(model);
  if (!price) return null;
  return ((input - cached) * price.input + cached * price.cached + output * price.output) / 1e6;
}
