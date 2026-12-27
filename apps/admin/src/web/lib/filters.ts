import { useCallback } from "react";
import { useSearchParams } from "react-router";

/** Rows on one page of a list, as the server hands them out. */
export const PAGE = 50;

/**
 * What a page is narrowed down to. It stands in the address, so that it can be sent to others.
 * With two lists on a page, each has its place under another name.
 */
export function useFilters(place = "page") {
  const [params, setParams] = useSearchParams();
  const get = useCallback((name: string) => params.get(name) ?? undefined, [params]);
  /** Without a value it goes back to what it is by default. Any change starts at the first page. */
  const set = useCallback(
    (changes: Record<string, string | undefined>, { replace = false } = {}) =>
      setParams(
        (before) => {
          const after = new URLSearchParams(before);
          if (!(place in changes)) after.delete(place);
          for (const [name, value] of Object.entries(changes))
            if (value) after.set(name, value);
            else after.delete(name);
          return after;
        },
        { replace, preventScrollReset: true },
      ),
    [setParams, place],
  );
  const page = Math.max(1, Math.floor(Number(get(place)) || 1));
  const turn = useCallback(
    (page: number) => set({ [place]: page > 1 ? String(page) : undefined }),
    [set, place],
  );
  return { get, set, page, turn, skip: (page - 1) * PAGE };
}

export type Filters = ReturnType<typeof useFilters>;
