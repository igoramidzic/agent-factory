import type { CatalogResponse, Project } from "@af/core/api-contract";
import type { SelectedRepo } from "@/lib/drafts";

/** The most characters a project's instructions can have. */
export const INSTRUCTIONS_LIMIT = 16000;

export const profileLabel: Record<Project["profile"], string> = {
  auto: "Automatic",
  node: "Node.js",
  dotnet: ".NET",
  python: "Python",
  rust: "Rust",
  go: "Go",
  universal: "Universal",
};

/** Whether chats can belong to projects here. */
export const projectsAvailable = (catalog: CatalogResponse | undefined) =>
  !!catalog?.projects && !!catalog.workspaceEnvironments && !!catalog.chatWorkspace;

export function projectChoices(project: Project, catalog: CatalogResponse) {
  return project.repositories.map((ref): SelectedRepo => {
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

/** A project while it is being filled in. */
export interface ProjectValues {
  name: string;
  instructions: string;
  choices: SelectedRepo[];
  /** Which of the choices new chats work in. */
  target: number;
  profile: Project["profile"];
}

export const projectValues = (
  project: Project | undefined,
  catalog: CatalogResponse,
): ProjectValues => ({
  name: project?.name ?? "",
  instructions: project?.instructions ?? "",
  choices: project ? projectChoices(project, catalog) : [],
  target: 0,
  profile: project?.profile ?? "auto",
});

/** Only a name is required. What repositories there are must be usable, one of them first. */
export const canSaveProject = ({ name, choices, target }: ProjectValues) =>
  !!name.trim() && (!choices.length || !!choices[target]) && choices.every((repo) => !!repo.slug);

/** Whether these are the project's own repositories, in any order. */
export function ownRepositories(project: Project, choices: readonly SelectedRepo[]) {
  return (
    choices.length === project.repositories.length &&
    project.repositories.every(({ tla, repo }) =>
      choices.some(({ ref }) => ref?.tla === tla && ref.repo === repo),
    )
  );
}

/**
 * What a new chat in this project works with. The draft can put another of the project's
 * repositories first. Once the project has others, those are what the chat gets.
 */
export function draftRepositories(
  project: Project | undefined,
  drafted: SelectedRepo[],
  catalog: CatalogResponse | undefined,
) {
  if (!project || !catalog) return drafted;
  const own = projectChoices(project, catalog);
  const current = ownRepositories(project, drafted);
  return current && drafted.every(({ slug }) => own.some((repo) => repo.slug === slug))
    ? drafted
    : own;
}

export function targetFirst(choices: SelectedRepo[], index: number) {
  return choices[index] ? [choices[index], ...choices.filter((_, i) => i !== index)] : choices;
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

/** Projects by what they are called and what they work in. */
export function searchProjects(projects: Project[] | undefined, search: string) {
  const needle = search.trim().toLowerCase();
  return (projects ?? []).filter(
    ({ name, repositories }) =>
      name.toLowerCase().includes(needle) ||
      repositories.some(({ tla, repo }) => (tla + "/" + repo).toLowerCase().includes(needle)),
  );
}
