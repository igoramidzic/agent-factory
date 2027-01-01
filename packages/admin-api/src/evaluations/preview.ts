/** What a report on some evaluations would say now, before anybody saves it. */

import type { Query } from "../database";
import { NotFound } from "../http";
import { reportsOn, type ReportRef } from "./reports";
import type { EvaluationState } from "./state";

/** `Ref`: an evaluation to choose from. `Content`: what a report says. */
export interface Preview<Ref, Content> {
  /** All that a report can be about, the newest first, with what each shares with all of `chosen`. */
  evaluations: (Ref & { shared: number })[];
  /** Those that it is about. Empty: there is no evaluation yet. */
  chosen: string[];
  /** Null: nothing of them is there yet. */
  content: Content | null;
  /** Any of them still goes on. */
  running: boolean;
  /** Reports on the same evaluations that were saved before, the newest first. */
  saved: ReportRef[];
}

/** An evaluation with its trials. */
interface Read {
  evaluation: { state: EvaluationState };
  trials: { status: string }[];
}

/** Where one evaluator has what a report is made of. */
interface Source<Ref, One, Content> {
  /** All that can be chosen, the newest first. */
  refs: Ref[];
  read: (id: string) => Promise<One>;
  /** How many cases each evaluation has in common with all of these. */
  sharedWith: (ids: string[]) => Promise<Map<string, number>>;
  /** The newest one first. Each of them has a trial that is over. */
  contentOf: (chosen: [One, ...One[]]) => Promise<Content | null> | Content | null;
}

/**
 * The newest one of two is what somebody thinks of changing to. Without any chosen, it is about the
 * newest one that is over.
 */
export async function previewOf<
  Ref extends { id: string; finished: boolean },
  One extends Read,
  Content,
>(
  db: Query,
  of: string[],
  { refs, read, sharedWith, contentOf }: Source<Ref, One, Content>,
): Promise<Preview<Ref, Content>> {
  const newest = refs.find(({ finished }) => finished) ?? refs[0];
  const ids = of.length ? of : newest ? [newest.id] : [];
  const chosen = refs.filter(({ id }) => ids.includes(id)).map(({ id }) => id);
  if (chosen.length < ids.length)
    throw new NotFound("One of these evaluations is not there. Somebody may have deleted it.");
  const all: One[] = [];
  for (const id of chosen) all.push(await read(id));
  const [first, ...rest] = all;
  const begun = all.every(({ trials }) => trials.some(({ status }) => status === "done"));
  const common = first ? await sharedWith(chosen) : new Map<string, number>();
  return {
    evaluations: refs.map((ref) => ({ ...ref, shared: common.get(ref.id) ?? 0 })),
    chosen,
    content: first && begun ? await contentOf([first, ...rest]) : null,
    running: all.some(({ evaluation }) => evaluation.state === "running"),
    saved: await reportsOn(db, chosen),
  };
}
