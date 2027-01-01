/** Who used which tokens, and how many a new evaluation will take. */

import type { ChatEvaluation, ChatSetup, ChatUse, Tokens } from "@af/admin-api";
import type { Json } from "../api";

export interface ChatPart {
  label: string;
  model: string;
  tokens: Tokens;
}
/** Who used which tokens, for what they cost. Whoever had no part is left out. */
export const costParts = (
  { model, person, judge }: Pick<ChatEvaluation, "model" | "person" | "judge">,
  use: ChatUse,
): ChatPart[] =>
  (
    [
      ["Agent", model, use.agent],
      ["Person", person, use.person],
      ["Judge", judge, use.judge],
    ] as const
  ).flatMap(([label, model, tokens]) => (model ? [{ label, model, tokens }] : []));
export const usedBy = ({ agent, person, judge }: ChatUse): number =>
  [agent, person, judge].reduce((sum, { input, output }) => sum + input + output, 0);

const NOTHING: Tokens = { input: 0, cached: 0, output: 0 };
const summed = (all: Tokens[], times: number): Tokens =>
  all.reduce(
    (sum, { input, cached, output }) => ({
      input: sum.input + times * input,
      cached: sum.cached + times * cached,
      output: sum.output + times * output,
    }),
    NOTHING,
  );
/**
 * What an evaluation will take, from what the same test chats took the last times, whichever model it
 * was. `unknown`: test chats that nobody has held yet.
 */
export function chatEstimate(
  tests: Pick<Json<ChatSetup>["tests"][number], "use">[],
  tries: number,
): { use: ChatUse; unknown: number } {
  const uses = tests.flatMap(({ use }) => use ?? []);
  const of = (role: keyof ChatUse) =>
    summed(
      uses.map((use) => use[role]),
      tries,
    );
  return {
    use: { agent: of("agent"), person: of("person"), judge: of("judge") },
    unknown: tests.length - uses.length,
  };
}
