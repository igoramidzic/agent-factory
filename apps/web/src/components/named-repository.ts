import type { AgentFactoryClient } from "@af/client/browser";
import type { CatalogResponse } from "@af/core/api-contract";
import { groupRepos, repositoryLabel, type RepoChoice } from "./repo-picker";

function names(choice: RepoChoice) {
  const { ref, slug } = choice;
  return [repositoryLabel(choice), slug, ref?.repo, ref && ref.tla + "/" + ref.repo].map((name) =>
    name?.toLowerCase(),
  );
}

// Only infer scope from the user's current, direct request. A suggestion in
// history or a repository mentioned in a question must never start work.
export async function namedRepository(
  client: AgentFactoryClient,
  text: string,
  current?: CatalogResponse,
) {
  const request = text.trim().toLowerCase();
  if (
    !/^(?:(?:can|could|would) you )?(?:please )?(?:add|write|implement|fix|update|change|remove|refactor|create|run|test|build)\b/.test(
      request,
    ) ||
    /[\r\n]|\b(?:or|instead|except|not|without|from|between|across)\b/.test(request)
  )
    return;
  const words = request.match(/[\w./-]+/g)?.map((word) => word.replace(/\.+$/, "")) ?? [];
  const named = words.find((word, index) => {
    const previous = words[index - 1];
    if (
      !previous ||
      word.length < 2 ||
      /^(the|this|that|my|our|your|an|in|to|for|on|and)$/.test(word)
    )
      return false;
    return /^(in|to|for|on|inside|repo|repository)$/.test(previous);
  });
  const target =
    named ??
    request.match(/^(?:test|build|fix|update|refactor) +([\w./-]+)/)?.[1]?.replace(/\.+$/, "");
  if (!target || target.length < 2 || target.length > 200) return;
  const catalog = current ?? (await client.catalog());
  if (!catalog.chatWorkspace || !catalog.executionAvailable || !catalog.editingAvailable) return;
  const github = catalog.githubAvailable ? await client.githubStatus() : undefined;
  const gitlab = catalog.chatGitLabDiscovery
    ? await client.gitlabStatus({ search: target.split("/").at(-1)! })
    : undefined;
  // GitLab status searches only the target and returns at most 50 projects.
  // A full page or a second possible target leaves uniqueness unresolved.
  if (gitlab && (gitlab.problem || gitlab.projects.length >= 50 || /\band\b/.test(request))) return;
  const groups = groupRepos({ tasks: [], catalog, github, gitlab, search: "" });
  const matches = groups
    .flatMap((group) => group.choices)
    .filter((choice) => names(choice).some((name) => name && words.includes(name)));
  const [choice] = matches;
  if (matches.length !== 1 || !choice || choice.blocked) return;
  // The picker prefers saved entries even when GitHub access has since changed.
  if (choice.provider === "github" && choice.ref) {
    const project = github?.projects.find((p) => "github:" + p.slug.toLowerCase() === choice.key);
    if (!project?.canPush || project.archived || !project.defaultBranch) return;
  }
  const saved = catalog.tlas
    .flatMap((tla) => tla.repos)
    .filter((repo) => repo.slug.toLowerCase() === choice.slug.toLowerCase());
  if (saved.length > 1 || saved[0]?.readOnly) return;
  return names(choice).includes(target) ? choice : undefined;
}
