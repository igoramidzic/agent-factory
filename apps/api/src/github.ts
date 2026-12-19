import type { AccountStore, DirectoryStore, GitHubStatusResponse } from "@af/core";
import { githubDirectory, githubProject } from "@af/scm-git";
import { HttpError } from "./errors";

type Store = Pick<DirectoryStore, "listCatalogForUser"> & Pick<AccountStore, "syncWorkspace">;

async function fromGitHub<T>(load: () => Promise<T>) {
  try {
    return await load();
  } catch {
    throw new HttpError(
      502,
      "github_unavailable",
      "GitHub is unavailable. Check gh auth status on the local machine and retry.",
    );
  }
}

export function createGitHubConnect(store: Store, directory = githubDirectory) {
  return {
    status: (): Promise<GitHubStatusResponse> => fromGitHub(() => directory.status()),
    async add(userId: string, slug: string) {
      const project = await fromGitHub(() => directory.get(slug));
      if (project.slug.toLowerCase() !== slug.toLowerCase())
        throw new HttpError(
          409,
          "github_renamed",
          "Repository renamed. Refresh and select it again.",
        );
      const catalog = await store.listCatalogForUser(userId);
      // Catalog entries win, including read-only restrictions and verification commands.
      for (const tla of catalog) {
        for (const repo of tla.repos) {
          if (
            repo.scmProvider !== "github" &&
            !(
              repo.scmProvider === "git" &&
              /^(https:\/\/github\.com\/|git@github\.com:)/i.test(repo.slug)
            )
          )
            continue;
          let path;
          try {
            path = githubProject(repo.slug.replace(/^git@github\.com:/i, ""));
          } catch {
            continue;
          }
          if (path.toLowerCase() === slug.toLowerCase()) return { tla: tla.key, repo: repo.name };
        }
      }
      if (project.archived || !project.canPush || !project.defaultBranch)
        throw new HttpError(
          403,
          "github_unwritable",
          "Choose a writable GitHub repository with a default branch.",
        );
      await store.syncWorkspace({
        userId,
        provider: "github",
        key: "github",
        name: "GitHub",
        append: true,
        repos: [
          {
            name: project.slug,
            slug: project.slug,
            description: project.description,
            defaultBranch: project.defaultBranch,
          },
        ],
      });
      const workspace = (await store.listCatalogForUser(userId)).find(
        (t) =>
          t.settings.scmProvider === "github" &&
          t.key.startsWith("github") &&
          t.repos.some((r) => r.slug.toLowerCase() === slug.toLowerCase()),
      );
      if (!workspace)
        throw new HttpError(409, "github_unavailable", "Refresh and select the repository again.");
      return { tla: workspace.key, repo: project.slug };
    },
  };
}
