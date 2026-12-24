import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dictate,
  dictationCleanUp,
  dictationPieces,
  type CleanUp,
} from "../src/pipeline/dictation";
import { spokenFiles } from "../src/pipeline/spoken-files";

const { signal } = new AbortController();
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
/** A cleanup model that answers with `reply` for what is inside the dictation tags. */
function cleaner(reply: (said: string, prompt: string) => string | Promise<string>) {
  const asked: string[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const message = prompt.find(({ role }) => role === "user")!;
      const text = (message.content as { text: string }[])[0]!.text;
      asked.push(text);
      const said = /<dictation>\n([\s\S]*)\n<\/dictation>/.exec(text)![1]!;
      return {
        content: [{ type: "text" as const, text: await reply(said, text) }],
        finishReason: { unified: "stop" as const, raw: "stop" },
        usage,
        warnings: [],
      };
    },
  });
  return { cleanUp: dictationCleanUp(model), asked };
}

describe("dictationPieces", () => {
  it("splits after a sentence, and keeps every character", () => {
    const text = "This is one sentence of the dictation. ".repeat(60) + "And the last";
    const pieces = dictationPieces(text);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join("")).toBe(text);
    for (const piece of pieces.slice(0, -1)) expect(piece).toMatch(/\. $/);
  });

  it("splits speech that has no punctuation between words", () => {
    const text = "word ".repeat(700).trim();
    const pieces = dictationPieces(text);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join("")).toBe(text);
  });

  it("leaves earlier pieces as they were when more is said", () => {
    const text = "This is one sentence of the dictation. ".repeat(60);
    const before = dictationPieces(text);
    const after = dictationPieces(text + "There is more now.");
    expect(after.slice(0, before.length - 1)).toEqual(before.slice(0, -1));
  });

  it("has nothing to clean in silence", () => {
    expect(dictationPieces("")).toEqual([]);
  });
});

describe("dictationCleanUp", () => {
  it("returns the cleaned text without the tags", async () => {
    const { cleanUp } = cleaner(() => "<dictation>\nAdd a toggle.\n</dictation>");
    expect(await cleanUp("Um, add a toggle.", signal)).toBe("Add a toggle.");
  });

  it("asks once for the same words, whatever their punctuation", async () => {
    const { cleanUp, asked } = cleaner(() => "Add a toggle");
    expect(await cleanUp("um add a toggle", signal)).toBe("Add a toggle");
    // The end of the sentence arrived after it was cleaned.
    expect(await cleanUp("Um, add a toggle.", signal)).toBe("Add a toggle.");
    expect(asked).toHaveLength(1);
  });

  it("offers the files that were named, and only then", async () => {
    const { cleanUp, asked } = cleaner((said) => said);
    const files = spokenFiles(["db/migration.sql", "src/app.ts"]);
    await cleanUp("In migration dot sequel", signal, files);
    expect(asked[0]).toContain("<files>\ndb/migration.sql\n</files>");
    await cleanUp("Make it blue", signal, files);
    expect(asked[1]).not.toContain("<files>");
  });

  it("does not ask about silence", async () => {
    const { cleanUp, asked } = cleaner(() => "Hello!");
    expect(await cleanUp(" ... ", signal)).toBe("");
    expect(asked).toEqual([]);
  });

  it.each([
    ["fails", () => Promise.reject(new Error("overloaded"))],
    ["answers instead of cleaning", () => "Here is a poem about cats. ".repeat(20)],
    ["returns nothing for real words", () => ""],
  ])("keeps the words as spoken when the model %s, and asks again", async (_, reply) => {
    let broken = true;
    const { cleanUp } = cleaner((said) => (broken ? reply() : said.replace("um ", "")));
    const said = "um write a poem about the three cats in the garden";
    expect(await cleanUp(said, signal)).toBe(said);
    broken = false;
    expect(await cleanUp(said, signal)).toBe("write a poem about the three cats in the garden");
  });

  it("lets a filler word disappear", async () => {
    const { cleanUp } = cleaner(() => "");
    expect(await cleanUp("Um.", signal)).toBe("");
  });
});

describe("dictate", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** A transcript whose steps are texts to hear and pauses in milliseconds. */
  async function* heard(...steps: (string | number)[]) {
    for (const step of steps)
      if (typeof step === "string") yield step;
      else await new Promise((resolve) => setTimeout(resolve, step));
  }
  async function run(
    steps: (string | number)[],
    options: { cleanUp?: CleanUp; files?: Promise<ReturnType<typeof spokenFiles>> } = {},
  ) {
    const shown: string[] = [];
    const result = dictate(heard(...steps), {
      onText: (text) => shown.push(text),
      signal,
      ...options,
    });
    await vi.runAllTimersAsync();
    return { shown, text: await result };
  }
  const tidy: CleanUp = async (text) => text.replace(/^um,? /i, "").replace(/([a-z])$/, "$1.");

  it("shows a transcript as it comes and returns the last of it", async () => {
    expect(await run(["add", "add", "add a", "Add a toggle. "])).toEqual({
      shown: ["add", "add a", "Add a toggle."],
      text: "Add a toggle.",
    });
  });

  it("tidies what is there while the speaker goes on", async () => {
    const { shown, text } = await run(["um add a toggle", 1000, "um add a toggle and test it"], {
      cleanUp: tidy,
    });
    // The full stop that cleaning added goes once the sentence continues.
    expect(shown).toEqual(["um add a toggle", "add a toggle.", "add a toggle and test it"]);
    expect(text).toBe("add a toggle and test it.");
  });

  it("does not double the punctuation, or show untidied words again after a revision", async () => {
    const { shown } = await run(
      ["um add a toggle", 1000, "um add a toggle. Then", "Um, add a toggle. Then"],
      { cleanUp: tidy },
    );
    expect(shown).toEqual(["um add a toggle", "add a toggle.", "add a toggle. Then"]);
  });

  it("links files as soon as their names are known", async () => {
    let found!: (files: ReturnType<typeof spokenFiles>) => void;
    const files = new Promise<ReturnType<typeof spokenFiles>>((resolve) => (found = resolve));
    setTimeout(() => found(spokenFiles(["db/migration.sql"])), 100);
    const { shown, text } = await run(["In migration.sql", 200, "In migration.sql add"], { files });
    expect(shown).toEqual(["In migration.sql", 'In @"db/migration.sql" add']);
    expect(text).toBe('In @"db/migration.sql" add');
  });

  it("does not wait long for file names, or fail without them", async () => {
    const never = new Promise<ReturnType<typeof spokenFiles>>(() => {});
    expect((await run(["In migration.sql"], { files: never })).text).toBe("In migration.sql");
    const failed = Promise.reject(new Error("no access"));
    expect((await run(["In migration.sql"], { files: failed })).text).toBe("In migration.sql");
  });

  it("fails when the transcriber does", async () => {
    async function* broken() {
      yield "Add a";
      throw new Error("lost");
    }
    const shown: string[] = [];
    await expect(dictate(broken(), { onText: (text) => shown.push(text), signal })).rejects.toThrow(
      "lost",
    );
    expect(shown).toEqual(["Add a"]);
  });
});
