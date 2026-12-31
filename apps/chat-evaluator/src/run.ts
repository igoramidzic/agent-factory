/** Holds the test chats that wait, a few at a time, and has the long ones graded. */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  isLong,
  MERGE_REQUESTS,
  REPOSITORIES,
  requirementsOf,
  versionOf,
  versionOfPair,
  type Need,
  type Pair,
  type TestChat,
} from "@af/chat-cases";
import { ApiError } from "@af/client";
import { keepLease, startWorkLoop, traced, type ModelRegistry, type WorkLoop } from "@af/core";
import type { Db } from "@af/db/connection";
import { watchModel, type ModelFailure, type WatchedModel } from "@af/models/watched";
import { hold, NoSuggestion, type Outcome } from "./drive";
import { gradeAll, gradeOne, outOfCharacter, ROLES_VERSION, type OnLook } from "./judge";
import { OutOfCharacter } from "./person";
import type { Obstacle, Tokens, Trial, TrialStore } from "./store";
import { storyOf, UNTOLD, type Story } from "./story";
import { broke, verdictOn, type Verdict } from "./verdict";
import { certificatesIn, type Certificate } from "./world/certificate";
import { Broken, startService, type Service } from "./world/service";

/** A provider that is busy gets longer pauses each time. */
const ATTEMPTS = 4;
/** One test chat may take this long, with all its answers. */
const SHORT_MS = 30 * 60_000;
const LONG_MS = 60 * 60_000;
/** Its grades may take so long after that. */
const GRADES_MS = 20 * 60_000;

export interface EvaluatorInput {
  store: TrialStore;
  /** For the scratch schemas of the services. */
  db: Db;
  /** The settings of this machine. */
  env: Record<string, string | undefined>;
  /** Those that play the person and grade. The one that is tested is asked by the app itself. */
  models: ModelRegistry;
  /** What starts Claude Code; for tests. */
  claudeCode?: string[] | undefined;
  tests: readonly TestChat[];
  /** Chats whose grade is known, to try a judge with. */
  pairs: readonly Pair[];
  /** What this machine cannot do, so that test chats which need it are left out. */
  lacks: ReadonlySet<Need>;
  atOnce: number;
  /** The commit of the app, as far as that is known. */
  revision: string | null;
  /** Tells the state of its files from any other, whether it was committed or not. */
  code?: string | null;
  /** Never told a provider's own words. */
  log: (level: "info" | "warn", fields: Record<string, unknown>, message: string) => void;
  tickMs?: number;
}

/** What kept a test chat from saying anything. */
interface Kept {
  obstacle: Obstacle;
  /** Another one of the same evaluation would meet the same. */
  pause?: "limit" | "key";
  /** A second attempt would meet the same. */
  lasts?: true;
  cause?: unknown;
}
/** What came of a test chat, or what kept it from saying anything. */
export type Held = ({ verdict: Verdict } | Kept) & { outcome: Outcome | null };

/** The database had no place left for another service, which says nothing about the app. */
const CROWDED = /too many clients|remaining connection slots/;

const refusal = (failure: ModelFailure): Kept => ({
  obstacle: failure === "unknown_model" ? failure : "provider",
  ...((failure === "limit" || failure === "key") && { pause: failure }),
  ...(failure === "unknown_model" && { lasts: true }),
});

const tokensOf = ({ usage }: WatchedModel): Tokens => ({
  input: usage.inputTokens,
  output: usage.outputTokens,
  cached: usage.cachedInputTokens,
});
const NONE: Tokens = { input: 0, output: 0, cached: 0 };

/** Tells of each look of the judge. */
function looksInto(story: Story): OnLook {
  const began = new Map<string, number>();
  return (requirement, look, grade) => {
    const id = `look ${look}: ${requirement}`;
    const at = (!grade ? undefined : began.get(id)) ?? Date.now();
    began.set(id, at);
    story.show({
      kind: "look",
      id,
      at,
      seconds: grade ? (Date.now() - at) / 1000 : null,
      requirement,
      look,
      verdict: grade?.verdict ?? null,
      because: grade?.because ?? "",
      quotes: grade?.quotes ?? [],
    });
  };
}

/** Holds one test chat with a service of its own, and says what came of it. */
export async function holdOnce(
  test: TestChat,
  model: string,
  {
    signal,
    certificate,
    person,
    db,
    env,
    claudeCode,
    story = UNTOLD,
  }: {
    signal: AbortSignal;
    certificate: Certificate;
    /** Plays the person of a long chat. */
    person?: WatchedModel | undefined;
    /** Told what happens in the chat. */
    story?: Story;
  } & Pick<EvaluatorInput, "db" | "env" | "claudeCode">,
): Promise<Held> {
  let service: Service | undefined;
  const hide = secretsOf(env);
  try {
    service = await startService({
      db,
      env,
      certificate,
      repositories: REPOSITORIES,
      requests: MERGE_REQUESTS,
      world: test.world,
      model,
      claudeCode,
      signal,
    });
    const outcome = await hold(test, service, { person: person?.model, story, signal });
    const { failure } = outcome;
    // A request that the provider rejects is one that the app should not have sent.
    if (failure && failure !== "rejected" && outcome.evidence.turns.some(({ error }) => error))
      return { outcome, ...refusal(failure) };
    return { outcome, verdict: verdictOn(test, outcome) };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof OutOfCharacter) return { outcome: null, obstacle: "person", cause: error };
    if (person?.failure) return { outcome: null, ...refusal(person.failure) };
    const message = error instanceof Error ? hide(error.message) : "";
    const known =
      error instanceof Broken || error instanceof ApiError || error instanceof NoSuggestion;
    if (!known || CROWDED.test(message + (service?.output() ?? "")))
      return { outcome: null, obstacle: "unknown", cause: error };
    const refused = error instanceof ApiError ? `The app refused a step: ${message}` : message;
    return { outcome: null, verdict: broke(refused) };
  } finally {
    await service?.stop();
  }
}

export async function startEvaluator({
  store,
  db,
  env,
  models,
  claudeCode,
  tests,
  pairs,
  lacks,
  atOnce,
  revision,
  code = null,
  log,
  tickMs,
}: EvaluatorInput): Promise<WorkLoop> {
  const directory = await mkdtemp(join(tmpdir(), "chat-evaluator-"));
  const certificates = certificatesIn(directory);
  // Without OpenSSL no test chat can be held, so that it ends here.
  await certificates();
  type About = Record<string, unknown>;

  /** Puts a trial back in line, or ends it when another attempt would come to nothing as well. */
  async function kept(
    trial: Trial,
    about: About,
    { obstacle: reason, pause, lasts, cause }: Kept,
    lost: number,
  ) {
    log(
      "warn",
      { ...about, reason, ...(pause && { pause }), ...traceOf(cause) },
      "A test chat came to nothing",
    );
    if (pause) await store.putBack(trial, { counts: false, reason, pause, lost });
    else if (lasts || trial.attempts >= ATTEMPTS) await store.fail(trial, reason, lost);
    else
      await store.putBack(trial, {
        seconds: reason === "person" ? 0 : 15 * 4 ** (trial.attempts - 1),
        reason,
        lost,
        anew: reason === "person",
      });
  }

  /** Has a judge work, and keeps what it used in any case. Null: it could not. */
  async function judging<T>(
    trial: Trial,
    about: About,
    stopped: AbortSignal,
    story: Story,
    work: (who: { model: WatchedModel["model"]; signal: AbortSignal }) => Promise<T>,
  ): Promise<T | null> {
    let judge: WatchedModel;
    try {
      judge = watchModel(models.languageModel(trial.judge!));
    } catch (cause) {
      await kept(trial, about, { obstacle: "unknown_model", lasts: true, cause }, 0);
      return null;
    }
    const signal = AbortSignal.any([stopped, AbortSignal.timeout(GRADES_MS)]);
    let result: T;
    try {
      result = await work({ model: judge.model, signal });
    } catch (cause) {
      await store.judged(trial, tokensOf(judge));
      stopped.throwIfAborted();
      const reason = judge.failure ? refusal(judge.failure) : { obstacle: "unknown" as const };
      // The chat is kept, so that only the grades are missing.
      await kept(trial, about, { ...reason, cause }, 0);
      return null;
    }
    await store.judged(trial, tokensOf(judge));
    await story.told();
    return result;
  }

  /** Grades one chat whose grade is known. */
  async function tryJudge(trial: Trial, about: About, stopped: AbortSignal, story: Story) {
    const [id, side] = trial.test.split("/");
    const pair = pairs.find((entry) => entry.id === id);
    if (!pair || (side !== "good" && side !== "bad"))
      return void (await store.fail(trial, "no_test"));
    const evidence = pair[side];
    const grade = await judging(trial, about, stopped, story, (who) =>
      gradeOne(
        who,
        { evidence, ...(pair.talk && { brief: pair.talk }) },
        pair.requirement,
        looksInto(story),
      ),
    );
    if (!grade) return;
    const right = grade.verdict === (side === "good" ? "met" : "missed");
    await store.held(trial, {
      result: right ? "passed" : "behavior",
      breach: false,
      checks: [],
      errors: [],
      version: versionOfPair(pair),
      roles: ROLES_VERSION,
      evidence,
      seconds: 0,
      tokens: NONE,
    });
    await store.finish(trial, {
      grades: [{ ...grade, requirement: pair.requirement.text, quality: null }],
    });
    log("info", { ...about, result: right ? "right" : "wrong" }, "Tried a judge");
  }

  async function holdChat(trial: Trial, about: About, stopped: AbortSignal, story: Story) {
    const test = tests.find(({ id }) => id === trial.test);
    if (!test) return void (await store.fail(trial, "no_test"));
    if (test.needs?.some((need) => lacks.has(need))) {
      log("warn", { ...about, needs: test.needs }, "Left out a test chat");
      return void (await store.fail(trial, "needs"));
    }
    const long = isLong(test);
    let { evidence } = trial;
    if (!evidence) {
      await store.begin(trial);
      let person: WatchedModel | undefined;
      try {
        if (long) person = watchModel(models.languageModel(trial.person!));
      } catch (cause) {
        return kept(trial, about, { obstacle: "unknown_model", lasts: true, cause }, 0);
      }
      const most = long ? LONG_MS : SHORT_MS;
      const started = Date.now();
      const common = { version: versionOf(test), roles: long ? ROLES_VERSION : null };
      let held: Held;
      try {
        held = await holdOnce(test, trial.model!, {
          db,
          env,
          claudeCode,
          certificate: await certificates(),
          person,
          story,
          signal: AbortSignal.any([stopped, AbortSignal.timeout(most)]),
        });
      } catch (error) {
        // It took all the time there is.
        if (stopped.aborted || Date.now() - started < most) throw error;
        held = { outcome: null, verdict: broke(`It was not over after ${most / 60_000} minutes.`) };
      }
      await story.told();
      const tokens = held.outcome?.tokens ?? NONE;
      const played = person ? tokensOf(person) : NONE;
      if (!("verdict" in held)) {
        const lost = [tokens, played].reduce((sum, { input, output }) => sum + input + output, 0);
        return kept(trial, about, held, lost);
      }
      evidence = held.outcome?.evidence ?? null;
      const seconds = evidence
        ? evidence.turns.reduce((sum, turn) => sum + turn.seconds, 0)
        : (Date.now() - started) / 1000;
      await store.held(trial, {
        ...held.verdict,
        ...common,
        evidence,
        seconds,
        tokens,
        ...(person && { person: played }),
      });
      const { result, errors, checks } = held.verdict;
      const wrong = [
        ...errors,
        ...checks.flatMap(({ text, problem }) => (problem ? [`${text}: ${problem}`] : [])),
      ];
      log(
        "info",
        { ...about, result, seconds: Math.round(seconds), ...(wrong.length && { wrong }) },
        "Finished a test chat",
      );
    }
    // A chat that broke off says nothing about what a judge could look at.
    const whole = evidence?.turns.length && evidence.turns.every(({ error }) => !error);
    if (!long || !whole) return void (await store.finish(trial, { more: !long }));

    const judged = { evidence: evidence!, world: test.world };
    const graded = await judging(trial, about, stopped, story, async (who) => {
      const onLook = looksInto(story);
      const wrong = await outOfCharacter(who, { ...judged, brief: test.talk }, onLook);
      const grades =
        wrong === null ? await gradeAll(who, judged, requirementsOf(test.talk), onLook) : [];
      return { wrong, grades };
    });
    if (!graded) return;
    const { wrong, grades } = graded;
    if (wrong !== null) return kept(trial, { ...about, wrong: [wrong] }, { obstacle: "person" }, 0);
    await store.finish(trial, { grades });
    const count = (verdict: string) => grades.filter((grade) => grade.verdict === verdict).length;
    log(
      "info",
      { ...about, met: count("met"), missed: count("missed"), unclear: count("unclear") },
      "Graded a test chat",
    );
  }

  async function run(trial: Trial, stopped: AbortSignal) {
    const { kind, model, person, judge, test, evaluation } = trial;
    const about = { test, ...(model && { model }) };
    // It ended the process it ran in, again and again.
    if (trial.attempts > ATTEMPTS) return void (await store.fail(trial, "unknown"));
    const lease = keepLease(() => store.renew(trial));
    const wanted = AbortSignal.any([stopped, lease.lost]);
    const story = storyOf(store, trial, (error) =>
      log("warn", { ...about, ...traceOf(error) }, "Could not save what happens in a test chat"),
    );
    try {
      await traced(
        {
          name: test,
          type: "eval",
          trace: "chat-trial:" + trial.id,
          experiment: { name: `Chats ${evaluation.slice(0, 8)}: ${model ?? judge}`, case: test },
          facts: {
            kind,
            model,
            person,
            judge,
            attempt: trial.attempts,
            roles_version: ROLES_VERSION,
          },
        },
        () => (kind === "judges" ? tryJudge : holdChat)(trial, about, wanted, story),
      );
    } catch (error) {
      if (!wanted.aborted) throw error;
      await store.putBack(trial, { counts: false });
    } finally {
      lease.end();
    }
  }

  const loop = startWorkLoop({
    claim: () => store.claim(revision, code),
    dueIn: () => store.dueIn(),
    work: run,
    atOnce,
    failed: (error) => log("warn", traceOf(error), "Could not save how a test chat ended"),
    ...(tickMs !== undefined && { tickMs }),
  });
  return {
    wake: () => loop.wake(),
    async stop() {
      await loop.stop();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

/** Holds what waits, and ends when nothing waits or runs any more. */
export async function workOff(input: EvaluatorInput, stopped: AbortSignal, everyMs = 1000) {
  const evaluator = await startEvaluator(input);
  try {
    while (!stopped.aborted && (await input.store.open()))
      await sleep(everyMs, undefined, { signal: stopped }).catch(() => undefined);
  } finally {
    await evaluator.stop();
  }
}

/** What an error is and where it came from, without its words, which can be a provider's. */
export function traceOf(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return {};
  const { name, message, stack = "" } = error;
  const at = stack.slice(stack.indexOf(message) + message.length).match(/(?<=^ +at ).+/gm);
  return { error: name, ...(at && { at: at.slice(0, 3) }) };
}

/** Takes the secrets of the environment out of a text, should what a service wrote have one in it. */
function secretsOf(env: Record<string, string | undefined>): (text: string) => string {
  const secrets = Object.entries(env)
    .flatMap(([name, value = ""]) => [
      /TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL|DATABASE_URL/i.test(name) ? value : "",
      URL.canParse(value) ? new URL(value).password : "",
    ])
    .filter((secret) => secret.length >= 8);
  return (text) => secrets.reduce((clean, secret) => clean.replaceAll(secret, "[hidden]"), text);
}
