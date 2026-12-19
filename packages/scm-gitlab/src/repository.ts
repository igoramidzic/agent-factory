import {
  directRead,
  type ProviderRequest,
  commitShaSchema,
  gitlabProjectPathSchema,
  MAX_FILE_BYTES,
  RepositoryError,
  repositoryRefSchema,
  type RepositorySnapshot,
  type RepositoryTree,
} from "@af/core";
import { type GitLabApiOptions } from "./api";
import { projectPath } from "./gitlab";

/** Bound the decoded response too, including chunked and compressed replies. */
async function bounded(response: Response, limit: number) {
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw new RepositoryError(response.ok ? "size" : "unavailable");
  }
  const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    length += value.length;
    if (length > limit) {
      await reader.cancel();
      throw new RepositoryError("size");
    }
    chunks.push(value);
  }
}

export async function openGitLabRepository(
  options: GitLabApiOptions,
  slug: string,
  requested: string | undefined,
  signal: AbortSignal,
  request: ProviderRequest = directRead,
): Promise<RepositorySnapshot> {
  const project = gitlabProjectPathSchema.parse(projectPath(slug, options.url));
  const base = options.url.replace(/\/+$/, "") + "/api/v4/projects/" + encodeURIComponent(project);
  const read = async (path: string, limit: number) => {
    const bytes = await request(async () =>
      bounded(
        await (options.fetch ?? fetch)(base + path, {
          method: "GET",
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
          headers: { Authorization: "Bearer " + options.token },
        }),
        limit,
      ),
    );
    if (bytes.includes(options.token)) throw new RepositoryError("size");
    return bytes;
  };
  const json = async <T>(path: string) =>
    JSON.parse((await read(path, 512 * 1024)).toString()) as T;
  const ref = repositoryRefSchema.parse(
    requested ?? (await json<{ default_branch: string }>("")).default_branch,
  );
  const full = commitShaSchema.safeParse(ref).success;
  const sha = commitShaSchema.parse(
    full
      ? (await json<{ id: string }>("/repository/commits/" + ref)).id
      : (await json<{ commit: { id: string } }>("/repository/branches/" + encodeURIComponent(ref)))
          .commit.id,
  );
  if (full && ref !== sha) throw new RepositoryError("unavailable");
  return {
    revision: { provider: "gitlab", ref, sha },
    async tree(directory, recursive) {
      const entries: RepositoryTree["entries"] = [];
      for (let page = 1; page <= 10; page++) {
        const query = new URLSearchParams({
          ref: sha,
          path: directory,
          recursive: String(recursive),
          per_page: "100",
          page: String(page),
        });
        const batch = await json<RepositoryTree["entries"]>("/repository/tree?" + query.toString());
        entries.push(...batch.slice(0, 100));
        if (batch.length < 100) return { entries, truncated: false };
      }
      return { entries, truncated: true };
    },
    blob: (id) => read("/repository/blobs/" + commitShaSchema.parse(id) + "/raw", MAX_FILE_BYTES),
  };
}
