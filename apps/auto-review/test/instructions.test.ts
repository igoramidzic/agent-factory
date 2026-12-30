import { reviewDiff, type LanguageModel } from "@af/core";
import { repositoryOf } from "@af/review-cases";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { gradeFindings, JUDGE } from "../src/evaluations/judge";
import { instructionsOf, type Instructions } from "../src/instructions";
import { reviewRequest, REVIEWER, type EarlierFinding } from "../src/reviewer";
import { CASE, finding, players, type Script } from "./shop";

/** A request to a model, as its provider sees it. */
interface Call {
  prompt: { role: string; content: unknown }[];
  tools?: { name: string; description?: string; inputSchema: unknown }[];
}

/** What a model is told while it does its part. */
async function calls(script: Script, work: (model: LanguageModel) => Promise<unknown>) {
  const model = players(script).languageModel("m");
  const played = model as unknown as { doStream: (call: Call) => unknown };
  const play = played.doStream.bind(played);
  const seen: Call[] = [];
  played.doStream = (call) => {
    seen.push(call);
    return play(call);
  };
  await work(model);
  return seen;
}

/** Finds all that the model was told among the instructions, and answers with the names of the parts. */
function partsIn(seen: Call[], { parts }: Instructions) {
  const names = new Set<string>();
  for (const { prompt, tools = [] } of seen) {
    let rest = prompt.flatMap(({ role, content }) => (role === "system" ? [content] : [])).join();
    for (const { kind, name, text } of parts)
      if (kind === "prompt" && rest.includes(text)) {
        rest = rest.replace(text, "");
        names.add(name);
      }
    expect(rest.trim()).toBe("");
    for (const { name, description, inputSchema } of tools) {
      expect(parts).toContainEqual({
        kind: "tool",
        name,
        text: `${description}\n\n${JSON.stringify(inputSchema, null, 2)}`,
      });
      names.add(name);
    }
  }
  return [...names].sort();
}
/** A run only gets there after many steps, and the limits are no text of their own. */
const seldom = ["Its last step", "Limits"];
const named = ({ parts }: Instructions) =>
  parts
    .map(({ name }) => name)
    .filter((name) => !seldom.includes(name))
    .sort();

describe("the instructions that a version stands for", () => {
  it("are all that a reviewer is told, also when it knows the request, with every tool", async () => {
    const before: EarlierFinding = {
      id: crypto.randomUUID(),
      state: "dismissed",
      severity: "medium",
      title: "The retry never ends",
      problem: "It has no limit.",
      path: "src/pay.ts",
      line: 3,
      answers: [],
    };
    const { title, description, author, branch } = CASE.request;
    const seen = await calls({ review: () => [finding("Zero is charged")] }, (model) =>
      reviewRequest({
        model,
        signal: AbortSignal.timeout(5000),
        request: {
          provider: "gitlab",
          number: 7,
          title,
          description,
          author,
          sourceBranch: branch,
          targetBranch: "main",
        },
        diff: reviewDiff(CASE.changes, { agent: true }),
        repository: repositoryOf(CASE.after).access,
        base: repositoryOf(CASE.before).access,
        earlier: [before],
        reviewed: {},
      }),
    );
    expect(seen).toHaveLength(2);
    expect(partsIn(seen, REVIEWER)).toEqual(named(REVIEWER));
  });

  it("are all that a judge is told", async () => {
    const seen = await calls({ check: () => "wrong" }, (model) =>
      gradeFindings({
        model,
        signal: AbortSignal.timeout(5000),
        test: CASE,
        findings: [{ title: "Zero", problem: "Zero.", path: "src/pay.ts", line: 2 }],
      }),
    );
    expect(seen).toHaveLength(3);
    expect(partsIn(seen, JUDGE)).toEqual(named(JUDGE));
  });

  it("have another version when a prompt, a tool or a limit is not the same", () => {
    const submit = {
      name: "submit",
      description: "Hand it in.",
      schema: z.strictObject({ bugs: z.array(z.string()) }),
    };
    const now = { prompts: { Finding: "Find bugs." }, submits: [submit], limits: { Lines: 10 } };
    const { version } = instructionsOf(now);
    expect(instructionsOf({ ...now }).version).toBe(version);
    const others = [
      { ...now, prompts: { Finding: "Find all bugs." } },
      { ...now, submits: [{ ...submit, description: "Hand it in once." }] },
      { ...now, submits: [{ ...submit, schema: z.strictObject({ bugs: z.string() }) }] },
      { ...now, submits: [submit, { ...submit, name: "search" }] },
      { ...now, limits: { Lines: 20 } },
    ].map((changed) => instructionsOf(changed).version);
    expect(new Set([version, ...others]).size).toBe(6);
    expect(version).toMatch(/^[0-9a-f]{12}$/);
  });
});
