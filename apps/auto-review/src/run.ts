/** One review, from reading the change to the comments on it. */

import { isDeepStrictEqual } from "node:util";
import {
  RepositoryError,
  reviewDiff,
  traced,
  type Effort,
  type LanguageModel,
  type ModelUsage,
  type RequestActivity,
} from "@af/core";
import type { ReviewAccess } from "./access";
import { NoAccessError, type Progress, type ReviewHost } from "./host";
import { findingNote, reviewMark, summaryNote } from "./notes";
import { changeDigests, reviewableChange, reviewRequest, REVIEWER_VERSION } from "./reviewer";
import type { FoundByReview, ReviewRun, ReviewStore, RunTally } from "./store";
import { countSeverities, reviewSpan, share } from "./trace";

/** The most one review may take. */
export const REVIEW_MS = 20 * 60_000;

export interface Reviewer {
  store: ReviewStore;
  access: Pick<ReviewAccess, "host" | "code">;
  model: LanguageModel;
  /** What people call that model. It is kept with what the model finds. */
  modelName: string;
  effort?: Effort;
}

/** Its request moved on while it ran, so nothing it still has to say counts. */
export class SupersededError extends Error {}

/** How a review ended, when nothing went wrong. */
export type ReviewEnd =
  | { end: "done"; open: number; refuted: number; tokens: number }
  | { end: "nothing" }
  /** It was open like this before reviews began. */
  | { end: "old" }
  /** The request is no longer as it was listed. The next look at what changed sees that. */
  | { end: "moved" };

type Judged = Pick<FoundByReview, "overview" | "omitted" | "partial"> & {
  /** How many findings did not survive the second look, and what both looks cost. */
  refuted: number;
  tokens: number;
};

/** What the reviewer's own comments on a request say about themselves. */
function ownComments(activity: RequestActivity) {
  const findings = new Map<string, { thread: string; url: string | null }>();
  let summary: string | undefined;
  const threads = activity.threads.flatMap(({ id, notes }) =>
    notes[0] ? [{ thread: id, note: notes[0] }] : [],
  );
  const comments = activity.comments.map((note) => ({ thread: note.id, note }));
  for (const { thread, note } of [...threads, ...comments]) {
    const mark = note.mine ? reviewMark(note.body) : undefined;
    if (mark === "summary") summary = note.id;
    else if (mark) findings.set(mark, { thread, url: note.url });
  }
  return { findings, summary };
}

export async function runReview(
  run: ReviewRun,
  reviewer: Reviewer,
  signal: AbortSignal,
  /** Says on the request how the review stands. Never fails. */
  show: (progress: Progress) => Promise<void>,
  /** Counts what the review does while it does it. */
  tally: RunTally,
): Promise<ReviewEnd> {
  const { store } = reviewer;
  const held = (still: boolean) => {
    if (!still) throw new SupersededError();
  };
  const host = reviewer.access.host(run.provider, run.project);
  if (run.pushedAfter) {
    // Someone may only have commented on an old request.
    const pushed = await host.pushedAt(run.number, run.headSha, signal);
    if (pushed && pushed < run.pushedAfter) return { end: "old" };
  }
  const activity = await host.read(run.number, signal);
  if (activity?.state !== "open" || activity.headSha !== run.headSha) return { end: "moved" };
  await show("reviewing");

  // An earlier run can have been cut off after it posted a comment and before it saved that.
  const own = ownComments(activity);
  for (const { id, thread } of await store.findings(run.id)) {
    const posted = thread ? undefined : own.findings.get(id);
    if (posted) held(await store.posted(run, id, posted));
  }
  await store.readThreads(run.id, activity.threads);

  // One that was cut off while it posted goes on with what it found.
  let judged: Judged = { ...run, overview: run.overview ?? "", refuted: 0, tokens: 0 };
  if (run.foundSha !== run.headSha) {
    const found = await judge(run, reviewer, host, activity, tally.usage, signal);
    if (!found) return { end: "nothing" };
    held(await store.keep(run, found));
    tally.unchanged = !found.model;
    judged = found;
  }

  for (const finding of await store.findings(run.id)) {
    const { id, thread, state, resolved, place } = finding;
    if (!thread && state === "open") {
      const post = (unplaced: boolean) =>
        host.comment(
          run.number,
          unplaced ? null : place,
          findingNote(host.provider, finding, { unplaced }),
          signal,
        );
      let posted = place ? await post(false) : "rejected";
      // The host does not take a comment there. The finding is still worth reading.
      if (posted === "rejected") posted = await post(true);
      if (posted === "rejected") throw new NoAccessError();
      held(await store.posted(run, id, posted));
      tally.findings++;
    } else if (thread && state !== "open" && !resolved) {
      if (await host.resolve(run.number, thread, signal))
        held(await store.posted(run, id, { resolved: true }));
    }
  }

  const all = await store.findings(run.id);
  const open = all.filter(({ state }) => state === "open");
  const summary = await host.summarize(
    run.number,
    run.summaryNote ?? own.summary ?? null,
    summaryNote({
      sha: run.headSha,
      overview: judged.overview,
      omitted: judged.omitted,
      partial: judged.partial,
      open,
      fixed: all.filter(({ state }) => state === "fixed").length,
    }),
    signal,
  );
  await show("done");
  held(await store.finish(run, summary, tally));
  return { end: "done", open: open.length, refuted: judged.refuted, tokens: judged.tokens };
}

/** What there is to say about the change now. Null when nothing in it can be reviewed. */
async function judge(
  run: ReviewRun,
  { store, access, model, modelName, effort }: Reviewer,
  host: ReviewHost,
  activity: RequestActivity,
  usage: ModelUsage,
  signal: AbortSignal,
): Promise<(FoundByReview & Judged) | null> {
  const { provider, project, headSha: head } = run;
  const diff = await host.diff(run.number, head, signal);
  // GitLab can still be working it out.
  if (!diff) throw new RepositoryError("unreachable");
  const { base, start, files, partial } = diff;
  const change = reviewDiff(files, { partial, agent: true });
  const digests = changeDigests(change);
  // What an unfinished review read says nothing: its findings may never have been posted.
  const reviewed = run.foundSha && run.foundSha === run.reviewedSha ? run.digests : undefined;
  const written = { digests, partial, model: modelName, reviewer: REVIEWER_VERSION };
  const nothingNew = { ...written, model: null, findings: [], refuted: 0, tokens: 0 };
  // The same change on another commit, such as after a rebase.
  if (reviewed && isDeepStrictEqual(reviewed, digests))
    return { ...nothingNew, overview: run.overview ?? "", omitted: run.omitted, settled: [] };

  const posted = (await store.findings(run.id)).filter(({ thread }) => thread);
  const answers = new Map(
    activity.threads.map(({ id, notes }) => [
      id,
      notes.filter(({ body }) => !reviewMark(body)).map(({ author, body }) => ({ author, body })),
    ]),
  );
  // Without the code it asked for, what the model says is worth nothing.
  const limited = new AbortController();
  const reading = AbortSignal.any([signal, limited.signal]);
  const code = (sha: string) =>
    access.code(provider, project, sha, reading, (error) => limited.abort(error));
  const { title, description, sourceBranch, targetBranch } = activity;
  const about = reviewSpan(run, {
    input: () => ({ title, description }),
    facts: {
      model: modelName,
      effort,
      reviewer_version: REVIEWER_VERSION,
      reviewed_before: !!reviewed,
      files: files.length,
    },
  });
  const outcome = await traced(about, async (span) => {
    const outcome = await reviewRequest({
      model,
      ...(effort && { effort }),
      signal: reading,
      request: {
        provider: host.provider,
        number: run.number,
        title,
        description,
        author: run.author,
        sourceBranch,
        targetBranch,
      },
      diff: change,
      repository: code(head),
      base: code(base),
      earlier: posted.map((finding) => ({
        ...finding,
        answers: answers.get(finding.thread!) ?? [],
      })),
      reviewed: reviewed ?? {},
      usage,
    }).finally(() => limited.signal.throwIfAborted());
    if (!outcome) return null;
    const { overview, findings, refuted } = outcome;
    span.add({
      output: () => ({
        overview,
        findings: findings.map(({ severity, title, problem, fix, path, line }) => ({
          severity,
          title,
          problem,
          fix,
          path,
          line,
        })),
      }),
      metrics: { findings: findings.length, refuted, ...countSeverities(findings) },
      scores: { "Findings confirmed": share(findings.length, findings.length + refuted) },
    });
    return outcome;
  });
  if (!outcome) {
    if (!run.summaryNote) return null;
    // What was found before is no longer part of the change.
    const settled = posted
      .filter(({ state }) => state === "open")
      .map(({ id }) => ({ id, state: "fixed" as const }));
    return { ...nothingNew, overview: "", omitted: reviewableChange(change, {}).omitted, settled };
  }
  const { overview, omitted, settled, refuted } = outcome;
  return {
    ...written,
    overview,
    omitted,
    settled,
    refuted,
    tokens: usage.inputTokens + usage.outputTokens,
    findings: outcome.findings.map(({ at, ...finding }) => ({
      ...finding,
      place: at && {
        diff: { base, start, head },
        line: at,
        ...(finding.replacement && {
          replaces: { from: finding.replacement.from, to: finding.replacement.to },
        }),
      },
    })),
  };
}
