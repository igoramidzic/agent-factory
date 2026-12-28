import {
  mentionablePlugins,
  type DictationFiles,
  type RepositoryFilesQuery,
} from "@af/core/api-contract";
import { useQueries } from "@tanstack/react-query";
import { useWorkspaceCatalog } from "@/hooks/use-workspace";
import { repoRefLabel } from "@/lib/projects";
import { useSession } from "@/lib/session";

type Ref = { tla: string; repo: string; baseBranch?: string | undefined };
export type FileScope =
  | { repositories: Ref[]; task?: { taskId: string; version: number; revision: number } }
  | { paths: string[] };

export function mentionAt(value: string, caret: number) {
  const match = /(?:^|[\s(])@([^\s@"]*)$/u.exec(value.slice(0, caret));
  if (!match) return;
  const query = match[1]!;
  if (
    query.startsWith("[") &&
    mentionablePlugins.some((id) => query.toLowerCase().startsWith("[" + id + "]"))
  )
    return;
  return { start: caret - query.length - 1, end: caret, query };
}

export interface FileSuggestion {
  name: string;
  title: string;
  label: string;
  repository?: boolean;
}

const qualified = (ref: Ref) => repoRefLabel(ref) + "/";
/** The files of one of the chat's repositories, or of a repository that no chat has yet. */
const filesOf = (
  { tla, repo, baseBranch }: Ref,
  source: number,
  task: { taskId: string; version: number } | undefined,
): RepositoryFilesQuery =>
  task
    ? { taskId: task.taskId, version: task.version, source }
    : { tla, repo, ...(baseBranch && { baseBranch }) };

/** Where a file that someone names out loud can be, with paths as the file menu writes them. */
export function dictationFiles(scope: FileScope | undefined): DictationFiles {
  if (!scope || !("repositories" in scope)) return [];
  return scope.repositories
    .slice(0, 5)
    .map((ref, i) => ({ query: filesOf(ref, i, scope.task), prefix: i > 0 ? qualified(ref) : "" }));
}

const limit = 50;
const maxCatalogTrees = 8;

/** Rank exact names before prefixes, substrings and directory matches. */
function matchFiles(groups: { prefix: string; paths: string[] }[], query: string) {
  const lower = query.toLowerCase();
  const qualifiedGroup = groups.find(
    ({ prefix }) => prefix && lower.startsWith(prefix.toLowerCase()),
  );
  const sources = qualifiedGroup ? [qualifiedGroup] : groups;
  const needle = lower.slice(qualifiedGroup?.prefix.length ?? 0);
  const ranks: FileSuggestion[][] = [[], [], [], []];
  // Interleave repositories so a large working tree can't fill the menu on its own.
  const rows = Math.max(0, ...sources.map(({ paths }) => paths.length));
  for (let i = 0; i < rows; i++) {
    for (const { prefix, paths } of sources) {
      const path = paths[i];
      if (!path || !path.toLowerCase().includes(needle)) continue;
      const name = prefix + path;
      const split = path.lastIndexOf("/") + 1;
      const title = path.slice(split);
      const file = title.toLowerCase();
      const rank =
        file === needle ? 0 : file.startsWith(needle) ? 1 : file.includes(needle) ? 2 : 3;
      const bucket = ranks[rank]!;
      if (bucket.length < limit)
        bucket.push({ name, title, label: name.substring(0, name.lastIndexOf("/")) });
      if (!needle && bucket.length === limit) return bucket;
    }
  }
  return ranks.flat().slice(0, limit);
}

/** Fetch once per selected repository while typing. The prompt stays in the browser. */
export function useFileSuggestions(scope: FileScope | undefined, query: string | undefined) {
  const { user, client } = useSession();
  const active = scope && !!query;
  const selected = scope && "repositories" in scope ? scope.repositories : [];
  const browse = active && "repositories" in scope && !selected.length;
  const catalog = useWorkspaceCatalog(!!browse);
  const choices = browse
    ? (catalog.data?.tlas.flatMap(({ key: tla, repos }) =>
        repos.map(({ name: repo }) => ({ tla, repo })),
      ) ?? [])
    : selected;
  // Avoid opening every repository in a large catalog. Narrow to one by name first.
  const choose = browse && choices.length > maxCatalogTrees;
  const sources = choose
    ? choices.filter((ref) => query.toLowerCase().startsWith(qualified(ref).toLowerCase()))
    : choices;
  const task = !browse && scope && "task" in scope ? scope.task : undefined;
  const results = useQueries({
    queries: (active ? sources : []).map((ref, source) => {
      const request = filesOf(ref, source, task);
      return {
        queryKey: ["repository-files", user.id, request, task?.revision],
        queryFn: () => client.repositoryFiles(request),
        retry: false,
        staleTime: 15000,
        gcTime: 60000,
        refetchOnWindowFocus: false,
      };
    }),
  });
  if (!scope || query === undefined) return;
  if (!query) return { matches: [], status: "Type to search files" };
  if (browse && catalog.isPending) return { matches: [], status: "Loading repositories…" };
  if (browse && catalog.isError) return { matches: [], status: "Could not load repositories." };
  if (choose && !sources.length) {
    const matches = choices
      .filter((ref) => qualified(ref).toLowerCase().includes(query.toLowerCase()))
      .slice(0, limit)
      .map((ref) => {
        const label = repoRefLabel(ref);
        const split = label.lastIndexOf("/");
        return {
          name: qualified(ref),
          title: label.slice(split + 1),
          label: label.slice(0, split),
          repository: true,
        };
      });
    return {
      matches,
      repositories: true,
      status: matches.length ? "Choose a repository to see files" : "No matching repositories",
    };
  }
  const groups =
    "paths" in scope
      ? [{ prefix: "", paths: scope.paths }]
      : results.map(({ data }, i) => ({
          prefix: browse || i > 0 ? qualified(sources[i]!) : "",
          paths: data?.paths ?? [],
        }));
  const matches = matchFiles(groups, query);
  let status: string | undefined;
  if (results.some((r) => r.isPending)) status = "Loading files…";
  else if (results.some((r) => r.isError))
    status = matches.length
      ? "Some repositories are unavailable."
      : "Could not load files. Dismiss and search again to retry.";
  else if (!groups.length) status = "Choose a project with a repository to see files.";
  else if (results.some((r) => r.data?.truncated))
    status = matches.length
      ? "Only part of the file list is available."
      : "No matches in the available files.";
  else if (!matches.length) status = "No matching files";
  return { matches, status };
}
