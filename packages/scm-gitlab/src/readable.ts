/** Which of many projects one token can read, in few requests. */

import { createGitLabApi, ScmError } from "./api";
import { groupFilter, type GitLabDirectoryOptions } from "./directory";

export interface GitLabReadableProject {
  id: string;
  /** As it is called now. It can have been moved since its ID was noted. */
  path: string;
  canPush: boolean;
}

/** GitLab's largest page, and how many of them are asked for at the same time. */
const PAGE = 100;
const AT_ONCE = 5;
const GLOBAL_ID = "gid://gitlab/Project/";
const READABLE = `query($ids: [ID!]) {
  projects(ids: $ids, first: ${PAGE}) {
    nodes { id fullPath archived userPermissions { downloadCode pushCode } }
  }
}`;
interface Reply {
  data?: {
    projects: {
      /** Without those that the token cannot see. */
      nodes: {
        id: string;
        fullPath: string;
        archived: boolean;
        userPermissions: { downloadCode: boolean; pushCode: boolean };
      }[];
    } | null;
  };
  errors?: unknown[];
}

/** Those of these projects whose code the token can read. Fails rather than leave one out. */
export async function readableGitLabProjects(
  options: GitLabDirectoryOptions,
  ids: readonly string[],
): Promise<GitLabReadableProject[]> {
  const api = createGitLabApi(options);
  const inGroups = groupFilter(options.groups);
  const pages = Array.from({ length: Math.ceil(ids.length / PAGE) }, (_, page) =>
    ids.slice(page * PAGE, (page + 1) * PAGE).map((id) => GLOBAL_ID + id),
  );
  const found: GitLabReadableProject[] = [];
  const read = async () => {
    for (let page = pages.pop(); page; page = pages.pop()) {
      const { data, errors } = await api.request<Reply>(
        "could not check project access",
        "POST",
        "/graphql",
        { query: READABLE, variables: { ids: page } },
      );
      if (!data?.projects || errors?.length)
        throw new ScmError("GitLab could not check project access.");
      for (const { id, fullPath, archived, userPermissions } of data.projects.nodes)
        if (userPermissions.downloadCode && inGroups(fullPath))
          found.push({
            id: id.slice(GLOBAL_ID.length),
            path: fullPath,
            canPush: userPermissions.pushCode && !archived,
          });
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, read));
  return found;
}
