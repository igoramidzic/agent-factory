import type { LanguageModelV4, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { wrapLanguageModel } from "ai";
import { expect, it, vi } from "vitest";
import {
  documentKind,
  documentLimits,
  documentNameSchema,
  pendingSections,
  type RepositoryToolActivity,
} from "../src/api-contract";
import {
  documentTools,
  editDocument,
  type DocumentInfo,
  type Documents,
} from "../src/agent/documents";
import { runConversation, type ConversationOptions } from "../src/agent/loop";
import { promptOf, ScriptedModel } from "../src/testing";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** A chat's documents, held in memory with every version. */
function port(existing: Record<string, string> = {}) {
  const stored = new Map<string, { info: DocumentInfo; versions: string[] }>();
  const documents: Documents = {
    list: [],
    save: vi.fn<Documents["save"]>(async ({ name, title, content, base }) => {
      const known = stored.get(name.toLowerCase());
      if (base !== undefined && known?.info.version !== base) return { refused: "changed" };
      if (known?.versions.at(-1) === content) return { saved: known.info, unchanged: true };
      const versions = [...(known?.versions ?? []), content];
      const info = {
        id: known?.info.id ?? id(stored.size + 1),
        name: known?.info.name ?? name,
        title,
        version: versions.length,
        characters: content.length,
      };
      stored.set(name.toLowerCase(), { info, versions });
      return { saved: info };
    }),
    read: async (name, version) => {
      const known = stored.get(name.toLowerCase());
      const at = version ?? known?.info.version ?? 0;
      const content = known?.versions[at - 1];
      if (!known || content === undefined) return null;
      const versions = known.versions.map((_, i) => ({ version: i + 1, createdAt: "" }));
      return { ...known.info, version: at, content, versions };
    },
  };
  for (const [name, content] of Object.entries(existing)) {
    const info = { id: id(stored.size + 1), name, title: name, version: 1, characters: 1 };
    stored.set(name.toLowerCase(), { info, versions: [content] });
    documents.list.push(info);
  }
  return { documents, text: (name: string) => stored.get(name)?.versions };
}
async function run(
  documents: Documents | undefined,
  steps: ConstructorParameters<typeof ScriptedModel>[0],
  more: Partial<ConversationOptions> = {},
) {
  const events: RepositoryToolActivity[] = [];
  const model = new ScriptedModel(steps);
  const response = await runConversation({
    history: null,
    prompt: "Write a report",
    model: model.languageModel("chat"),
    onText: async () => {},
    signal: new AbortController().signal,
    onActivity: async (event) => {
      events.push(event);
    },
    ...(documents && { documents }),
    ...more,
  });
  const finished = events.filter((event) => event.phase === "finished");
  return { response, events, finished, model };
}
const write = (name: string, content: string, title = "Report") => ({
  tool: "write_document",
  input: { name, title, content },
});
const edit = (name: string, ...edits: [string, string][]) => ({
  tool: "edit_document",
  input: { name, edits: edits.map(([old_text, new_text]) => ({ old_text, new_text })) },
});
const read = (name: string, version: number | null = null, start_line: number | null = null) => ({
  tool: "read_document",
  input: { name, version, start_line },
});

it("takes plain file names and knows how each is shown", () => {
  for (const name of ["report.md", "Q3 costs (final).csv", "Résumé.html", "_notes.txt"])
    expect(documentNameSchema.safeParse(name).success, name).toBe(true);
  for (const name of ["report", "../report.md", "a/b.md", "a\\b.md", ".env", "a\n.md", "a.md\0"])
    expect(documentNameSchema.safeParse(name).success, name).toBe(false);
  expect(["a.MD", "a.htm", "a.svg", "a.csv", "a.diagram", "a.py"].map(documentKind)).toEqual([
    "markdown",
    "html",
    "svg",
    "csv",
    "diagram",
    "text",
  ]);
});

it("applies every edit or none", () => {
  const edits = (...list: [string, string][]) =>
    list.map(([old_text, new_text]) => ({ old_text, new_text }));
  expect(editDocument("one two", edits(["one", "1"], ["1 two", "1 $& 2"]))).toEqual({
    content: "1 $& 2",
  });
  expect(editDocument("one two", edits(["one", "1"], ["three", "3"]))).toMatchObject({
    error: expect.stringMatching(/edit 2 was not found\. Nothing was changed/) as unknown,
  });
  // Overlapping matches are more than one too.
  expect(editDocument("aaa", edits(["aa", "b"]))).toMatchObject({
    error: expect.stringContaining("more than once") as unknown,
  });
});

it("writes, edits and reads documents in the order the model asked", async () => {
  const { documents, text } = port();
  const { finished, events, model } = await run(documents, () => [
    [write("report.md", "# Report\n\nDraft"), edit("report.md", ["Draft", "Final"])],
    [read("REPORT.md")],
    [{ text: "The report is ready." }],
  ]);
  expect(text("report.md")).toEqual(["# Report\n\nDraft", "# Report\n\nFinal"]);
  const document = { id: id(1), name: "report.md", title: "Report" };
  expect(finished).toMatchObject([
    {
      tool: "write_document",
      summary: "report.md",
      isError: false,
      document: { ...document, version: 1 },
    },
    { tool: "edit_document", isError: false, document: { ...document, version: 2 } },
    { tool: "read_document", isError: false },
  ]);
  expect(finished[2]).not.toHaveProperty("document");
  // One line per call: the early start is not repeated once the call runs.
  expect(events.filter((event) => event.phase === "started")).toHaveLength(3);
  expect(JSON.stringify(model.requests.at(-1)!.messages)).toContain(
    "version 2 of 2, lines 1 to 3 of 3",
  );
});

it("starts from an outline and says what is still to be written until nothing is", async () => {
  const outline =
    "# Plan\n\n24 December 2026\n\n## Goals\n<!-- pending: Three goals -->\n\n## Costs\n<!-- pending: A table -->";
  expect(pendingSections("plan.md", outline)).toEqual(["Three goals", "A table"]);
  expect(pendingSections("plan.html", outline)).toEqual([]);
  expect(pendingSections("plan.md", "Text <!-- pending: inline --> and <!-- note -->")).toEqual([]);
  const { documents } = port();
  const { model } = await run(documents, () => [
    [write("plan.md", outline)],
    [edit("plan.md", ["<!-- pending: Three goals -->", "1. Ship"])],
    [edit("plan.md", ["<!-- pending: A table -->", "None."])],
    [{ text: "The plan is ready." }],
  ]);
  const said = JSON.stringify(model.requests.at(-1)!.messages).replaceAll("\\", "");
  expect(said).toContain('Still pending, in this order: ["Three goals","A table"]');
  expect(said).toContain('Still pending, in this order: ["A table"]');
  expect(said.match(/Do not repeat its text/g)).toHaveLength(1);
});

it("opens a new document at its title, while the rest of the call is still being written", async () => {
  const { documents, text } = port({ "old.md": "# Old" });
  const events: RepositoryToolActivity[] = [];
  const tools = documentTools(documents, (event) => {
    events.push(event);
  });
  const stream = async (id: string, tool: string, input: object) => {
    for (const piece of JSON.stringify(input).match(/[^]{1,7}/g)!)
      await tools.onInput(id, tool, piece);
  };
  const title = 'A "new" plan';
  await stream("1", "write_document", { name: "plan.md", title, content: "# A new" });
  expect(text("plan.md")).toEqual([`# ${title}\n\n<!-- pending: Outlining the document -->\n`]);
  expect(events).toMatchObject([
    { phase: "started", summary: "plan.md", document: { name: "plan.md", title, version: 1 } },
  ]);
  // What exists stays as it is until its call is complete, and so does what has no outline.
  await stream("2", "write_document", { name: "Old.md", title: "Old", content: "x" });
  await stream("3", "write_document", { name: "page.html", title: "Page", content: "x" });
  await stream("4", "edit_document", { name: "old.md", edits: [] });
  await stream("5", "read_document", { name: "old.md" });
  expect(text("old.md")).toEqual(["# Old"]);
  expect(text("page.html")).toBeUndefined();
  expect(events.map((event) => event.summary)).toEqual([
    "plan.md",
    "Old.md",
    "page.html",
    "old.md",
  ]);
  expect(events.slice(1).some((event) => event.document)).toBe(false);
  // A call that was cut off leaves no line running.
  await tools.settle();
  expect(events.slice(4).map((event) => event.phase === "finished" && event.isError)).toEqual([
    true,
    true,
    true,
    true,
  ]);
});

it("sees a call while the model is still writing it, not once it is complete", async () => {
  const { documents, text } = port();
  let opened = () => {};
  const open = new Promise<void>((resolve) => (opened = resolve));
  const call = write("plan.md", "# Plan", "Plan");
  const model = wrapLanguageModel({
    model: new ScriptedModel(() => [[call], [{ text: "Done." }]]).languageModel(
      "chat",
    ) as LanguageModelV4,
    middleware: {
      specificationVersion: "v4",
      async wrapStream({ doStream }) {
        const { stream, ...rest } = await doStream();
        const written = new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
          async transform(part, controller) {
            if (part.type === "tool-call") {
              const id = part.toolCallId;
              controller.enqueue({ type: "tool-input-start", id, toolName: part.toolName });
              controller.enqueue({ type: "tool-input-delta", id, delta: part.input });
              // The rest is held back until what was written so far has been seen.
              await open;
              controller.enqueue({ type: "tool-input-end", id });
            }
            controller.enqueue(part);
          },
        });
        return { ...rest, stream: stream.pipeThrough(written) };
      },
    },
  });
  await run(documents, () => [], {
    model,
    onActivity: async (event) => {
      if (event.phase === "started" && event.document) opened();
    },
  });
  expect(text("plan.md")).toEqual([expect.stringContaining("<!-- pending:"), "# Plan"]);
});

it("refuses what it cannot keep and says what to do instead", async () => {
  const { documents } = port({ "report.md": "# Report" });
  const { finished } = await run(documents, () => [
    [
      write("report.docx", "text"),
      write("flow.svg", "not a drawing"),
      write("a.md", "null \0 inside"),
      edit("report.md", ["Missing", "x"]),
      edit("other.md", ["a", "b"]),
      read("report.md", 9),
    ],
    [{ text: "Done." }],
  ]);
  expect(finished.map((event) => event.isError)).toEqual([true, true, true, true, true, true]);
  expect(finished.map((event) => event.error)).toEqual([
    expect.stringMatching(/Write \.md instead\. The user can download that as Word or PDF/),
    expect.stringContaining("<svg>"),
    expect.stringContaining("null characters"),
    expect.stringContaining("was not found"),
    expect.stringContaining('["report.md"]'),
    "There is no version 9 of that document.",
  ]);
  expect(documents.save).not.toHaveBeenCalled();
});

it("saves a diagram only while it can be drawn, and says what to correct", async () => {
  const { documents, text } = port();
  const diagram = (to: string) =>
    JSON.stringify({
      parts: [
        { id: "web", label: "Web app", kind: "client" },
        { id: "api", label: "API", kind: "service" },
      ],
      links: [{ from: "web", to }],
    });
  const { finished, model } = await run(documents, () => [
    [write("calls.diagram", diagram("apii"))],
    [write("calls.diagram", diagram("api"))],
    // An edit is checked as a whole too.
    [edit("calls.diagram", ['"to":"api"', '"to":"web"'])],
    [edit("calls.diagram", ['"API"', '"API service"'])],
    [{ text: "Here is the diagram." }],
  ]);
  expect(finished.map(({ isError }) => isError)).toEqual([true, false, true, false]);
  expect(text("calls.diagram")).toEqual([
    diagram("api"),
    diagram("api").replace('"API"', '"API service"'),
  ]);
  const told = model.requests.map(({ messages }) => JSON.stringify(messages.at(-1)));
  expect(told[1]).toContain("nothing was saved");
  expect(told[1]).toContain("links[0].to: No part has the id");
  expect(told[3]).toContain("to itself");
  expect(told[2]).not.toContain("not found");
});

const SHA = "c1b3c83f".repeat(5);
const cited = (path: string, startLine: number, endLine: number, repository?: string) => ({
  ...(repository && { repository }),
  path,
  startLine,
  endLine,
  sha: SHA,
});

it("keeps the lines behind a diagram's files, as far as they were read", async () => {
  const { documents } = port();
  const events: RepositoryToolActivity[] = [];
  const change = (path: string) => ({ path, before: "a", after: "b", mode: "100644" as const });
  const tools = documentTools(documents, (event) => void events.push(event), {
    knownPaths: ["src/listed.ts"],
    places: [
      {
        name: "acme/app",
        folder: "",
        drafts: {
          current: {
            id: id(7),
            digest: "",
            files: [change("src/changed.ts"), change("src/since.ts")],
          },
        },
      },
    ],
    evidence: [
      cited("src/auth.ts", 30, 60),
      cited("src/auth.ts", 1, 29),
      cited("src/auth.ts", 90, 99),
      cited("src/changed.ts", 1, 5),
      cited("src/lib.ts", 1, 9, "acme/lib"),
      cited("src/both.ts", 1, 9, "acme/lib"),
      cited("src/both.ts", 1, 9, "acme/api"),
    ],
    earlier: [cited("src/before.ts", 4, 8), cited("src/since.ts", 4, 8)],
  });
  const files = {
    // Two reads that meet are one passage.
    "src/auth.ts:20-44": [20, 44],
    // Only the part of it that was read.
    "./src/auth.ts:55-95": [55, 60],
    "acme/app//src/auth.ts:92": [92, 92],
    // Without lines, where the reading began.
    "src/auth.ts": [1, 60],
    "src/changed.ts": [1, 5],
    "acme/lib//src/lib.ts:2": [2, 2],
    "src/lib.ts:3": [3, 3],
    "src/before.ts:5-6": [5, 6],
    // Read elsewhere, in one of two places, only listed, or changed since it was read.
    "src/auth.ts:70": null,
    "src/both.ts:1": null,
    "src/listed.ts": null,
    "src/since.ts": null,
  };
  const names = Object.keys(files);
  const content = JSON.stringify({
    parts: [
      { id: "a", label: "A", kind: "service", files: names.slice(0, 7) },
      // Named by two parts, it is still one source.
      { id: "b", label: "B", kind: "service", files: ["src/auth.ts", ...names.slice(7)] },
    ],
  });
  await tools.write.run({ name: "a.diagram", title: "A", content }, "1");
  const finished = events.find((event) => event.phase === "finished")!;
  expect(
    Object.fromEntries(
      finished.sources!.map(({ file, citation: c }) => [file, [c.startLine, c.endLine]]),
    ),
  ).toEqual(Object.fromEntries(Object.entries(files).filter(([, lines]) => lines)));
  const of = (file: string) => finished.sources!.find((each) => each.file === file)!.citation;
  expect(of("src/changed.ts").draftRevision).toBe(id(7));
  expect(of("src/auth.ts")).toEqual(cited("src/auth.ts", 1, 60));
  expect(of("src/lib.ts:3").repository).toBe("acme/lib");

  // Nothing of it was read, so nothing is claimed.
  await tools.write.run(
    {
      name: "b.diagram",
      title: "B",
      content: JSON.stringify({ parts: [{ id: "a", label: "A", kind: "service" }] }),
    },
    "2",
  );
  expect(events.at(-1)).not.toHaveProperty("sources");
});

it("tells the agent which files of a diagram it has not seen", async () => {
  const { documents, text } = port();
  const tools = documentTools(documents, undefined, {
    knownPaths: ["src/auth.ts"],
    evidence: [cited("src/read.ts", 1, 9), cited("src/other.ts", 1, 9, "acme/api")],
  });
  const files = [
    "src/auth.ts:20-44",
    "./src/read.ts",
    "acme/api//src/other.ts:3",
    "src/redis.ts:1",
    "src/redis.ts:9",
  ];
  const content = JSON.stringify({
    parts: [{ id: "auth", label: "Sign-in", kind: "service", files }],
  });
  const { content: told, isError } = await tools.write.run(
    { name: "auth.diagram", title: "Sign-in", content },
    "1",
  );
  expect(isError).toBeFalsy();
  expect(told).toContain('not found among those you read or listed in this turn: ["src/redis.ts"]');
  expect(text("auth.diagram")).toEqual([content]);
});

it("reads a long document in parts", async () => {
  const lines = Array.from({ length: 3000 }, (_, i) => `line ${i + 1} ` + "x".repeat(20));
  const { documents } = port({ "long.txt": lines.join("\n") });
  const { model } = await run(documents, () => [
    [read("long.txt")],
    [read("long.txt", null, 2999)],
    [{ text: "Read." }],
  ]);
  const seen = JSON.stringify(model.requests.at(-1)!.messages);
  expect(seen).toMatch(/lines 1 to \d+ of 3000\. Continue with start_line \d+/);
  expect(seen).toContain("lines 2999 to 3000 of 3000. Its text");
  expect(seen.length).toBeLessThan(60_000);
});

it("tells the agent what the chat has, and offers nothing without a place to keep it", async () => {
  const { documents } = port({ "report.md": "# Report" });
  const with_ = await run(documents, () => [[{ text: "Hello." }]]);
  const request = with_.model.requests.at(-1)!;
  expect(promptOf(request)).toContain('[{"name":"report.md","title":"report.md","version":1');
  expect(request.system).not.toContain("no tools are available");
  expect(request.tools.map((tool) => tool.name)).toEqual(
    expect.arrayContaining(["write_document", "edit_document", "read_document"]),
  );
  const without = await run(undefined, () => [[{ text: "Hello." }]]);
  expect(without.model.requests.at(-1)!.system).not.toContain("write_document");
});

it("turns a storage failure and a full chat into something the agent can say", async () => {
  const { documents } = port();
  vi.mocked(documents.save)
    .mockRejectedValueOnce(new Error("connection reset by 10.0.0.1"))
    .mockResolvedValueOnce({ refused: "documents" });
  const { finished } = await run(documents, () => [
    [write("a.md", "a"), write("b.md", "b")],
    [{ text: "Could not save." }],
  ]);
  expect(finished[0]!.error).toBe("The document could not be reached. Say so in the answer.");
  expect(finished[1]!.error).toContain(`${documentLimits.perChat} documents`);
});
