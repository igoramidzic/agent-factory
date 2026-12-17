import type { FileDiff } from "@af/core/api-contract";
import { expect, it } from "vitest";
import { applyEvent, buildTimeline, emptyActivity } from "../src/lib/activity";
import { diffLines, fileTree, inTreeOrder, type TreeNode } from "../src/lib/changes";

const file = (path: string): FileDiff => ({
  path,
  oldPath: null,
  status: "modified",
  binary: false,
  additions: 1,
  deletions: 0,
  diff: "",
});
const names = (nodes: readonly TreeNode[]): unknown[] =>
  nodes.map((node) => (node.kind === "file" ? node.name : [node.name, names(node.children)]));

it("groups files in folders, joins folders that hold only a folder, and puts folders first", () => {
  const tree = fileTree(
    [
      "README.md",
      "src/lib/deep/b10.ts",
      "src/lib/deep/b9.ts",
      "apps/web/a.ts",
      "apps/api/a.ts",
    ].map(file),
  );
  expect(names(tree)).toEqual([
    [
      "apps",
      [
        ["api", ["a.ts"]],
        ["web", ["a.ts"]],
      ],
    ],
    ["src/lib/deep", ["b9.ts", "b10.ts"]],
    "README.md",
  ]);
  expect(inTreeOrder(tree).map(({ path }) => path)).toEqual([
    "apps/api/a.ts",
    "apps/web/a.ts",
    "src/lib/deep/b9.ts",
    "src/lib/deep/b10.ts",
    "README.md",
  ]);
});

it("numbers lines on both sides, across hunks", () => {
  const diff = [
    "@@ -3,2 +3,2 @@ function a() {",
    " same",
    "---- gone",
    "++++ here",
    "@@ -20 +20,2 @@",
    "-x",
    "\\ No newline at end of file",
    "+x",
    "+",
  ].join("\n");
  expect(diffLines(diff).map((line) => [line.kind, line.old, line.new, line.text])).toEqual([
    ["hunk", undefined, undefined, "function a() {"],
    ["context", 3, 3, "same"],
    ["removed", 4, undefined, "--- gone"],
    ["added", undefined, 4, "+++ here"],
    ["hunk", undefined, undefined, ""],
    ["removed", 20, undefined, "x"],
    ["note", undefined, undefined, "No newline at end of file"],
    ["added", undefined, 20, "x"],
    ["added", undefined, 21, ""],
  ]);
  expect(diffLines("")).toEqual([]);
});

it("takes the size of the change from its event and keeps that event out of the history", () => {
  const event = {
    taskId: "t",
    seq: 1,
    type: "task.log" as const,
    createdAt: "2026-12-17",
    payload: { kind: "changes", message: "x", files: 2, additions: 5, deletions: 1 },
  };
  expect(applyEvent(emptyActivity(), event).changes).toEqual({
    files: 2,
    additions: 5,
    deletions: 1,
  });
  expect(buildTimeline([event])).toEqual([]);
});
