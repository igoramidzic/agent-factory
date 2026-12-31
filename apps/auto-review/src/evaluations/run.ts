/** Runs the trials of all evaluations, a few at a time. */

import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  AgentError,
  keepLease,
  startSpan,
  startWorkLoop,
  traced,
  type LanguageModel,
  type Span,
  type WorkLoop,
} from "@af/core";
import { watchModel, type ModelFailure, type WatchedModel } from "@af/models/watched";
import type { ReviewCase } from "@af/review-cases";
import { REVIEW_MS } from "../run";
import { gradeFindings, type Grade } from "./judge";
import { Places } from "./places";
import type { KnownFinding, Shortfall, TrialRun, TrialStore, Work } from "./store";
import { judgeScores, noScores, reviewScores, trialSpan } from "./trace";
import { reviewCase } from "./trial";

/** A provider that is busy gets longer pauses each time. */
const ATTEMPTS = 4;
/** Limits of providers are often for a minute. */
const BUSY_SECONDS = 60;
/** A judge gets no more at once than one review can have. */
const AT_ONCE = 10;
/** Of its time, a model can lose so much to its provider and still be the one that was too slow. */
const LOST = 0.15;

export interface EvaluationsInput {
  store: TrialStore;
  cases: ReviewCase[];
  /** The model with this name. Throws when nothing here serves it. */
  model: (name: string) => LanguageModel;
  /** At most. While a provider is too busy for them, fewer run. */
  atOnce: number;
  /** Models whose names begin like this can do less at once than the others. */
  scarce?: { prefix: string; atOnce: number };
  /** Never told a provider's own words. */
  log: (level: "info" | "warn", fields: Record<string, unknown>, message: string) => void;
  tickMs?: number;
  /** For a review, and for its grades. */
  timeMs?: number;
}

/** A model did not get through its part of a trial. */
class Unfinished extends Error {
  constructor(
    readonly part: "review" | "judge",
    /** What it did itself to come to no result. Null: something kept it from one. */
    readonly shortfall: Shortfall | null,
    readonly failure: ModelFailure | null,
    readonly work: Work,
    cause: unknown,
  ) {
    super(`A ${part} did not finish.`, { cause });
  }
}

/** What a model did itself to come to no result. Null: something else kept it from one. */
function shortfallOf(error: unknown): Shortfall | null {
  if (!(error instanceof AgentError) || error.diagnostic === "model_request_failed") return null;
  if (error.reason === "max_turns") return "steps";
  if (error.reason === "refusal") return "refused";
  const full = error.diagnostic === "context_limit" || error.diagnostic === "output_limit";
  return full ? "size" : "invalid";
}

/** What an error is and where it came from, without its words, which can be a provider's. */
function traceOf(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { error: typeof error };
  const { name, message, stack = "", cause } = error;
  const { code } = error as { code?: unknown };
  const at = stack.slice(stack.indexOf(message) + message.length).match(/(?<=^ +at ).+/gm);
  return {
    error: name,
    ...(typeof code === "string" && { code }),
    ...(at && { at: at.slice(0, 3) }),
    ...(cause !== undefined && { cause: traceOf(cause) }),
  };
}

/**
 * The findings whose grade is known, in an order that says nothing about it, and as many together as
 * a review can have.
 */
export function knownFindings({ labelled }: ReviewCase): KnownFinding[][] {
  const key = ({ title }: { title: string }) => createHash("sha256").update(title).digest("hex");
  const sorted = labelled.toSorted((a, b) => (key(a) < key(b) ? -1 : 1));
  return Array.from({ length: Math.ceil(sorted.length / AT_ONCE) }, (_, index) =>
    sorted
      .slice(index * AT_ONCE, (index + 1) * AT_ONCE)
      .map(({ bug, because, ...finding }) => ({ ...finding, known: { bug, because } })),
  );
}

export function startEvaluations({
  store,
  cases,
  model,
  atOnce,
  scarce,
  log,
  tickMs,
  timeMs = REVIEW_MS,
}: EvaluationsInput): WorkLoop {
  const places = new Places(atOnce);
  /** Trials that run now and need one of the scarce models. */
  let using = 0;
  const needs = ({ model, judge }: TrialRun) =>
    !!scarce && [model, judge].some((name) => name?.startsWith(scarce.prefix));
  /** What has to wait, while others may start. */
  const without = () => (scarce && using >= scarce.atOnce ? scarce.prefix : null);

  /** One part of a trial, with what its model did meanwhile. */
  async function part<T>(
    which: "review" | "judge",
    name: string,
    stopped: AbortSignal,
    work: (model: LanguageModel, signal: AbortSignal) => Promise<T>,
  ): Promise<{ result: T; work: Work }> {
    const started = Date.now();
    const late = AbortSignal.timeout(timeMs);
    let watched: WatchedModel | undefined;
    const done = (): Work => ({
      seconds: (Date.now() - started) / 1000,
      usage: watched?.usage ?? { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 },
      served: [...(watched?.served ?? [])],
    });
    try {
      watched = watchModel(model(name));
      const result = await work(watched.model, AbortSignal.any([stopped, late]));
      return { result, work: done() };
    } catch (error) {
      // Time that went to a provider without an answer is not the model's.
      const slow = (watched?.lost ?? 0) <= LOST * timeMs ? "time" : null;
      throw new Unfinished(
        which,
        stopped.aborted ? null : late.aborted ? slow : shortfallOf(error),
        watched ? watched.failure : "unknown_model",
        done(),
        error,
      );
    }
  }

  /** A model reviews a case, and the judge grades what it found. */
  async function review(trial: TrialRun, test: ReviewCase, stopped: AbortSignal, span: Span) {
    // The case can have changed since. What was found in the one before says nothing about its bugs.
    if (trial.reviewed !== test.version) {
      const { result, work } = await part("review", trial.model, stopped, (model, signal) =>
        reviewCase(test, {
          model,
          signal,
          number: numberOf(trial),
          ...(trial.effort && { effort: trial.effort }),
        }),
      );
      if (!(await store.keep(trial, test, result, work))) return;
    }
    const findings = await store.findings(trial);
    if (!findings.length) {
      await store.grade(trial, []);
      return span.add(reviewScores(test, [], []));
    }
    const { result, work } = await traced({ name: "Grade the findings", type: "function" }, () =>
      part("judge", trial.judge!, stopped, (model, signal) =>
        gradeFindings({ model, signal, test, findings }),
      ),
    );
    await store.grade(trial, result.grades, work);
    span.add(reviewScores(test, findings, result.grades));
  }

  /** A model grades findings whose grade is known. It is not told what else is. */
  async function judge(trial: TrialRun, test: ReviewCase, stopped: AbortSignal, span: Span) {
    const groups = knownFindings(test);
    const { result, work } = await part("review", trial.model, stopped, async (model, signal) => {
      const grades: Grade[] = [];
      for (const findings of groups)
        grades.push(
          ...(await gradeFindings({ model, signal, test, findings, claims: false })).grades,
        );
      return grades;
    });
    await store.judged(trial, test, groups.flat(), result, work);
    span.add(judgeScores(groups.flat(), result));
  }

  async function run(trial: TrialRun, stopped: AbortSignal) {
    const test = cases.find(({ id }) => id === trial.caseId);
    if (!test) return void (await store.fail(trial, "no_case"));
    // It ended the process it ran in, again and again.
    if (trial.attempts > ATTEMPTS) return void (await store.fail(trial, "unknown"));
    const place = places.take();
    const lease = keepLease(() => store.renew(trial));
    const signal = AbortSignal.any([stopped, lease.lost]);
    const span = startSpan(trialSpan(trial, test));
    try {
      await span.within(() =>
        (trial.kind === "judges" ? judge : review)(trial, test, signal, span),
      );
      place.done();
      log("info", about(trial), "Finished a trial");
    } catch (error) {
      const failed = error instanceof Unfinished ? error : undefined;
      const lost = failed ? failed.work.usage.inputTokens + failed.work.usage.outputTokens : 0;
      if (failed?.part === "review" && failed.shortfall && !signal.aborted)
        span.add(noScores(trial, test, failed.shortfall));
      else span.add({ error: signal.aborted ? "aborted" : (failed?.failure ?? "unknown") });
      if (signal.aborted) await store.putBack(trial, { counts: false, lost });
      else if (failed?.failure === "busy" && !failed.shortfall && place.busy()) {
        log("info", { ...about(trial), atOnce: places.now }, "A provider is busy, so fewer run");
        await store.putBack(trial, {
          counts: false,
          seconds: BUSY_SECONDS,
          reason: "provider",
          lost,
        });
      } else {
        if (failed?.shortfall) place.done();
        await missed(trial, test, error, lost);
      }
    } finally {
      span.end();
      lease.end();
    }
  }

  /** Whether a trial without a result counts, is tried again, or ends here. */
  async function missed(trial: TrialRun, test: ReviewCase, error: unknown, lost: number) {
    const failed = error instanceof Unfinished ? error : undefined;
    if (failed?.part === "review" && failed.shortfall) {
      const known = trial.kind === "judges" ? knownFindings(test).flat() : [];
      await store.fellShort(trial, test, known, failed.shortfall, failed.work);
      return log("info", { ...about(trial), reason: failed.shortfall }, "A model had no result");
    }
    const { failure = null, shortfall = null } = failed ?? {};
    const reason = shortfall
      ? "judge"
      : failure === "unknown_model"
        ? "unknown_model"
        : failure
          ? "provider"
          : "unknown";
    const trace = reason === "unknown" && traceOf(failed ? failed.cause : error);
    log("warn", { ...about(trial), reason, failure, ...trace }, "A trial did not finish");
    if (failure === "limit" || failure === "key")
      await store.putBack(trial, { counts: false, reason, pause: failure, lost });
    else if (failure === "unknown_model" || trial.attempts >= ATTEMPTS)
      await store.fail(trial, reason, lost);
    else await store.putBack(trial, { seconds: 15 * 4 ** (trial.attempts - 1), reason, lost });
  }

  const about = ({ model, caseId, kind }: TrialRun) => ({ model, case: caseId, kind });
  return startWorkLoop({
    claim: () => store.claim(without()),
    dueIn: () => store.dueIn(without()),
    async work(trial, stopped) {
      if (!needs(trial)) return run(trial, stopped);
      using++;
      return run(trial, stopped).finally(() => using--);
    },
    atOnce: () => places.now,
    failed: () => log("warn", {}, "Could not save how a trial ended"),
    ...(tickMs !== undefined && { tickMs }),
  });
}

/** Runs what waits, and ends when nothing waits or runs any more. */
export async function workOff(input: EvaluationsInput, stopped: AbortSignal, everyMs = 1000) {
  const trials = startEvaluations(input);
  try {
    while (!stopped.aborted && (await input.store.open()))
      await sleep(everyMs, undefined, { signal: stopped }).catch(() => undefined);
  } finally {
    await trials.stop();
  }
}

/** Of the request. With one number for all, a provider would know the whole text from the last trial. */
const numberOf = ({ id }: TrialRun) => 100 + (parseInt(id.slice(0, 8), 16) % 9000);
