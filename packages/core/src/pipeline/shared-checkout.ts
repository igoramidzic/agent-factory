/**
 * A chat with several repositories has all of them in one folder, side by side. The agent names a
 * file by its path there, and everything kept about it stays with its own repository.
 */

import type { ChatSource, Task } from "../domain";
import { editablePath } from "./drafts";
import type { ExecutionClaim, RepositoryCheckout } from "../ports/execution";
import type { PipelineState } from "./state";

/** What a path in a command can hold, without a first character that reads as something else. */
const plain = (name: string) =>
  name.replace(/[^\w.@+-]+/g, "-").replace(/^[^\w@]+|-+$/g, "") || "repository";

/**
 * The folder of each repository, by its name, such as `app` for `TEAM/app`. Where two would share
 * one, both have their team in front, as has one that is called like something nobody may read or edit. It
 * depends on nothing but the names, whatever their order.
 */
export function repositoryFolders(names: readonly string[]): Map<string, string> {
  const folders = new Map(names.map((name) => [name, plain(name.split("/").at(-1)!)]));
  const uses = (folder: string) =>
    [...folders.values()].filter((other) => other.toLowerCase() === folder.toLowerCase()).length;
  const taken = names.filter(
    (name) => uses(folders.get(name)!) > 1 || !editablePath(folders.get(name)!),
  );
  for (const name of taken) folders.set(name, plain(name));
  // Two names can differ in nothing that a folder keeps.
  for (const name of [...names].sort())
    for (let i = 2, folder = folders.get(name)!; uses(folders.get(name)!) > 1; i++)
      folders.set(name, folder + "-" + i);
  return folders;
}

/** Where a path of the shared folder leads. Undefined: to none of the repositories in it. */
export function locate<P extends { folder: string }>(
  places: readonly P[],
  path: string,
): { place: P; path: string } | undefined {
  const [only] = places;
  if (only && !only.folder) return { place: only, path };
  const clean = path.replace(/^(?:\.?\/)+/, "").replace(/\/+$/, "");
  const [folder] = clean.split("/", 1);
  const place = places.find((place) => place.folder === folder);
  return place && { place, path: clean.slice(place.folder.length + 1) };
}

/** A file of a repository, as the chat names it. */
export const inFolder = (folder: string | undefined, path: string) =>
  folder ? (path ? folder + "/" + path : folder) : path;

/** What a command's box holds. A chat with one repository has the box to itself. */
export const checkoutsOf = ({
  checkouts,
  repo,
  revision,
  draft,
}: ExecutionClaim): RepositoryCheckout[] => checkouts ?? [{ folder: "", repo, revision, draft }];

const BEFORE = String.raw`(?:^|[\s"'\`=:(;&|])`;
const HERE = String.raw`\$\{?PWD\}?/`;
/** A bare name can be any word, unless it follows `cd` or an option such as `-C` or `--prefix`. */
const TAKES_FOLDER = String.raw`(?:cd|pushd|--?[a-zA-Z][\w-]*)(?:\s+--)?[\s=]+["']?`;

/**
 * The repositories whose dependencies a command can need: the one it starts in, and those whose
 * folder it names as a path. That it may only look at a file there is not told apart.
 */
export function worksIn<P extends { folder: string }>(
  places: readonly P[],
  { command, cwd }: { command: string; cwd: string },
): P[] {
  const start = locate(places, cwd)?.place;
  return places.filter((place) => {
    if (place === start) return true;
    const name = place.folder.replace(/[.+]/g, "\\$&");
    // Inside a repository, only a path that leaves it leads to another.
    const lead = start
      ? String.raw`${BEFORE}(?:${HERE})?(?:\.\./)+`
      : String.raw`(?:${BEFORE}(?:(?:${HERE}|\.\.?/)+|(?=${name}/))|${BEFORE}${TAKES_FOLDER})`;
    return new RegExp(lead + name + String.raw`(?![\w.+-])`).test(command);
  });
}

/**
 * What a turn has beside the repository the chat is recorded in. A review fix is allowed in that
 * one alone.
 */
export const sourcesBeside = (
  { options }: Pick<Task, "options">,
  { reviewFix, turn }: Pick<PipelineState, "reviewFix" | "turn">,
): ChatSource[] => (reviewFix?.turn === turn ? [] : (options.contextRepos ?? []));
