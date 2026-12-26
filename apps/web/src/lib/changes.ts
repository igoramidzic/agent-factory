/** What the changes panel shows, worked out from the files the API lists. */
import type { ChatRepository, FileDiff, Publication } from "@af/core/api-contract";

export interface ChangeCounts {
  files: number;
  additions: number;
  deletions: number;
}

export interface TreeFolder {
  kind: "folder";
  /** Its path from the root. Unique in the tree. */
  path: string;
  /** Folders that hold nothing but one folder are shown as one: `src/lib`. */
  name: string;
  children: TreeNode[];
}
export interface TreeFile {
  kind: "file";
  name: string;
  file: FileDiff;
}
export type TreeNode = TreeFolder | TreeFile;

const byName = new Intl.Collator("en", { numeric: true });

function tidy(nodes: TreeNode[]): TreeNode[] {
  return nodes
    .map((node) => {
      if (node.kind === "file") return node;
      let folder = node;
      for (;;) {
        const only = folder.children.length === 1 ? folder.children[0] : undefined;
        if (only?.kind !== "folder") break;
        folder = { ...only, name: `${folder.name}/${only.name}` };
      }
      return { ...folder, children: tidy(folder.children) };
    })
    .sort((a, b) =>
      a.kind === b.kind ? byName.compare(a.name, b.name) : a.kind === "folder" ? -1 : 1,
    );
}

/** The files in their folders, folders first. */
export function fileTree(files: readonly FileDiff[]): TreeNode[] {
  const root: TreeNode[] = [];
  const folders = new Map<string, TreeFolder>();
  for (const file of files) {
    const parts = file.path.split("/");
    const name = parts.pop()!;
    let siblings = root;
    let path = "";
    for (const part of parts) {
      path = path ? `${path}/${part}` : part;
      let folder = folders.get(path);
      if (!folder) {
        folder = { kind: "folder", path, name: part, children: [] };
        folders.set(path, folder);
        siblings.push(folder);
      }
      siblings = folder.children;
    }
    siblings.push({ kind: "file", name, file });
  }
  return tidy(root);
}

/** The files from top to bottom of the tree, so that the diffs follow the same order. */
export function inTreeOrder(nodes: readonly TreeNode[]): FileDiff[] {
  return nodes.flatMap((node) => (node.kind === "file" ? [node.file] : inTreeOrder(node.children)));
}

export function countChanges(files: readonly FileDiff[]): ChangeCounts {
  return files.reduce(
    (sum, file) => ({
      files: sum.files + 1,
      additions: sum.additions + file.additions,
      deletions: sum.deletions + file.deletions,
    }),
    { files: 0, additions: 0, deletions: 0 },
  );
}

export const sameRepository = (a: ChatRepository, b: ChatRepository) =>
  a.tla === b.tla && a.repo === b.repo;

const PUBLISHING: readonly Publication["phase"][] = [
  "preparing",
  "queued",
  "pushing",
  "pushed",
  "creating",
  "finishing",
  "reconciling",
];

/** The service is still at it. */
export const publishing = (publication?: Pick<Publication, "phase">) =>
  !!publication && PUBLISHING.includes(publication.phase);

export interface DiffLine {
  kind: "hunk" | "context" | "added" | "removed" | "note";
  old: number | undefined;
  new: number | undefined;
  text: string;
}

/** The lines of a file's hunks, numbered on both sides. */
export function diffLines(diff: string): DiffLine[] {
  if (!diff) return [];
  let before = 0;
  let after = 0;
  return diff.split("\n").map((line): DiffLine => {
    const text = line.slice(1).replace(/\r$/, "");
    switch (line[0]) {
      case "@": {
        const [, old, next, where] = /^@@ -(\d+)\S* \+(\d+)\S* @@ ?(.*)$/.exec(line) ?? [];
        before = Number(old ?? 0);
        after = Number(next ?? 0);
        return { kind: "hunk", old: undefined, new: undefined, text: where ?? "" };
      }
      case "+":
        return { kind: "added", old: undefined, new: after++, text };
      case "-":
        return { kind: "removed", old: before++, new: undefined, text };
      case "\\":
        return { kind: "note", old: undefined, new: undefined, text: text.trim() };
      default:
        return { kind: "context", old: before++, new: after++, text };
    }
  });
}
