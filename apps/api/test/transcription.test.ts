import { createClient, type DictationHandlers } from "@af/client/browser";
import { loadEnv, type AuthProvider, type Transcriber } from "@af/core";
import { createGitFixture } from "@af/core/testing";
import { syncCatalog, type PgStore } from "@af/db";
import { createTestDatabase, hasTestDatabase } from "@af/db/testing";
import type { FastifyInstance } from "fastify";
import { afterEach, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { buildApp, type AppOptions } from "../src/app";
import { createTokenAuth, generateToken, hashToken } from "../src/auth";
import { conversationRepositories } from "../src/repositories";
import type { Transcription } from "../src/transcription";

const closing: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

/** Hears each piece of audio as the text in it, and says "." once the speaker is done. */
const echo: Transcriber["transcribe"] = async function* (audio, signal) {
  let text = "";
  const reader = audio.getReader();
  signal.addEventListener("abort", () => void reader.cancel().catch(() => undefined));
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    yield (text += Buffer.from(value).toString());
  }
  if (text) yield text + ".";
};
const say = (text: string) => new Uint8Array(Buffer.from(text));

/** Signs in "one" and "two" by those tokens. */
const auth = {
  authenticate: async ({ authorization }: { authorization?: string }) => {
    const name = /^Bearer (one|two)$/.exec(authorization ?? "")?.[1];
    return name ? { userId: name, email: name, isAdmin: false } : null;
  },
} as unknown as AuthProvider;
/** Dictation stores nothing. The service only listens for events here. */
const store = {
  onEvent: async () => () => undefined,
  onTaskChange: async () => () => undefined,
} as unknown as PgStore;

async function serve(
  transcribe: Transcriber["transcribe"] | undefined,
  limits: Transcription["limits"] = {},
  options: Partial<AppOptions> = {},
) {
  const app: FastifyInstance = await buildApp({
    store,
    auth,
    ...(transcribe && {
      transcription: { transcriber: { sampleRate: 1000, transcribe }, limits },
    }),
    ...options,
  });
  closing.push(() => app.close());
  return app.listen({ host: "127.0.0.1", port: 0 });
}
function dictate(
  baseUrl: string,
  token = "one",
  files?: Parameters<ReturnType<typeof createClient>["dictate"]>[1],
) {
  const texts: string[] = [];
  let settle!: (end: { text?: string; cut?: string; error?: string }) => void;
  const end = new Promise<Parameters<typeof settle>[0]>((resolve) => (settle = resolve));
  const handlers: DictationHandlers = {
    onText: (text) => texts.push(text),
    onDone: (text, cut) => settle({ text, ...(cut && { cut }) }),
    onError: (error) => settle({ error }),
  };
  const dictation = createClient({ baseUrl, token }).dictate(handlers, files);
  closing.push(async () => dictation.cancel());
  return { ...dictation, texts, end };
}
const heard = (dictation: { texts: string[] }, text: string) =>
  vi.waitFor(() => expect(dictation.texts.at(-1)).toBe(text));
/** What a plain WebSocket gets: the status of a refusal, or the protocol that was agreed. */
function connect(url: string, protocols: string[], headers = {}) {
  const socket = new WebSocket(url.replace("http", "ws") + "/v1/transcription", protocols, {
    headers,
  });
  closing.push(async () => socket.terminate());
  return new Promise<number | string>((resolve, reject) => {
    socket.on("open", () => resolve(socket.protocol));
    socket.on("unexpected-response", (_, response) => resolve(response.statusCode!));
    socket.on("error", reject);
  });
}

it("returns text while someone speaks, and the rest after they stop", async () => {
  const one = dictate(await serve(echo));
  one.send(say("Add"));
  await heard(one, "Add");
  one.send(say(" a toggle"));
  await heard(one, "Add a toggle");
  // Sent right before stopping: this is what someone says as they press Send.
  one.send(say(" and test it"));
  one.stop();
  expect(await one.end).toEqual({ text: "Add a toggle and test it." });
});

it("lets only signed-in people in, and never repeats their token", async () => {
  const url = await serve(echo);
  const protocol = "af.transcription.v1";
  expect(await connect(url, [protocol])).toBe(401);
  expect(await connect(url, [protocol, "af.token.nobody"])).toBe(401);
  expect(await connect(url, [protocol, "af.token.one"])).toBe(protocol);
  expect(await connect(url, [protocol], { authorization: "Bearer one" })).toBe(protocol);
  // The token counts as a protocol on this route only.
  const catalog = await fetch(url + "/v1/catalog", {
    headers: { "sec-websocket-protocol": "af.token.one" },
  });
  expect(catalog.status).toBe(401);
});

it("has no dictation without a model", async () => {
  expect(await connect(await serve(undefined), ["af.transcription.v1", "af.token.one"])).toBe(404);
});

it("ends a dictation at its limit and says so", async () => {
  // A hundredth of a second at 1000 Hz is 20 bytes.
  const one = dictate(await serve(echo, { seconds: 0.01 }));
  one.send(say("Twenty bytes or more"));
  expect(await one.end).toEqual({ text: "Twenty bytes or more.", cut: "limit" });
});

it("returns what it has when the last words take too long, and says that some are missing", async () => {
  const slow: Transcriber["transcribe"] = async function* (audio, signal) {
    yield* echo(audio, signal);
    await new Promise((resolve) => signal.addEventListener("abort", resolve));
  };
  const one = dictate(await serve(slow, { finishMs: 40 }));
  one.send(say("Add a"));
  await heard(one, "Add a");
  one.stop();
  expect(await one.end).toMatchObject({ cut: "late" });
});

it.each<[string, Transcriber["transcribe"]]>([
  [
    "fails",
    // eslint-disable-next-line require-yield
    async function* () {
      throw new Error("Invalid key sk-private");
    },
  ],
  [
    "hangs up while someone is speaking",
    async function* (audio) {
      const reader = audio.getReader();
      yield Buffer.from((await reader.read()).value!).toString();
      await reader.cancel();
    },
  ],
])("keeps the provider's words to itself when it %s", async (_, transcribe) => {
  const one = dictate(await serve(transcribe));
  one.send(say("Add"));
  one.send(say(" more"));
  expect(await one.end).toEqual({ error: "Dictation stopped working. Try again." });
});

it("stops transcribing for someone who left or went quiet", async () => {
  const signals: AbortSignal[] = [];
  const url = await serve(
    (audio, signal) => {
      signals.push(signal);
      return echo(audio, signal);
    },
    { silentMs: 60 },
  );
  const quiet = dictate(url);
  expect(await quiet.end).toEqual({ error: "No sound arrived from your microphone." });
  const left = dictate(url);
  left.send(say("Add"));
  await heard(left, "Add");
  left.cancel();
  await vi.waitFor(() => expect(signals.map(({ aborted }) => aborted)).toEqual([true, true]));
});

it("allows three dictations at once per person", async () => {
  const url = await serve(echo);
  const open = [dictate(url), dictate(url), dictate(url)];
  for (const each of open) {
    each.send(say("Hi"));
    await heard(each, "Hi");
  }
  expect(await dictate(url).end).toEqual({
    error: "You are already dictating in another tab.",
  });
  const two = dictate(url, "two");
  two.send(say("Hi"));
  await heard(two, "Hi");
  open[0]!.stop();
  await open[0]!.end;
  const next = dictate(url);
  next.send(say("Again"));
  await heard(next, "Again");
});

it("ignores commands it does not know", async () => {
  const url = await serve(echo);
  const socket = new WebSocket(url.replace("http", "ws") + "/v1/transcription", [
    "af.transcription.v1",
    "af.token.one",
  ]);
  const events: unknown[] = [];
  socket.on("message", (data) => events.push(JSON.parse((data as Buffer).toString())));
  await new Promise((resolve) => socket.on("open", resolve));
  socket.send("not JSON");
  socket.send('{"type":"later"}');
  socket.send(Buffer.from("Add"));
  socket.send('{"type":"stop"}');
  await new Promise((resolve) => socket.on("close", resolve));
  expect(events).toEqual([
    { type: "text", text: "Add" },
    { type: "text", text: "Add." },
    { type: "done", text: "Add." },
  ]);
});

it.skipIf(!hasTestDatabase)(
  "turns a spoken file name into a mention, in repositories the person can read",
  async () => {
    const db = await createTestDatabase();
    closing.push(() => db.cleanup());
    const fixture = await createGitFixture({ "db/migration.sql": "select 1", "app.ts": "" });
    closing.push(() => fixture.cleanup());
    const { store, pool } = db;
    const env = loadEnv({
      AF_PROFILE: "local",
      AF_GITHUB_ENABLED: "false",
      AF_GITLAB_ENABLED: "false",
    });
    const url = await serve(
      echo,
      {},
      {
        store,
        auth: createTokenAuth(store),
        privateRepositories: conversationRepositories(store, env),
      },
    );
    const people = ["member@example.test", "outsider@example.test"] as const;
    await syncCatalog(
      pool,
      {
        version: 1,
        defaults: { scmProvider: "git" },
        users: people.map((email) => ({ email, name: email, admin: false, scm: {} })),
        tlas: [
          {
            key: "DEV",
            name: "Dev",
            description: "",
            submission: "members",
            members: [people[0]],
            repos: [
              { name: "app", slug: fixture.path, aliases: [], description: "", readOnly: true },
            ],
          },
        ],
      },
      { scmProvider: "git" },
    );
    const files = [{ query: { tla: "DEV", repo: "app" }, prefix: "" }];
    const results = [];
    for (const email of people) {
      const token = generateToken();
      const user = await store.findUserByEmail(email);
      await store.createApiToken({ userId: user!.id, name: "test", tokenHash: hashToken(token) });
      const catalog = await createClient({ baseUrl: url, token }).catalog();
      expect(catalog.transcription).toEqual({ sampleRate: 1000 });
      const person = dictate(url, token, files);
      person.send(say("In migration.sql add a role"));
      await heard(person, "In migration.sql add a role").catch(() => undefined);
      person.stop();
      results.push(await person.end);
    }
    expect(results).toEqual([
      { text: 'In @"db/migration.sql" add a role.' },
      { text: "In migration.sql add a role." },
    ]);
  },
);
