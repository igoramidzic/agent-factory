/** Holds the test chats that wait, a few at a time. */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { MERGE_REQUESTS, REPOSITORIES, versionOf, type Need, type TestChat } from "@af/chat-cases";
import { ApiError } from "@af/client";
import { keepLease, startWorkLoop, type WorkLoop } from "@af/core";
import type { Db } from "@af/db/connection";
import { hold, NoSuggestion, type Outcome } from "./drive";
import type { Obstacle, Trial, TrialStore } from "./store";
import { broke, judge, type Verdict } from "./verdict";
import { createCertificate } from "./world/certificate";
import { Broken, startService, type Service } from "./world/service";

/** A provider that is busy gets longer pauses each time. */
const ATTEMPTS = 4;
/** One test chat may take this long, with all its answers. */
const CHAT_MS = 30 * 60_000;

export interface ChecksInput {
  store: TrialStore;
  /** For the scratch schemas of the services. */
  db: Db;
  /** The settings of this machine. */
  env: Record<string, string | undefined>;
  tests: readonly TestChat[];
  /** What this machine cannot do, so that test chats which need it are left out. */
  lacks: ReadonlySet<Need>;
  atOnce: number;
  /** The commit of the app, as far as that is known. */
  revision: string | null;
  /** Never told a provider's own words. */
  log: (level: "info" | "warn", fields: Record<string, unknown>, message: string) => void;
  tickMs?: number;
}

/** What came of a test chat, or what kept it from saying anything. */
export type Held = { verdict: Verdict; outcome: Outcome | null } | ({ obstacle: Obstacle } & Kept);
interface Kept {
  /** Another one of the same run would meet the same. */
  pause?: "limit" | "key";
  /** A second attempt would meet the same. */
  lasts?: true;
  outcome: Outcome | null;
  cause?: unknown;
}

/** The database had no place left for another service, which says nothing about the app. */
const CROWDED = /too many clients|remaining connection slots/;

/** Holds one test chat with a service of its own, and says what came of it. */
export async function holdOnce(
  test: TestChat,
  model: string,
  {
    signal,
    certificate,
    db,
    env,
  }: { signal: AbortSignal; certificate: Parameters<typeof startService>[0]["certificate"] } & Pick<
    ChecksInput,
    "db" | "env"
  >,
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
      signal,
    });
    const outcome = await hold(test, service, { model, signal });
    const { failure } = outcome;
    // A request that the provider rejects is one that the app should not have sent.
    if (failure && failure !== "rejected" && outcome.evidence.turns.some(({ error }) => error))
      return {
        outcome,
        obstacle: failure === "unknown_model" ? failure : "provider",
        ...((failure === "limit" || failure === "key") && { pause: failure }),
        ...(failure === "unknown_model" && { lasts: true }),
      };
    return { outcome, verdict: judge(test, outcome) };
  } catch (error) {
    signal.throwIfAborted();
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

export async function startChecks({
  store,
  db,
  env,
  tests,
  lacks,
  atOnce,
  revision,
  log,
  tickMs,
}: ChecksInput): Promise<WorkLoop> {
  const directory = await mkdtemp(join(tmpdir(), "chat-checks-"));
  const certificate = await createCertificate(directory);

  async function run(trial: Trial, stopped: AbortSignal) {
    const about = { model: trial.model, test: trial.test };
    const test = tests.find(({ id }) => id === trial.test);
    if (!test) return void (await store.fail(trial, "no_test"));
    if (test.needs?.some((need) => lacks.has(need))) {
      log("warn", { ...about, needs: test.needs }, "Left out a test chat");
      return void (await store.fail(trial, "needs"));
    }
    // It ended the process it ran in, again and again.
    if (trial.attempts > ATTEMPTS) return void (await store.fail(trial, "unknown"));
    const lease = keepLease(() => store.renew(trial));
    const wanted = AbortSignal.any([stopped, lease.lost]);
    const started = Date.now();
    try {
      const held = await holdOnce(test, trial.model, {
        db,
        env,
        certificate,
        signal: AbortSignal.any([wanted, AbortSignal.timeout(CHAT_MS)]),
      });
      const tokens = held.outcome?.tokens ?? { input: 0, output: 0, cached: 0 };
      if ("verdict" in held) {
        const seconds = (Date.now() - started) / 1000;
        const { result, errors, checks } = held.verdict;
        await store.finish(trial, {
          ...held.verdict,
          evidence: held.outcome?.evidence ?? null,
          version: versionOf(test),
          seconds,
          tokens,
        });
        const wrong = [
          ...errors,
          ...checks.flatMap(({ text, problem }) => (problem ? [`${text}: ${problem}`] : [])),
        ];
        return log(
          "info",
          { ...about, result, seconds: Math.round(seconds), ...(wrong.length && { wrong }) },
          "Finished a test chat",
        );
      }
      const { obstacle: reason, pause, lasts, cause } = held;
      const lost = tokens.input + tokens.output;
      log(
        "warn",
        { ...about, reason, ...(pause && { pause }), ...traceOf(cause) },
        "A test chat came to nothing",
      );
      if (pause) await store.putBack(trial, { counts: false, reason, pause, lost });
      else if (lasts || trial.attempts >= ATTEMPTS) await store.fail(trial, reason, lost);
      else await store.putBack(trial, { seconds: 15 * 4 ** (trial.attempts - 1), reason, lost });
    } catch (error) {
      if (wanted.aborted) return void (await store.putBack(trial, { counts: false }));
      // It took all the time there is.
      if (Date.now() - started < CHAT_MS) throw error;
      await store.finish(trial, {
        ...broke(`It was not over after ${CHAT_MS / 60_000} minutes.`),
        evidence: null,
        version: versionOf(test),
        seconds: CHAT_MS / 1000,
        tokens: { input: 0, output: 0, cached: 0 },
      });
    } finally {
      lease.end();
    }
  }

  const loop = startWorkLoop({
    claim: () => store.claim(revision),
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
export async function workOff(input: ChecksInput, stopped: AbortSignal, everyMs = 1000) {
  const checks = await startChecks(input);
  try {
    while (!stopped.aborted && (await input.store.open()))
      await sleep(everyMs, undefined, { signal: stopped }).catch(() => undefined);
  } finally {
    await checks.stop();
  }
}

/** What an error is and where it came from, without its words, which can be a provider's. */
function traceOf(error: unknown): Record<string, unknown> {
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
