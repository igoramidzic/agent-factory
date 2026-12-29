/** The names in the code, with the repositories that have them in full. */

import type { SharedKind } from "@af/core";
import { NotFound, type Listed } from "../http";
import type { IndexBrowser, NameId, NameOverview, NamePlace, NameRow } from "./browser";
import type { Catalog, RepositoryRef } from "./catalog";

/** `one`: the repository that has it, if it is the only one. */
export type ListedName = Omit<NameRow, "one"> & { one: RepositoryRef | null };
export type NamePlaceRow = Omit<NamePlace, "repository"> & { repository: RepositoryRef };

export async function listNames(
  browser: IndexBrowser,
  { repositories }: Catalog,
  filter: { kind?: SharedKind; text?: string; skip: number; most?: number },
): Promise<Listed<ListedName>> {
  const { total, rows } = await browser.all(filter);
  return {
    total,
    rows: rows.map((row) => ({
      ...row,
      one: (row.repositories === 1 && repositories.get(row.one)) || null,
    })),
  };
}

export async function describeName(browser: IndexBrowser, name: NameId): Promise<NameOverview> {
  const found = await browser.name(name);
  if (!found) throw new NotFound("No repository of the index has this name any more.");
  return found;
}

export async function listPlaces(
  browser: IndexBrowser,
  { repositories }: Catalog,
  name: NameId,
  filter: { text?: string; version?: string; skip: number },
): Promise<Listed<NamePlaceRow>> {
  const { total, rows } = await browser.places(name, filter);
  return {
    total,
    rows: rows.flatMap(({ repository: id, ...row }) => {
      const repository = repositories.get(id);
      return repository ? [{ ...row, repository }] : [];
    }),
  };
}
