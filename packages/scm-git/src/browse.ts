/** Owners and their repositories, as the account of the GitHub CLI sees them. */

import type { HostBrowser } from "@af/core";
import { githubDirectory } from "./github";

/** GitHub lists all of them at once, which takes a while. */
const KEPT_MS = 60_000;
const FOUND = 50;

const byName = (one: string, other: string) => one.localeCompare(other);

export function githubBrowser(
  directory: Pick<typeof githubDirectory, "status"> = githubDirectory,
): HostBrowser {
  let known: { at: number; slugs: Promise<string[]> } | undefined;
  function all() {
    if (known && Date.now() - known.at < KEPT_MS) return known.slugs;
    const slugs = directory
      .status()
      .then(({ projects }) =>
        projects.flatMap(({ slug, archived }) => (archived ? [] : [slug])).sort(byName),
      );
    const asked = { at: Date.now(), slugs };
    known = asked;
    // A failure is not worth keeping.
    slugs.catch(() => {
      if (known === asked) known = undefined;
    });
    return slugs;
  }
  const owners = (slugs: string[]) => [...new Set(slugs.map((slug) => slug.split("/")[0]!))];
  return {
    async open(owner) {
      const slugs = await all();
      if (owner === null) return { groups: owners(slugs), repositories: [], partial: false };
      const start = owner.toLowerCase() + "/";
      const repositories = slugs.filter((slug) => slug.toLowerCase().startsWith(start));
      return { groups: [], repositories, partial: false };
    },
    async find(text) {
      const has = (path: string) => path.toLowerCase().includes(text.toLowerCase());
      const slugs = await all();
      const repositories = slugs.filter(has);
      return {
        groups: owners(slugs).filter(has),
        repositories: repositories.slice(0, FOUND),
        partial: repositories.length > FOUND,
      };
    },
  };
}
