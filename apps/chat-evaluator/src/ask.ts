/** Asks a model for one thing, which it hands in with a tool. The person and the judge work like this. */

import type { Effort, LanguageModel } from "@af/core";
import { streamText, tool } from "ai";
import type { z } from "zod";

/** How often it hears what is wrong with its result before nothing comes of it. */
const CORRECTIONS = 2;
/** One request may take this long, with what the model thinks. */
const REQUEST_MS = 5 * 60_000;

export interface Question<Input> {
  instructions: string;
  /** Begins with what several questions share, so that a provider does not read it anew each time. */
  prompt: string;
  hand: { name: string; description: string; schema: z.ZodType<Input> };
  effort: Effort;
  /** What is wrong with a result, for the model to read. */
  problemsIn?: (input: Input) => string[];
  /** What can still be used of its last result, when it does not get it right. */
  salvage?: (input: Input) => Input | null;
}

const asError = (thrown: unknown) =>
  thrown instanceof Error ? thrown : new Error("The model failed", { cause: thrown });

/** Null when the model hands in nothing that can be used, however often it is told what is wrong. */
export async function ask<Input>(
  { model, signal }: { model: LanguageModel; signal: AbortSignal },
  { instructions, prompt, hand, effort, problemsIn = () => [], salvage }: Question<Input>,
): Promise<Input | null> {
  let problems: string[] = [];
  let last: Input | undefined;
  for (let attempt = 0; attempt <= CORRECTIONS; attempt++) {
    let failure: Error | undefined;
    const result = streamText({
      model,
      instructions,
      prompt: problems.length
        ? `${prompt}\n\nYour last result was not accepted. Correct this and call ${hand.name} again.\n${problems.join("\n")}`
        : prompt,
      tools: { [hand.name]: tool({ description: hand.description, inputSchema: hand.schema }) },
      reasoning: effort,
      maxOutputTokens: 16_384,
      maxRetries: 3,
      abortSignal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]),
      onError: ({ error }) => void (failure = asError(error)),
    });
    const calls = await Promise.resolve(result.toolCalls).catch((error: unknown) => {
      throw failure ?? asError(error);
    });
    if (failure) throw failure;
    const parsed = hand.schema.safeParse(calls[0]?.input);
    if (!calls.length) problems = [`You did not call ${hand.name}.`];
    else if (!parsed.success) problems = [parsed.error.message];
    else {
      last = parsed.data;
      problems = problemsIn(last);
      if (!problems.length) return last;
    }
  }
  return (last !== undefined && salvage?.(last)) || null;
}
