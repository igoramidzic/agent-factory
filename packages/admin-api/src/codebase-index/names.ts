/** The names that repositories share, with the repositories at both ends in full. */

import type { SharedKind } from "@af/core";
import { NotFound, type Listed } from "../http";
import type {
  End,
  IndexBrowser,
  NameEnd,
  NameId,
  NameOverview,
  Origin,
  OwnName,
  Role,
  SharedNameRow,
} from "./browser";
import type { Catalog, RepositoryRef } from "./catalog";

/** The repositories at one end of a name: how many, and which one if it is the only one. */
export interface NamedEnd {
  count: number;
  one: RepositoryRef | null;
}

export type NameRow = Omit<SharedNameRow, "provides" | "uses"> & Record<Role, NamedEnd>;
/** A page of the names, and how many there are of each origin. */
export type NameList = Record<Origin, number> & { rows: NameRow[] };
export type OwnNameRow = Omit<OwnName, "others"> & { others: NamedEnd };
export type NameEndRow = Omit<NameEnd, "repository"> & { repository: RepositoryRef };

const named = ({ repositories }: Catalog, end: End | null): NamedEnd => ({
  count: end?.count ?? 0,
  one: (end?.count === 1 && repositories.get(end.one)) || null,
});

export async function listNames(
  browser: IndexBrowser,
  catalog: Catalog,
  filter: { kind?: SharedKind; text?: string; from?: Origin; skip: number; most?: number },
): Promise<NameList> {
  const { rows, ...counts } = await browser.shared(filter);
  return {
    ...counts,
    rows: rows.map(({ provides, uses, ...row }) => ({
      ...row,
      provides: named(catalog, provides),
      uses: named(catalog, uses),
    })),
  };
}

export async function describeName(browser: IndexBrowser, name: NameId): Promise<NameOverview> {
  const found = await browser.name(name);
  if (!found) throw new NotFound("No repository of the index has this name any more.");
  return found;
}

export async function listEnds(
  browser: IndexBrowser,
  { repositories }: Catalog,
  name: NameId,
  filter: { role: Role; text?: string; version?: string; skip: number },
): Promise<Listed<NameEndRow>> {
  const { total, rows } = await browser.nameEnds(name, filter);
  return {
    total,
    rows: rows.flatMap(({ repository: id, ...row }) => {
      const repository = repositories.get(id);
      return repository ? [{ ...row, repository }] : [];
    }),
  };
}

export async function listOwn(
  browser: IndexBrowser,
  catalog: Catalog,
  id: string,
  filter: { role?: Role; kind?: SharedKind; text?: string; skip: number },
): Promise<Listed<OwnNameRow>> {
  const { total, rows } = await browser.own(id, filter);
  return { total, rows: rows.map((row) => ({ ...row, others: named(catalog, row.others) })) };
}
