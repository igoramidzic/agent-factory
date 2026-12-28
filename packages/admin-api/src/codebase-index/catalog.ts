/** What the pages need of all repositories at once. Kept until the index changes or nobody asks. */

import type { Provider } from "@af/codebase-index";
import type { Database } from "../database";
import type { IndexBrowser } from "./browser";

/** A repository, with what it takes to open its files where the index read them. */
export interface RepositoryRef {
  id: string;
  provider: Provider;
  slug: string;
  sha: string | null;
}

/** Each repository with the ones at the other end of its links, and how many names tie them. */
type Links = ReadonlyMap<string, ReadonlyMap<string, number>>;

export interface Catalog {
  /** Every repository that was read. */
  repositories: ReadonlyMap<string, RepositoryRef>;
  ids: string[];
  uses: Links;
  usedBy: Links;
  /** Owners and groups with more than one repository in them, and languages, to filter by. */
  groups: { name: string; count: number }[];
  languages: { name: string; count: number }[];
}

/** How long it holds that nothing changed. */
const CHECKED_MS = 2000;
/** During a run the index changes all the time. Most of the time is then left for other work. */
const REST = 10;
/** It is large, so it is let go when nobody has asked for a while. */
const UNUSED_MS = 10 * 60_000;
const GROUPS = 1000;

export class CatalogCache {
  private known: { catalog: Catalog; state: string; at: number; took: number } | undefined;
  private checkedAt = -Infinity;
  private pending: Promise<Catalog> | undefined;
  private unused: NodeJS.Timeout | undefined;

  constructor(
    private readonly database: Database,
    private readonly browser: IndexBrowser,
    private readonly checkedMs = CHECKED_MS,
  ) {}

  /** The index as it is, or as it was moments ago. */
  get(): Promise<Catalog> {
    clearTimeout(this.unused);
    this.unused = setTimeout(() => (this.known = undefined), UNUSED_MS).unref();
    this.pending ??= this.fresh().finally(() => (this.pending = undefined));
    return this.pending;
  }

  private async fresh(): Promise<Catalog> {
    const { known } = this;
    const now = Date.now();
    if (known && (now - this.checkedAt < this.checkedMs || now - known.at < known.took * REST))
      return known.catalog;
    const state = await this.state();
    this.checkedAt = now;
    if (known?.state === state) return known.catalog;
    const started = performance.now();
    const catalog = await this.load();
    this.known = { catalog, state, at: Date.now(), took: performance.now() - started };
    return catalog;
  }

  /** Another text after each repository that was read, renamed or removed. */
  private state(): Promise<string> {
    return this.database.read("index", async (db) => {
      const { rows } = await db.query<{ state: string }>(
        `SELECT concat_ws(' ',count(*),max(read_at),md5(string_agg(slug,' ' ORDER BY id))) AS state
         FROM repositories WHERE read_at IS NOT NULL`,
      );
      return rows[0]!.state;
    });
  }

  private async load(): Promise<Catalog> {
    const { repositories, languages } = await this.database.read("index", async (db) => {
      const { rows: repositories } = await db.query<RepositoryRef>(
        `SELECT id,provider,slug,sha FROM repositories WHERE read_at IS NOT NULL ORDER BY slug,id`,
      );
      const { rows: languages } = await db.query<{ name: string; count: number }>(
        `SELECT name,count(*)::int AS count FROM repositories
         CROSS JOIN LATERAL jsonb_array_elements_text(facts->'languages') AS name
         WHERE read_at IS NOT NULL GROUP BY name ORDER BY count DESC,name`,
      );
      return { repositories, languages };
    });
    const [uses, usedBy] = [
      new Map<string, Map<string, number>>(),
      new Map<string, Map<string, number>>(),
    ];
    const add = (links: typeof uses, from: string, to: string, names: number) => {
      const others = links.get(from) ?? new Map<string, number>();
      links.set(from, others.set(to, names));
    };
    for (const { user, provider, used, provided } of await this.browser.ties()) {
      add(uses, user, provider, used);
      add(usedBy, provider, user, provided);
    }
    return {
      repositories: new Map(repositories.map((entry) => [entry.id, entry])),
      ids: repositories.map(({ id }) => id),
      uses,
      usedBy,
      groups: groupsOf(repositories.map(({ slug }) => slug)),
      languages,
    };
  }
}

/** The groups that tell repositories apart: not one that all of them are in. */
export function groupsOf(slugs: string[]) {
  const counts = new Map<string, { name: string; count: number }>();
  for (const slug of slugs) {
    const parts = slug.split("/");
    for (let depth = 1; depth < parts.length; depth++) {
      const name = parts.slice(0, depth).join("/");
      const known = counts.get(name.toLowerCase()) ?? { name, count: 0 };
      known.count++;
      counts.set(name.toLowerCase(), known);
    }
  }
  return [...counts.values()]
    .filter(({ count }) => count > 1 && count < slugs.length)
    .sort((a, b) => b.count - a.count)
    .slice(0, GROUPS)
    .sort((a, b) => a.name.localeCompare(b.name));
}
