import type { ChangedFile } from "@af/core";
import type { GitLabApiOptions } from "./api";
import { checkedPath } from "./gitlab";
import { reader } from "./requests";
import { changedFiles, type Change, type Version } from "./reviews";

/**
 * What a merge request changes, as of its newest push. GitLab keeps a version of the change for each
 * push, shortly after it, and none for a request that changes nothing.
 */
export async function readGitLabChanges(
  options: GitLabApiOptions,
  slug: string,
  number: number,
  signal: AbortSignal,
): Promise<{ head: string | null; files: ChangedFile[]; partial: boolean }> {
  const gitlab = reader(options, signal);
  const path = encodeURIComponent(checkedPath(slug, options.url));
  const versions = `/projects/${path}/merge_requests/${number}/versions`;
  const read = <T>(route: string) =>
    gitlab.request<T>("could not read the changes", "GET", versions + route);
  const [newest] = await read<Version[]>("?per_page=1");
  if (!newest) return { head: null, files: [], partial: false };
  const version = await read<Version & { diffs: Change[] }>(`/${newest.id}`);
  return { head: version.head_commit_sha, ...changedFiles(version.diffs, version) };
}
