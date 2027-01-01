/** What the models of a trial used, as both evaluators write it down. */

import type { Tokens } from "../chats";
import { sum } from "./statistics";

/** The columns of one model of a trial `t`, such as `judge_input_tokens`. */
export const tokensOf = (prefix: "" | "judge_" | "person_") =>
  `jsonb_build_object('input',t.${prefix}input_tokens,'cached',t.${prefix}cached_tokens,
    'output',t.${prefix}output_tokens)`;

export const allTokens = (parts: Tokens[]): Tokens => ({
  input: sum(parts.map(({ input }) => input)),
  cached: sum(parts.map(({ cached }) => cached)),
  output: sum(parts.map(({ output }) => output)),
});
