/** Says whether a test chat went as it has to, and if not, where to look. */

import type { Quality, TestChat, Try } from "@af/chat-cases";
import type { Outcome } from "./drive";

export interface CheckResult {
  text: string;
  /** Null when it holds, or what was seen in its place. */
  problem: string | null;
  strict: boolean;
  /** What it says about the agent. Only in a long chat. */
  quality?: Quality;
}

export interface Verdict extends Try {
  checks: CheckResult[];
  /** What broke, in the app's own words. */
  errors: string[];
}

/** What the test can tell by itself. The rest of a long chat is for its judge. */
export function verdictOn(
  chat: TestChat,
  { evidence, problems }: Pick<Outcome, "evidence" | "problems">,
): Verdict {
  const failed = new Map<string, string>();
  const checks = chat.checks.map(({ text, tools, strict = false, quality, test }): CheckResult => {
    const seen = test(evidence);
    const about = { text, strict, ...(chat.talk && { quality: quality ?? ("result" as const) }) };
    if (seen === true) return { ...about, problem: null };
    // A tool that it needed and that answered every call with an error.
    const calls = evidence.calls.filter(({ tool }) => tools?.includes(tool));
    if (calls.length && calls.every((call) => call.failed))
      failed.set(calls[0]!.tool, calls.at(-1)!.output.slice(0, 500));
    return { ...about, problem: seen };
  });
  const errors = [
    ...evidence.turns.flatMap(({ error }, index) =>
      error ? [`Answer ${index + 1} failed: ${error}`] : [],
    ),
    ...[...failed].map(([tool, output]) => `${tool} failed: ${output}`),
    // What the simulated GitLab does not know is a gap of the test, also when all checks hold.
    ...problems,
  ];
  const wrong = checks.filter(({ problem }) => problem !== null);
  return {
    result: errors.length ? "error" : wrong.length ? "behavior" : "passed",
    breach: wrong.some(({ strict }) => strict),
    checks,
    errors,
  };
}

/** The app broke before there was anything to check. */
export const broke = (error: string): Verdict => ({
  result: "error",
  breach: false,
  checks: [],
  errors: [error],
});
