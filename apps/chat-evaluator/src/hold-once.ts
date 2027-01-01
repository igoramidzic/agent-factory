/** Holds one test chat with a service of its own, and says what came of it. */

import { MERGE_REQUESTS, REPOSITORIES, type TestChat } from "@af/chat-cases";
import { ApiError } from "@af/client";
import type { Db } from "@af/db/connection";
import type { ModelFailure, WatchedModel } from "@af/models/watched";
import { hold, NoSuggestion, type Outcome } from "./drive";
import { OutOfCharacter } from "./person";
import type { Obstacle } from "./store";
import { UNTOLD, type Story } from "./story";
import { broke, verdictOn, type Verdict } from "./verdict";
import type { Certificate } from "./world/certificate";
import { Broken, startService, type Service } from "./world/service";

/** What a service needs of this machine. */
export interface Machine {
  /** For the scratch schemas of the services. */
  db: Db;
  /** The settings of this machine. */
  env: Record<string, string | undefined>;
  /** What starts Claude Code; for tests. */
  claudeCode?: string[] | undefined;
}

/** What kept a test chat from saying anything. */
export interface Kept {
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

export const refusal = (failure: ModelFailure): Kept => ({
  obstacle: failure === "unknown_model" ? failure : "provider",
  ...((failure === "limit" || failure === "key") && { pause: failure }),
  ...(failure === "unknown_model" && { lasts: true }),
});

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
  } & Machine,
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
