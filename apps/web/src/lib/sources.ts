import type { FileCitation } from "@af/core/api-contract";

/** A file at the commit where the agent read it, and the passages to show in it. */
export type Source = {
  /** The event that cites it, and the place among its citations. */
  seq: number;
  index: number;
  label: string;
  path: string;
  passage?: number;
  ranges: { start: number; end: number }[];
};

/** What a cited file is called, and how text refers to it. */
export const citedPlace = ({ repository, draftRevision, path }: FileCitation) => ({
  label: [repository, draftRevision && "Draft", path].filter(Boolean).join(" · "),
  path: repository ? repository + "//" + path : path,
});
