/** The reviews of all the pull and merge requests of the repositories that are chosen. */

import { isDeepStrictEqual } from "node:util";
import { AgentError, leftOut, listedNames, RepositoryError, type RepositoryChoice } from "@af/core";
import { GitHubError } from "@af/scm-git";
import { ScmError } from "@af/scm-gitlab";
import type { ReviewAccess } from "./access";
import { NoAccessError, type Progress } from "./host";
import { showProgress } from "./progress";
import { rating, type ReviewReason } from "./queue";
import { runReview, SupersededError, type Reviewer } from "./run";
import type { FeedbackLook, RequestsLook, ReviewRun } from "./store";
import { startWorkLoop, type WorkLoop } from "./work-loop";

/** Between two looks at what changed. Each is one call to its host. */
const LOOK_SECONDS = 60;
const LOOK_MS = 2 * 60_000;
/** Listed again each time, because a host can be late with a change, or its clock early. */
const OVERLAP_MS = 5 * 60_000;
/** Well within the time after which the database gives a review to someone else. */
const HEARTBEAT_MS = 20_000;
const REVIEW_MS = 20 * 60_000;
/** A stop waits for this, so it is short. */
const REACTION_MS = 5_000;
const ATTEMPTS = 5;
const LOOKS_AT_ONCE = 2;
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
 * and after each push, and reads how people reacted. The database keeps the line, so several
 * services can work on it.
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
          : { since: new Date(started - OVERLAP_MS), seconds: LOOK_SECONDS },
      );
    } catch (error) {
      // Another service, or this one after its restart, looks again right away.
      if (stopped.aborted) return void (await store.giveUp(piece, null, 0));
      const problem = error instanceof NoAccessError ? "no_access" : "unreachable";
      if (await store.giveUp(piece, problem, LOOK_SECONDS))
        log("warn", { provider, name, problem }, "Could not list requests to review");
    }
  }

  async function review(run: ReviewRun, stopped: AbortSignal) {
    const about = { project: run.project, number: run.number };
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
      return void (await store.stop(run, "failed", "unknown"));
    }
    const { attempts } = run;
    const retry = attempts < ATTEMPTS ? { seconds: 60 * 5 ** (attempts - 1) } : undefined;
    const superseded = new AbortController();
    const signal = AbortSignal.any([
      ...[stopped, superseded.signal],
      AbortSignal.timeout(REVIEW_MS),
    ]);
    const heartbeat = setInterval(() => {
      store.renew(run).then(
        (held) => held || superseded.abort(),
        // The lease outlasts a short outage of the database.
        () => undefined,
      );
    }, HEARTBEAT_MS);
    const started = Date.now();
    try {
      const { end, ...counts } = await runReview(run, reviewer, signal, show);
      if (end !== "done") await show(null);
      if (end === "nothing" || end === "old") await store.stop(run, "skipped", end);
      // A look normally sees what became of it before the next try.
      else if (end === "moved") await store.stop(run, "failed", "unknown", retry);
      else log("info", { ...about, ...counts, ms: Date.now() - started }, "Reviewed a request");
    } catch (error) {
      if (error instanceof SupersededError || superseded.signal.aborted) return await show(null);
      if (stopped.aborted) {
        await show(null);
        return void (await store.stop(run, "failed", "unknown", { seconds: 0, counts: false }));
      }
      const reason = reasonOf(error, signal);
      // While it waits for its next try, nobody looks at it.
      await show(retry ? null : "failed");
      if (await store.stop(run, "failed", reason, retry))
        log("warn", { ...about, reason, attempt: attempts }, "A review did not finish");
      // A newer commit has taken its place already.
      else await show(null);
    } finally {
      clearInterval(heartbeat);
    }
  }

  async function feedback(piece: FeedbackLook, stopped: AbortSignal) {
    const { provider, project, number, summaryNote } = piece;
    const signal = AbortSignal.any([stopped, AbortSignal.timeout(LOOK_MS)]);
    try {
      const comments = await access.host(provider, project).feedback(number, signal);
      if (!comments) return;
      const summary = comments.find(({ note }) => note === summaryNote);
      await store.saveFeedback(
        piece,
        rating(summary?.reactions ?? []),
        comments.map(({ thread, resolved, reactions }) => ({
          ...{ id: thread, resolved },
          ...rating(reactions),
        })),
      );
    } catch {
      // It is only for reports, and read again a day later.
      if (!stopped.aborted) log("warn", { project, number }, "Could not read reactions");
    }
  }

  const failed = (what: string) => () => log("warn", {}, what);
  const tick = tickMs === undefined ? {} : { tickMs };
  const loops = [
    startWorkLoop({
      claim: () => store.claimLook(watched.ids),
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
      atOnce: 1,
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
