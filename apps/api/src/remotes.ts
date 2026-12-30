/** Where a repository of the catalog is, whichever way its address is written. */

import type { Repo } from "@af/core";
import { githubProject } from "@af/scm-git";
import { projectPath } from "@af/scm-gitlab";

type Remote = Pick<Repo, "scmProvider" | "slug">;

/** `owner/name` on GitHub, also of a plain git clone URL. Undefined: it is not there. */
export function githubPath({ scmProvider, slug }: Remote): string | undefined {
  const cloned = scmProvider === "git" && /^(https:\/\/github\.com\/|git@github\.com:)/i.test(slug);
  if (scmProvider !== "github" && !cloned) return;
  try {
    return githubProject(slug.replace(/^git@github\.com:/i, ""));
  } catch {
    return undefined;
  }
}

/** `group/project` on this GitLab, also of a plain git clone URL. Undefined: it is not there. */
export function gitlabPath({ scmProvider, slug }: Remote, instance: string): string | undefined {
  if (scmProvider !== "gitlab" && scmProvider !== "git") return;
  try {
    if (scmProvider === "git") {
      const host = /^git@([^:]+):/.exec(slug)?.[1] ?? new URL(slug).hostname;
      if (host.toLowerCase() !== new URL(instance).hostname) return;
    }
    return projectPath(slug, instance);
  } catch {
    // A path on this machine, for one.
    return undefined;
  }
}
