import type { CatalogResponse, WorkspaceEnvironment } from "@af/core/api-contract";
import type { SelectedRepo } from "@/lib/drafts";

export type DependencyAccess = NonNullable<WorkspaceEnvironment["dependencyAccess"]>;

export const dependencyOptions = [
  {
    value: "public",
    title: "Public packages",
    detail:
      "The runner can download dependencies before tests if allowed. Public registries can see package names and versions.",
  },
  {
    value: "offline",
    title: "Offline only",
    detail: "Use dependencies from the image or checkout.",
  },
  {
    value: "approved",
    title: "Approved pnpm mirror",
    detail: "Let the runner fetch an approved bundle for this lockfile if a mirror is configured.",
  },
] as const;

export const profileLabel: Record<WorkspaceEnvironment["profile"], string> = {
  auto: "Automatic",
  node: "Node.js",
  dotnet: ".NET",
  python: "Python",
  rust: "Rust",
  go: "Go",
  universal: "Universal",
};

export function environmentChoices(environment: WorkspaceEnvironment, catalog: CatalogResponse) {
  return environment.repositories.map((ref): SelectedRepo => {
    const team = catalog.tlas.find((entry) => entry.key === ref.tla);
    const repo = team?.repos.find((entry) => entry.name === ref.repo);
    // Keep unavailable refs visible for removal. Never substitute a same-named repo.
    return {
      ref,
      slug: repo?.slug ?? "",
      ...(repo?.scmProvider === "github" && { provider: "github" }),
    };
  });
}

export function targetFirst(choices: SelectedRepo[], index: number) {
  return [choices[index]!, ...choices.filter((_, i) => i !== index)];
}

export function choiceName(choice: SelectedRepo) {
  return choice.ref ? choice.ref.tla + "/" + choice.ref.repo : choice.slug;
}

/**
 * A repository as people read it: a connected host's "owner/repo" without the
 * workspace key in front, or the catalog's "team/repo" otherwise.
 */
export function repoRefLabel({ tla, repo }: NonNullable<SelectedRepo["ref"]>) {
  return repo.includes("/") ? repo : tla + "/" + repo;
}

export function repoLabel(choice: SelectedRepo) {
  return choice.ref ? repoRefLabel(choice.ref) : choice.slug;
}
