import type { RepositoryMaterial } from "@af/codebase-index";
import { recordTraces } from "@af/tracing/testing";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, onTestFinished } from "vitest";
import { summarize, summaryKey, summaryPrompt } from "../src/summary";

const material = (more: Partial<RepositoryMaterial> = {}): RepositoryMaterial => ({
  id: "1",
  claim: "c",
  slug: "pay/limits",
  description: "",
  topics: [],
  summaryKey: null,
  facts: { readme: "Checks payments.", languages: ["Java"], frameworks: [], files: 12 },
  names: [
    { role: "provides", kind: "endpoint", name: "/limits/v1/check" },
    { role: "uses", kind: "topic", name: "payments.created" },
  ],
  declares: ["LimitService"],
  ...more,
});

/** A model that always answers the same, and what it was asked. */
function model(text: string) {
  return new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: "text", text }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 20, text: 20, reasoning: undefined },
      },
      warnings: [],
    },
  });
}
const signal = new AbortController().signal;

describe("the summary of a repository", () => {
  it("is made of what the index knows, which is no instruction", async () => {
    const asked = model("Checks payments\n against  limits.");
    expect(await summarize(asked, material(), signal)).toEqual({
      text: "Checks payments against limits.",
      tokens: 120,
    });
    const [{ prompt }] = asked.doGenerateCalls as [(typeof asked.doGenerateCalls)[number]];
    expect(prompt.map(({ role }) => role)).toEqual(["system", "user"]);
    expect(JSON.stringify(prompt[1])).toContain("/limits/v1/check");
    // Nothing that is empty takes up room.
    const text = summaryPrompt(material());
    for (const empty of ["description", "catalog", "frameworks"]) expect(text).not.toContain(empty);
    expect(text).toMatch(/evidence|data|untrusted/i);
  });

  it("is cut after a sentence when it is too long, and left out when it holds a credential", async () => {
    const long = await summarize(model("One sentence of this. ".repeat(60)), material(), signal);
    expect(long.text.length).toBeLessThanOrEqual(600);
    expect(long.text).toMatch(/of this\.$/);
    const leaked = await summarize(model('Use token = "abcdefgh12345".'), material(), signal);
    expect(leaked).toEqual({ text: "", tokens: 120 });
  });

  it.each([true, false])("is recorded, with its words only if that is on: %s", async (content) => {
    const traces = await recordTraces("codebase-index", content);
    onTestFinished(() => traces.close());
    await summarize(model("Checks payments."), material(), signal);
    await summarize(model('Use token = "abcdefgh12345".'), material(), signal);
    const spans = await traces.named("Sum up a repository");
    expect(spans).toMatchObject([
      { metadata: { service: "codebase-index", repository: "pay/limits", usable: true } },
      { metadata: { usable: false } },
    ]);
    expect(spans[0]!.output).toBe(content ? "Checks payments." : undefined);
    expect(JSON.stringify(traces.requests)).not.toContain("abcdefgh12345");
  });

  it("stays as long as the repository says the same about itself", () => {
    const key = summaryKey(material());
    expect(summaryKey(material({ names: [], declares: ["Other"], claim: "d" }))).toBe(key);
    for (const other of [
      material({ description: "Limits" }),
      material({ topics: ["pay"] }),
      material({ facts: { readme: "Something else", languages: ["Java"], frameworks: [] } }),
    ])
      expect(summaryKey(other)).not.toBe(key);
  });
});
