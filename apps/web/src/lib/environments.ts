import type { CatalogResponse, WorkspaceEnvironment } from "@af/core/api-contract";
import type { SelectedRepo } from "@/lib/drafts";

export const profileLabel: Record<WorkspaceEnvironment["profile"], string> = {
  auto: "Automatic",
  node: "Node.js",
  dotnet: ".NET",
  python: "Python",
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
export function repoLabel(choice: SelectedRepo) {
  return choice.ref?.repo.includes("/") ? choice.ref.repo : choiceName(choice);
}
