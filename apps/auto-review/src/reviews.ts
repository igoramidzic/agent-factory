/** The reviews of all the pull and merge requests of the repositories that are chosen. */

import { isDeepStrictEqual } from "node:util";
import {
  AgentError,
  leftOut,
  listedNames,
  RepositoryError,
  startWorkLoop,
  traced,
  type RepositoryChoice,
  type WorkLoop,
} from "@af/core";
import { GitHubError } from "@af/scm-git";
import { ScmError } from "@af/scm-gitlab";
import type { ReviewAccess } from "./access";
import { NoAccessError, type Progress, type Reply } from "./host";
import { keepLease } from "./lease";
import { RateLimitedError } from "./pace";
import { showProgress } from "./progress";
import { rating, type ReviewReason } from "./queue";
import { REVIEW_MS, runReview, SupersededError, type Reviewer } from "./run";
import { SETTLE_MS, settleFindings } from "./settle";
import { newTally, type FeedbackLook, type RequestsLook, type ReviewRun } from "./store";
import { settleSpan, traceOutcome } from "./trace";

/** Between two looks at what changed. Each is a call to its host, or a few when a lot did. */
const LOOK_SECONDS = 10;
/** The same after one that failed. */
const FAILED_LOOK_SECONDS = 60;
const LOOK_MS = 2 * 60_000;
/** Listed again each time, because a host can be late with a change, or its clock early. */
const OVERLAP_MS = 5 * 60_000;
/** A stop waits for this, so it is short. */
const REACTION_MS = 5_000;
const ATTEMPTS = 5;
const LOOKS_AT_ONCE = 2;
const FEEDBACK_AT_ONCE = 2;
/** How soon a choice that somebody made in the admin app counts. */
export const CHOICE_MS = 10_000;

type Log = (level: "info" | "warn", fields: Record<string, unknown>, message: string) => void;

/** Which kind of failure it was, for the operator. */
function reasonOf(error: unknown, signal: AbortSignal): ReviewReason {
  if (error instanceof NoAccessError) return "no_access";
  if (error instanceof AgentError || signal.aborted) return "model";
  const silent = [RepositoryError, ScmError, GitHubError].some((kind) => error instanceof kind);
  return silent ? "unreachable" : "unknown";
}

/**
 * Looks at what changed in everything that is chosen, reviews each request once it is opened
 * and after each push, and reads how people reacted and what became of the findings. The database
 * keeps the line, so several services can work on it.
 */
export async function startReviews({
  log,
  tickMs,
  choiceMs = CHOICE_MS,
  atOnce,
  choice,
  ...reviewer
}: Omit<Reviewer, "access"> & {
  access: ReviewAccess;
  /** What is to be reviewed right now. It is asked again and again. */
  choice: () => Promise<RepositoryChoice>;
  /** Reviews at the same time. The others wait in line. */
  atOnce: number;
  /** Never told a host's or a provider's own words. */
  log: Log;
  tickMs?: number;
  choiceMs?: number;
}): Promise<WorkLoop> {
  const { store, access } = reviewer;
  const open = async (chosen: RepositoryChoice) => ({
    chosen,
    ids: await store.open(
      (["gitlab", "github"] as const).flatMap((provider) =>
        listedNames(chosen[provider]).map((name) => ({ provider, name })),
      ),
    ),
  });
  let watched = await open(await choice());

  async function look(piece: RequestsLook, stopped: AbortSignal) {
    const { provider, name } = piece;
    const signal = AbortSignal.any([stopped, AbortSignal.timeout(LOOK_MS)]);
    const started = Date.now();
    try {
      const { requests, next } = await access.changes[provider](name, piece.since, signal);
      await store.observe(
        piece,
        requests.filter(({ project }) => !leftOut(watched.chosen[provider], project)),
        next
          ? { since: next, seconds: 0 }
          : {
              since: new Date(started - OVERLAP_MS),
              // Many names together are looked at once a second, to leave calls for the reviews.
              seconds: Math.max(LOOK_SECONDS, watched.ids.length),
            },
      );
    } catch (error) {
      // Another service, or this one after its restart, looks again right away.
      if (stopped.aborted) return void (await store.giveUp(piece, null, 0));
      const problem = error instanceof NoAccessError ? "no_access" : "unreachable";
      const seconds = error instanceof RateLimitedError ? error.seconds : 0;
      if (await store.giveUp(piece, problem, Math.max(FAILED_LOOK_SECONDS, seconds)))
        log("warn", { provider, name, problem }, "Could not list requests to review");
    }
  }

  async function review(run: ReviewRun, stopped: AbortSignal) {
    const about = { project: run.project, number: run.number };
    const tally = newTally(reviewer.modelName);
    /** Only for reports, so nothing depends on it. */
    const superseded = () =>
      store
        .record(run, "superseded", tally)
        .catch(() => log("warn", about, "Could not record a review that was cut short"));
    const show = (progress: Progress | null) =>
      showProgress(run, progress, reviewer, AbortSignal.timeout(REACTION_MS)).catch(() =>
        // The review itself does not depend on it.
        log("warn", about, "Could not show on a request how its review stands"),
      );
    if (leftOut(watched.chosen[run.provider], run.project)) {
      await show(null);
      return void (await store.stop(run, "skipped", "excluded"));
    }
    // It ended the process it ran in, again and again.
    if (run.attempts > ATTEMPTS) {
      await show("failed");
      return void (await store.stop(run, "failed", "unknown", undefined, tally));
    }
    const { attempts } = run;
    const retry = attempts < ATTEMPTS ? { seconds: 60 * 5 ** (attempts - 1) } : undefined;
    const lease = keepLease(() => store.renew(run));
    const signal = AbortSignal.any([stopped, lease.lost, AbortSignal.timeout(REVIEW_MS)]);
    const started = Date.now();
    try {
      const { end, ...counts } = await runReview(run, reviewer, signal, show, tally);
      if (end !== "done") await show(null);
      if (end === "nothing" || end === "old") await store.stop(run, "skipped", end);
      // A look normally sees what became of it before the next try.
      else if (end === "moved")
        await store.stop(run, "failed", "unknown", retry, retry ? undefined : tally);
      else log("info", { ...about, ...counts, ms: Date.now() - started }, "Reviewed a request");
    } catch (error) {
      if (error instanceof SupersededError || lease.lost.aborted) {
        await superseded();
        return await show(null);
      }
      if (stopped.aborted) {
        await show(null);
        return void (await store.stop(run, "failed", "unknown", { seconds: 0, counts: false }));
      }
      if (error instanceof RateLimitedError) {
        const { seconds } = error;
        // It did nothing wrong. What it found is kept, and the reaction stays until it goes on.
        if (await store.stop(run, "failed", "unreachable", { seconds, counts: false }))
          log("warn", { ...about, seconds }, "GitLab takes no more calls for now. A review waits");
        return;
      }
      const reason = reasonOf(error, signal);
      // While it waits for its next try, nobody looks at it.
      await show(retry ? null : "failed");
      if (await store.stop(run, "failed", reason, retry, tally))
        log("warn", { ...about, reason, attempt: attempts }, "A review did not finish");
      else {
        // A newer commit has taken its place already.
        await superseded();
        await show(null);
      }
    } finally {
      lease.end();
    }
  }

  async function feedback(piece: FeedbackLook, stopped: AbortSignal) {
    const { provider, project, number, author, summaryNote } = piece;
    const about = { project, number };
    const within = (ms: number) => AbortSignal.any([stopped, AbortSignal.timeout(ms)]);
    // It is only for reports, and done again a day later.
    const missed = (what: string) => stopped.aborted || log("warn", about, what);
    let left: Awaited<ReturnType<typeof store.saveFeedback>> = null;
    /** What people wrote below each comment of the reviewer. It writes no answers itself. */
    let answers = new Map<string, Reply[]>();
    try {
      const read = await access.host(provider, project).feedback(number, within(LOOK_MS));
      if (!read) return;
      const { comments, ...request } = read;
      const summary = comments.find(({ note }) => note === summaryNote);
      answers = new Map(comments.map(({ thread, replies }) => [thread, replies]));
      left = await store.saveFeedback(
        piece,
        request,
        rating(summary?.reactions ?? []),
        comments.map(({ thread, resolved, reactions, replies }) => ({
          id: thread,
          resolved,
          replies: replies.length,
          ...rating(reactions),
        })),
      );
    } catch {
      missed("Could not read reactions");
    }
    const record = () =>
      traceOutcome(store, piece).catch(() =>
        missed("Could not record what people think of a review"),
      );
    if (!left?.findings.length) return void (left && (await record()));
    try {
      const signal = within(SETTLE_MS);
      const { findings, finalSha } = left;
      const { settled, tokens } = await traced(settleSpan(piece, findings.length), () =>
        settleFindings({
          model: reviewer.model,
          signal,
          findings,
          answers,
          author,
          merged: finalSha,
          code: (sha) => access.code(provider, project, sha, signal),
        }),
      );
      if (await store.settle(piece, settled))
        log(
          "info",
          { ...about, findings: settled.length, tokens },
          "Settled what became of findings",
        );
    } catch {
      missed("Could not find out what became of findings");
    }
    await record();
  }

  const failed = (what: string) => () => log("warn", {}, what);
  const tick = tickMs === undefined ? {} : { tickMs };
  const loops = [
    startWorkLoop({
      claim: () => store.claimLook(watched.ids),
      dueIn: () => store.lookDueIn(watched.ids),
      work: look,
      atOnce: LOOKS_AT_ONCE,
      failed: failed("Could not save what a look at changed requests found"),
      ...tick,
    }),
    startWorkLoop({
      claim: () => store.claimReview(watched.ids),
      dueIn: () => store.reviewDueIn(watched.ids),
      work: review,
      atOnce,
      failed: failed("Could not save how a review ended"),
      ...tick,
    }),
    startWorkLoop({
      claim: () => store.claimFeedback(watched.ids),
      work: feedback,
      atOnce: FEEDBACK_AT_ONCE,
      failed: failed("Could not save reactions to reviews"),
      ...tick,
    }),
  ];
  const wake = () => loops.forEach((loop) => loop.wake());

  let refreshing: Promise<void> | undefined;
  let unread = false;
  async function refresh() {
    try {
      const chosen = await choice();
      if (!isDeepStrictEqual(chosen, watched.chosen)) {
        watched = await open(chosen);
        log("info", { ...chosen }, "Reviewing requests of another choice of repositories");
        wake();
      }
      unread = false;
    } catch {
      // What was chosen before still counts. Once is enough to say so.
      if (!unread) log("warn", {}, "Could not take up which repositories are chosen");
      unread = true;
    }
  }
  const refreshes = setInterval(() => {
    refreshing ??= refresh().finally(() => (refreshing = undefined));
  }, choiceMs);
  return {
    wake,
    async stop() {
      clearInterval(refreshes);
      await Promise.all([refreshing, ...loops.map((loop) => loop.stop())]);
    },
  };
}
