/** A commit of a test case, read as if it were on a code host. */

import { createHash } from "node:crypto";
import type { RepositoryAccess } from "@af/core";
import type { Files } from "./bundle";

const sha1 = (text: string) => createHash("sha1").update(text).digest("hex");
const parent = (path: string) => path.split("/").slice(0, -1).join("/");

/** `read` gets the paths of the files that somebody opened. */
export function repositoryOf(files: Files): { access: RepositoryAccess; read: Set<string> } {
  const listed = Object.entries(files)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([path, text]) => {
      const bytes = Buffer.from(text);
      // As Git names it, so that an unchanged file has one name in both commits.
      return { path, bytes, id: sha1(`blob ${bytes.length}\0${text}`) };
    });
  const folders = new Set(
    listed.flatMap(({ path }) => {
      const parts = path.split("/").slice(0, -1);
      return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
    }),
  );
  const entries = [
    ...[...folders].map((path) => ({ path, mode: "040000", id: sha1(`tree ${path}`) })),
    ...listed.map(({ path, bytes, id }) => ({ path, mode: "100644", id, size: bytes.length })),
  ];
  const blobs = new Map(listed.map((file) => [file.id, file]));
  const sha = sha1(listed.map(({ id, path }) => `${id} ${path}`).join("\n"));
  const read = new Set<string>();
  return {
    read,
    access: {
      open: async () => ({
        revision: { provider: "gitlab", ref: sha, sha },
        tree: async (directory, recursive) => ({
          entries: entries.filter(({ path }) =>
            recursive ? !directory || path.startsWith(directory + "/") : parent(path) === directory,
          ),
          truncated: false,
        }),
        async blob(id) {
          const blob = blobs.get(id);
          if (!blob) throw new Error("This commit has no such file.");
          read.add(blob.path);
          return blob.bytes;
        },
      }),
      authorize: async () => {},
      resolve: async (ref) => ({ provider: "gitlab", ref, sha }),
    },
  };
}
