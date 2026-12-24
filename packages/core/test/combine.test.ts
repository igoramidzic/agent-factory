import { expect, it } from "vitest";
import { changesSince, combine, mergeText, overlapText } from "../src/agent/combine";
import { content, propose, type Delta } from "../src/pipeline/drafts";
import type { RepositorySnapshot } from "../src/ports/repository";

const revision = { provider: "github" as const, ref: "main", sha: "a".repeat(40) };
const id = "00000000-0000-4000-8000-000000000001";
const file = (path: string, before: string | null, after: string | null): Delta => ({
  path,
  before,
  after,
  mode: "100644",
});
/** A repository that holds what the files were before. */
const snapshot = (files: Record<string, string>): RepositorySnapshot => ({
  revision,
  tree: async (dir) => ({
    entries: Object.keys(files)
      .filter((path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "") === dir)
      .map((path) => ({ path, id: Buffer.from(path).toString("hex"), mode: "100644" })),
    truncated: false,
  }),
  blob: async (blob) => Buffer.from(files[Buffer.from(blob, "hex").toString()]!),
});

it("merges changes to different lines and leaves the same lines for a decision", () => {
  const base = "a\nb\nc\nd\ne\n";
  expect(mergeText(base, "A\nb\nc\nd\ne\n", "a\nb\nc\nd\nE\nf\n")).toEqual({
    text: "A\nb\nc\nd\nE\nf\n",
    overlaps: [],
  });
  // The part that fits is taken. The rest keeps this draft's text, with no markers in it.
  expect(mergeText(base, "a\nmine\nc\nd\ne\n", "a\ntheirs\nc\nd\nE\n")).toEqual({
    text: "a\nmine\nc\nd\nE\n",
    overlaps: [{ base: "b\n", current: "mine\n", theirs: "theirs\n" }],
  });
  // Two additions at one place have no order of their own.
  expect(mergeText("a\nb\n", "a\n1\nb\n", "a\n2\nb\n").overlaps).toEqual([
    { base: "", current: "1\n", theirs: "2\n" },
  ]);
  // Once both are in, combining again finds nothing left.
  expect(mergeText("a\nb\n", "a\n1\n2\nb\n", "a\n2\nb\n")).toEqual({
    text: "a\n1\n2\nb\n",
    overlaps: [],
  });
  // Lines only moved are still a difference to look at.
  expect(mergeText("a\nb\n", "a\nx\nb\n", "b\na\n").overlaps).toHaveLength(1);
  expect(mergeText("a", "a", "a\r\nb")).toEqual({ text: "a\r\nb", overlaps: [] });
});

it("turns the merge into edits that the executor can replay", async () => {
  const files = {
    "src/list.ts": "x\nx\none\nx\nx\n",
    "src/old.ts": "old\n",
    "src/empty.ts": "",
    "src/kept.ts": "kept\n",
  };
  const draft = content(revision, id, [
    file("src/list.ts", files["src/list.ts"], "X\nx\none\nx\nx\n"),
    file("src/kept.ts", "kept\n", "changed here\n"),
  ]);
  const agents = [
    {
      name: "first",
      files: [
        file("src/list.ts", files["src/list.ts"], "x\nx\none\nx\nx\nx\n"),
        file("src/new.ts", null, "new\n"),
        file("src/empty.ts", "", "filled\n"),
      ],
    },
    {
      name: "second",
      files: [file("src/old.ts", "old\n", null), file("src/kept.ts", "kept\n", null)],
    },
  ];
  const { edits, overlaps } = combine(draft, agents);
  const next = await propose(snapshot(files), draft, { edits }, id);
  expect(Object.fromEntries(next.files.map(({ path, after }) => [path, after]))).toEqual({
    "src/list.ts": "X\nx\none\nx\nx\nx\n",
    "src/new.ts": "new\n",
    "src/empty.ts": "filled\n",
    "src/old.ts": null,
    "src/kept.ts": "changed here\n",
  });
  expect(overlaps).toEqual([
    {
      agent: "second",
      path: "src/kept.ts",
      base: "kept\n",
      current: "changed here\n",
      theirs: null,
    },
  ]);
  expect(combine(next, agents)).toEqual({ edits: [], overlaps });
});

it("takes only what a sub-agent changed since the draft it started from", async () => {
  const files = { "a.ts": "1\n2\n3\n4\n5\n", "b.ts": "b\n", "c.ts": "c\n" };
  const start = [
    file("a.ts", files["a.ts"], "one\n2\n3\n4\n5\n"),
    file("b.ts", "b\n", "main\n"),
    file("c.ts", "c\n", "main\n"),
    file("new.ts", null, "new\n"),
  ];
  const theirs = [
    file("a.ts", files["a.ts"], "one\n2\n3\n4\nfive\n"),
    start[1]!,
    // c.ts is back to the commit's text, and new.ts is gone: both are the sub-agent's doing.
  ];
  const changed = changesSince(start, theirs);
  expect(changed.map(({ path }) => path).sort()).toEqual(["a.ts", "c.ts", "new.ts"]);
  const agents = [{ name: "one", files: changed }];
  const result = async (draft?: ReturnType<typeof content>) => {
    const { edits, overlaps } = combine(draft, agents);
    expect(overlaps).toEqual([]);
    const next = await propose(snapshot(files), draft, { edits }, id);
    return Object.fromEntries(next.files.map(({ path, after }) => [path, after]));
  };
  expect(await result(content(revision, id, start))).toEqual({
    "a.ts": "one\n2\n3\n4\nfive\n",
    "b.ts": "main\n",
  });
  // The main chat has since dropped its draft. Its own edits do not come back with the sub-agent's.
  expect(
    combine(undefined, [{ name: "one", files: changed.filter((f) => f.path === "a.ts") }]),
  ).toEqual({
    edits: [{ action: "replace", path: "a.ts", old_text: "5\n", new_text: "five\n" }],
    overlaps: [],
  });
  expect(changesSince(start, start)).toEqual([]);
  expect(changesSince(undefined, theirs)).toEqual(theirs);
});

it("splits a large result into batches and says when overlaps were left out", () => {
  const many = Array.from({ length: 40 }, (_, i) => file(`src/${i}.ts`, null, "x\n"));
  const first = combine(undefined, [{ name: "a", files: many }]);
  expect(first.edits).toHaveLength(32);
  const draft = content(revision, id, many.slice(0, 32));
  expect(combine(draft, [{ name: "a", files: many }]).edits).toHaveLength(8);

  const wide = Array.from({ length: 30 }, (_, i) => ({
    agent: "a",
    path: `src/${i}.ts`,
    base: null,
    current: "c".repeat(9000),
    theirs: "t",
  }));
  const text = overlapText(wide);
  expect(text.length).toBeLessThan(80_000);
  expect(text).toContain("[cut]");
  expect(text).toMatch(/\d+ more are not shown/);
});
