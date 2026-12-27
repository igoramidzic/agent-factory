import { repositoryRefSchema, type CatalogResponse } from "@af/core/api-contract";
import { EFFORTS, type Effort } from "@af/core/domain";

export interface SelectedRepo {
  slug: string;
  provider?: "github";
  /** Absent until a newly selected project is added to the catalog. */
  ref?: { tla: string; repo: string } | undefined;
  /** Where work starts, unless that is the default branch. */
  branch?: string | undefined;
}

export const MAX_CONTEXT_REPOS = 4;

export interface Draft {
  model?: string;
  effort?: Effort;
  /** A specific model rather than the recommended set. */
  pinned?: boolean;
  /** Plan mode, where it was switched for the next message. */
  planning?: boolean | undefined;
  text: string;
  repo: SelectedRepo | null;
  contextRepos?: SelectedRepo[];
  /** The project the chat will belong to. */
  project?: string | undefined;
}

export const EMPTY_DRAFT: Draft = { text: "", repo: null };

export function draftKey(base: string, user: string, taskId?: string) {
  return `agent-factory.draft:${base}:${user}:${taskId ?? "new"}`;
}

function readRepo(value: unknown): SelectedRepo | null {
  if (!value || typeof value !== "object" || !("slug" in value)) return null;
  const { slug } = value;
  if (typeof slug !== "string" || !slug.trim()) return null;
  const provider =
    "provider" in value && value.provider === "github" ? { provider: "github" as const } : {};
  if (!("ref" in value)) return { slug, ...provider };
  const { ref } = value;
  if (!ref || typeof ref !== "object" || !("tla" in ref) || !("repo" in ref)) return null;
  if (typeof ref.tla !== "string" || typeof ref.repo !== "string") return null;
  const branch = "branch" in value ? repositoryRefSchema.safeParse(value.branch).data : undefined;
  return {
    slug,
    ...provider,
    ref: { tla: ref.tla, repo: ref.repo },
    ...(branch && { branch }),
  };
}

export function readDraft(key: string): Draft {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw) {
      // Projects were saved environments before, under the same IDs.
      const saved = JSON.parse(raw) as (Partial<Draft> & { environment?: { id?: string } }) | null;
      if (typeof saved?.text === "string") {
        const project = saved.project ?? saved.environment?.id;
        const repo = readRepo(saved.repo);
        const contextRepos =
          repo && Array.isArray(saved.contextRepos)
            ? saved.contextRepos
                .slice(0, MAX_CONTEXT_REPOS)
                .map(readRepo)
                .filter((r): r is SelectedRepo => !!r)
            : [];
        return {
          text: saved.text,
          repo,
          ...(contextRepos.length && { contextRepos }),
          ...(typeof project === "string" && project && { project }),
          ...(typeof saved.model === "string" && saved.model && { model: saved.model }),
          ...(EFFORTS.includes(saved.effort as Effort) && { effort: saved.effort }),
          ...(saved.pinned === true && { pinned: true }),
          ...(typeof saved.planning === "boolean" && { planning: saved.planning }),
        };
      }
    }
  } catch {
    // Storage can be disabled or contain an unreadable draft.
  }
  return EMPTY_DRAFT;
}

export function saveDraft(key: string, draft: Draft) {
  try {
    const { text, repo, project, model, pinned, planning } = draft;
    if (!text && !repo && !project && !model && !pinned && planning === undefined)
      window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(draft));
  } catch {
    // Keep editing in memory when browser storage is unavailable or full.
  }
}

/** Reject a stale selection if the same catalog name now points to a different project. */
export function selectedRef(selection: SelectedRepo, catalog: CatalogResponse) {
  const { ref, slug } = selection;
  for (const tla of catalog.tlas) {
    if (ref && tla.key !== ref.tla) continue;
    const match = tla.repos.find(
      (entry) =>
        (ref || entry.scmProvider !== "github") &&
        (!ref || entry.name === ref.repo) &&
        entry.slug.toLowerCase() === slug.toLowerCase(),
    );
    if (match) return { tla: tla.key, repo: match.name };
    // GitLab expands short names when another selected project has the
    // same basename. Follow only a unique exact path in the original TLA.
    if (ref && selection.provider !== "github") {
      const renamed = tla.repos.filter(
        (entry) => entry.scmProvider !== "github" && entry.slug === slug,
      );
      if (renamed.length === 1) return { tla: tla.key, repo: renamed[0]!.name };
    }
  }
  return null;
}
