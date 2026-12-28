/** A small test case, and models that play their part in a trial of it. */

import { ScriptedModel, type ScriptedRequest, type ScriptedTurn } from "@af/core/testing";
import { caseOf, parseHeader, type ReviewCase } from "@af/review-cases";

const before = {
  "README.md": "# Shop\n",
  "src/pay.ts": "export function pay(amount) {\n  if (amount <= 0) return;\n  charge(amount);\n}\n",
  "src/log.ts": "export const log = console.log;\n",
};
const after = {
  ...before,
  "src/pay.ts":
    "export function pay(amount) {\n  if (amount < 0) return;\n  retry(() => charge(amount));\n}\n",
};
const header = {
  title: "Retry charges",
  author: "sam",
  branch: "retries",
  description: "Charges sometimes time out.",
  bugs: [
    {
      id: "zero-is-charged",
      severity: "high",
      kind: "logic",
      reach: "change",
      title: "A payment of zero is charged",
      problem: "The guard lets zero pass.",
      places: [{ path: "src/pay.ts", code: "if (amount < 0)" }],
      right: [{ title: "pay(0) reaches the provider", problem: "Zero passes the guard." }],
      wrong: [{ title: "Negative amounts pass", problem: "They do.", because: "They return." }],
    },
    {
      id: "charged-twice",
      severity: "medium",
      kind: "errors",
      reach: "repository",
      title: "A retry charges twice",
      problem: "No key tells the provider that it is the same charge.",
      places: [{ path: "src/pay.ts", code: "retry(" }],
      right: [{ title: "Retries charge again", problem: "There is no idempotency key." }],
      wrong: [{ title: "retry is not defined", problem: "It is not.", because: "It is a global." }],
    },
  ],
  known: [
    {
      verdict: "wrong",
      claim: "The retry never ends",
      because: "It ends after three.",
      places: [{ path: "src/pay.ts", code: "retry(" }],
      examples: [{ title: "An endless retry", problem: "Nothing stops it." }],
    },
  ],
};

export const CASE: ReviewCase = caseOf(
  { id: "shop", name: "Shop", language: "TypeScript", about: "Takes payments." },
  "retries",
  { header: parseHeader(header), before, after },
);
/** The same change without anything that is known about it. */
export const CLEAN: ReviewCase = {
  ...CASE,
  id: "shop/clean",
  bugs: [],
  known: [],
  labelled: [],
};

/** A finding, as a reviewer hands it in. */
export const finding = (title: string, changes: object = {}) => ({
  path: "src/pay.ts",
  side: "new",
  line: 2,
  severity: "high",
  title,
  problem: `${title}.`,
  fix: "Fix it.",
  replacement: null,
  ...changes,
});

type Answer = "right" | "wrong" | "open";
export interface Script {
  /** What a model finds. */
  review?: (model: string) => ReturnType<typeof finding>[];
  /** The labels that a finding with this title reports. */
  match?: (title: string) => string[];
  /** What the two looks at a finding say. */
  check?: (title: string, aim: "follow" | "refute") => Answer;
}

/** The findings that a judge was given. */
export function given(request: ScriptedRequest): { label: string; title: string }[] {
  const texts = request.messages.flatMap(({ role, content }) =>
    role === "user" ? content.flatMap((part) => (part.type === "text" ? [part.text] : [])) : [],
  );
  const list = /\[\{"label":"F\d+".*\}\]/.exec(texts.join("\n"))?.[0];
  return JSON.parse(list ?? "[]") as { label: string; title: string }[];
}

/** Plays every part of a trial, whichever model is asked. */
export function players({
  review = () => [],
  match = () => [],
  check = () => "wrong",
}: Script = {}): ScriptedModel {
  return new ScriptedModel((_run, request): ScriptedTurn[] => {
    const tool = request.tools.at(-1)!.name;
    const findings = given(request);
    const because = "src/pay.ts:2";
    const inputs: Record<string, () => object> = {
      submit_review: () => ({
        overview: "Retries charges.",
        earlier: [],
        findings: review(request.model),
      }),
      submit_verdicts: () => ({
        verdicts: Array.from({ length: review(request.model).length }, (_, index) => ({
          finding: `F${index + 1}`,
          reason: because,
          verdict: "confirmed",
          severity: "high",
        })),
      }),
      submit_matches: () => ({
        matches: findings.map(({ label, title }) => ({
          finding: label,
          because,
          reports: match(title),
        })),
      }),
      submit_checks: () => {
        const aim = request.system.includes("follow it through the code") ? "follow" : "refute";
        return {
          checks: findings.map(({ label, title }) => ({
            finding: label,
            because: `${aim}: ${title}`,
            verdict: check(title, aim),
          })),
        };
      },
    };
    return [[{ tool, input: inputs[tool]!() }]];
  });
}
