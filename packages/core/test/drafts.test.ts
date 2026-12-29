import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import {
  branchIssue,
  content,
  type Draft,
  draftDiff,
  EditError,
  overlay,
  propose,
  replayEdit,
  type ExecutionClaim,
  validateContent,
  type Edits,
  type RepositorySnapshot,
} from "../src";

const revision = { sha: "0".repeat(40), ref: "main", provider: "gitlab" as const };
const snapshot: RepositorySnapshot = {
  revision,
  tree: async (dir) => {
    if (dir) throw Error("No such directory");
    return {
      truncated: false,
      entries: ["bin", "obsolete", "other", "link"].map((path, i) => ({
        path,
        mode: ["100755", "100644", "100644", "120000"][i]!,
        id: String(i + 1).repeat(40),
      })),
    };
  },
  blob: async (id) => Buffer.from("source " + id[0] + "\n"),
};
const op = (
  path: string,
  action: Edits["edits"][number]["action"],
  new_text: string | null = null,
  old_text: string | null = null,
) => ({ path, action, new_text, old_text });
it("overlays only regular paths on the immutable provider tree and calculates per-turn hunks", async () => {
  const first = await propose(
    snapshot,
    undefined,
    {
      edits: [
        op("bin", "rename", "cmd"),
        op("obsolete", "delete"),
        op("tests/a", "create", "new\n"),
      ],
    },
    randomUUID(),
  );
  const second = await propose(
    snapshot,
    first,
    { edits: [op("cmd", "replace", "$1", "source")] },
    randomUUID(),
  );
  expect(first.files.find((f) => f.path === "cmd")!.after).toEqual("source 1\n");
  expect(draftDiff(second.files)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        status: "renamed",
        path: "cmd",
        oldPath: "bin",
        additions: 1,
        deletions: 1,
      }),
      expect.objectContaining({ status: "deleted", path: "obsolete" }),
      expect.objectContaining({ status: "added", path: "tests/a" }),
    ]),
  );
  expect(draftDiff(second.files, first.files)).toMatchObject([{ status: "modified", path: "cmd" }]);
  expect(draftDiff(second.files, first.files)[0]!.diff).toContain("+$1 1");
  const view = overlay(snapshot, second);
  const tree = await view.tree("", true);
  expect(tree.entries.map((e) => e.path)).toEqual(["cmd", "tests/a", "tests", "other", "link"]);
  expect(tree.entries[0]!.mode).toBe("100755");
  expect(Buffer.from(await view.blob(tree.entries[0]!.id)).toString()).toEqual("$1 1\n");
  expect(Buffer.from(await view.blob("3".repeat(40))).toString()).toBe("source 3\n");
  expect((await view.tree("tests", false)).entries.map((e) => e.path)).toEqual(["tests/a"]);
  expect(() => validateContent({ ...revision, ref: "changed" }, first)).toThrow();
  expect(() => overlay(snapshot, { ...first, files: [] })).toThrow();
  expect(() => content(revision, first.id, [...first.files, ...first.files])).toThrow();
});
it("rejects unsafe, binary, ambiguous or oversized changes as one unit", async () => {
  for (const item of [
    op("link", "delete"),
    op("other", "rename", "bin"),
    op("bin", "create", "x"),
    op("other", "replace", "y", "missing"),
    op("x", "create", "x".repeat(262145)),
    op("x", "create", "a\0b"),
    op("x", "create", "ok", "unexpected"),
    op("x\udfff", "create", "ok"),
    op("x", "create", "ghp_" + "a".repeat(20)),
    ...[
      "abs/../tmp",
      "/abs",
      ".git/config",
      "dir/.env",
      "dist/a",
      "node_modules/a",
      "a\\..",
      "a.log",
      ".agent-factory.yml",
    ].map((p) => op(p, "create", "x")),
  ]) {
    await expect(propose(snapshot, undefined, { edits: [item] }, randomUUID())).rejects.toThrow();
  }
  await expect(
    propose(
      { ...snapshot, tree: async () => ({ entries: [], truncated: true }) },
      undefined,
      { edits: [op("foo", "create", "x")] },
      randomUUID(),
    ),
  ).rejects.toThrow();
  await expect(
    propose(
      snapshot,
      undefined,
      {
        edits: Array.from({ length: 10 }, (_, i) => op("large" + i, "create", "x".repeat(250000))),
      },
      randomUUID(),
    ),
  ).rejects.toThrow();
});

it.each([
  [op("bin", "create", "x"), "bin already exists. Read it, then change it with replace."],
  [op("other", "rename", "bin"), "bin already exists. Rename to an unused path."],
  [op("gone", "replace", "y", "x"), "gone does not exist. Use create for a new file."],
  [op("gone", "delete"), "gone does not exist."],
  [op("other", "replace", "y", "missing"), "old_text was not found in other. Read the file"],
  [op("fine", "replace", "y", "x"), "old_text occurs more than once in fine."],
  [op("other", "replace", "y"), "replace needs old_text and new_text."],
  [op("x", "create", "ok", "unexpected"), "old_text must be null for create."],
  [op("other", "delete", "y"), "new_text must be null for delete."],
  [op("link", "delete"), "link is not a regular file."],
  [op("dist/a", "create", "x"), "This path cannot be edited here."],
  [op("x", "create", "x".repeat(262145)), "x would be larger than 256 KB."],
  [op("x", "create", "a\0b"), "x is not plain text."],
  [op("x", "create", "ghp_" + "a".repeat(20)), "x contains what looks like a credential."],
])("says which edit was refused and why: %j", async (item, reason) => {
  const edits = [op("fine", "create", "x x"), item];
  const refused = propose(snapshot, undefined, { edits }, randomUUID());
  await expect(refused).rejects.toBeInstanceOf(EditError);
  await expect(refused).rejects.toThrow("Edit 2: " + reason);
});

it("replays only the proposed GitLab batch and rejects inconsistent trees, stale drafts and tampering", async () => {
  const source = {
    ...snapshot,
    tree: async (dir: string) =>
      dir ? { entries: [], truncated: false } : snapshot.tree("", false),
  };
  const batch = async (edits: Edits["edits"], draft?: ExecutionClaim["draft"]) => {
    const edit = { edits };
    const proposal = await propose(source, draft, edit, randomUUID());
    return {
      edit,
      proposal,
      draft,
      draftRevision: draft?.id,
      digest: draft?.digest,
      revision,
      operation: { command: "Edit files", cwd: ".", timeoutSeconds: 90 },
      repo: { scmProvider: "gitlab", readOnly: false },
    } as ExecutionClaim;
  };
  const first = await batch([
    op("bin", "rename", "tools/run"),
    op("docs/new/note", "create", "draft"),
  ]);
  expect(await replayEdit(source, first)).toBe(first.proposal!.digest);
  const next = await batch([op("tools/run", "replace", "changed", "source")], first.proposal);
  expect(await replayEdit(source, next)).toBe(next.proposal!.digest);
  // Whether it can be pushed is asked when it is.
  const unpushable = { ...first, repo: { ...first.repo, readOnly: true } };
  expect(await replayEdit(source, unpushable)).toBe(first.proposal!.digest);
  for (const invalid of [
    { ...next, digest: undefined },
    { ...next, proposal: first.proposal },
    { ...first, edit: next.edit },
    { ...first, revision: { ...revision, sha: "f".repeat(40) } },
    await batch([op("link/child", "create", "blocked")]),
    await batch([op("name", "create", "a"), op("name/child", "create", "b")]),
  ])
    await expect(replayEdit(source, invalid)).rejects.toThrow();
});

it("lets a draft be pushed after its branch moved, unless the chat pushes to that branch", () => {
  const sha = "a".repeat(40);
  const draft = (ref: string, headSha: string | null, branch?: string) =>
    ({
      base: { provider: "github", ref, sha },
      headSha,
      ...(branch && { published: { branch } }),
    }) as Draft;
  const newer = "b".repeat(40);
  expect(branchIssue(draft("main", sha))).toBeUndefined();
  expect(branchIssue(draft("main", newer))).toBeUndefined();
  expect(branchIssue(draft("main", null))).toBe("gone");
  expect(branchIssue(draft("topic", sha, "topic"))).toBeUndefined();
  expect(branchIssue(draft("topic", newer, "topic"))).toBe("moved");
});
