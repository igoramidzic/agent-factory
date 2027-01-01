/** The chat service and what is around it, made for one test chat and gone after it. */

import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { PERSON, type MergeRequestSeed, type RepositorySeed, type World } from "@af/chat-cases";
import { createClient, type AgentFactoryClient } from "@af/client";
import { CLAUDE_CODE } from "@af/core/model-name";
import type { Db } from "@af/db/connection";
import { serveClaudeCode } from "@af/models/claude-code/api-server";
import { fakeBraintrust, type FakeBraintrust } from "@af/tracing/testing";
import { stringify } from "yaml";
import type { Certificate } from "./certificate";
import { startGitLab, type SimulatedGitLab } from "./gitlab";
import { freePort, passedOn, start, type Environment, type Program } from "./processes";

/** The team that has all repositories. */
export const TEAM = "SHP";
/** Every schema of a test chat begins with this, which is how one that was left behind is known. */
export const SCHEMA_PREFIX = "chat_check_";

export interface Service {
  client: AgentFactoryClient;
  /** What this service calls the model that is tested. */
  model: string;
  gitlab: SimulatedGitLab;
  /** What the service recorded of its work, in the place of Braintrust. */
  traces: FakeBraintrust;
  /** The end of what the service wrote. */
  output: () => string;
  /** Set when it ended by itself. */
  exitCode: () => number | null | undefined;
  stop: () => Promise<void>;
}

/** The environment around a test chat broke. It says nothing about the app or the model. */
export class Broken extends Error {}

const STARTS_MS = 90_000;
const INDEXES_MS = 180_000;

export interface ServiceOptions {
  /** For the scratch schemas. */
  db: Db;
  /** Settings of this machine. Only a few of them are passed on. */
  env: Record<string, string | undefined>;
  certificate: Certificate;
  repositories: RepositorySeed[];
  requests: MergeRequestSeed[];
  world: World;
  model: string;
  /** What starts Claude Code; for tests. */
  claudeCode?: string[] | undefined;
  signal: AbortSignal;
}

export async function startService(options: ServiceOptions): Promise<Service> {
  const { db, certificate, world, signal } = options;
  // Its time tells `sweep` how old it is.
  const id = `${Math.floor(Date.now() / 1000)}_${randomBytes(4).toString("hex")}`;
  const directory = await mkdtemp(join(tmpdir(), "chat-check-"));
  const schemas = [SCHEMA_PREFIX + id, SCHEMA_PREFIX + id + "_index"] as const;
  /** Undone in reverse, also when the start fails halfway. */
  const undo: (() => Promise<unknown>)[] = [
    () => rm(directory, { recursive: true, force: true }),
    async () => {
      for (const schema of schemas) await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    },
  ];
  const stop = async () => {
    for (let step = undo.pop(); step; step = undo.pop()) await step().catch(() => undefined);
  };
  try {
    const traces = await fakeBraintrust();
    undo.push(() => traces.close());
    const gitlab = await startGitLab(
      join(directory, "gitlab"),
      certificate,
      options.repositories,
      options.requests,
    );
    undo.push(() => gitlab.close());

    // Programs trust this machine's own certificates too, such as those of a company's proxy.
    const own = options.env.NODE_EXTRA_CA_CERTS ?? options.env.SSL_CERT_FILE;
    const trusted = join(directory, "trusted.pem");
    const more = own ? await readFile(own, "utf8").catch(() => "") : "";
    await writeFile(trusted, `${more}\n${certificate.cert.toString()}`);
    const shared: Environment = {
      ...passedOn(options.env),
      NODE_EXTRA_CA_CERTS: trusted,
      GIT_SSL_CAINFO: trusted,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      AF_SCM_GITLAB_URL: gitlab.url,
      AF_CODEBASE_INDEX_DB_SCHEMA: schemas[1],
      LOG_LEVEL: "warn",
    };
    const work = join(directory, "work");
    await mkdir(work);

    if (world.index) {
      const job = start("codebase-index", work, {
        ...shared,
        AF_CODEBASE_INDEX_GITLAB: [
          ...new Set(options.repositories.map(({ path }) => path.split("/")[0])),
        ].join(","),
        AF_CODEBASE_INDEX_GITLAB_TOKEN: gitlab.indexToken,
      });
      undo.push(() => job.stop());
      const code = await within(job, INDEXES_MS, signal);
      if (code !== 0) throw new Broken("The codebase index was not built: " + job.output());
    }

    const catalog = join(directory, "factory.yaml");
    await writeFile(
      catalog,
      stringify({
        version: 1,
        defaults: { scmProvider: "gitlab" },
        tlas: [
          {
            key: TEAM,
            name: "Shop",
            submission: "any-user",
            repos: options.repositories
              .filter(({ access }) => access !== "none")
              .map(({ path, description }) => ({
                name: path.split("/").at(-1),
                slug: path,
                description,
              })),
          },
        ],
      }),
    );
    let { model } = options;
    let claude: Environment = {};
    if (model.startsWith(CLAUDE_CODE)) {
      // The service knows nothing of Claude Code, and takes it for the API of Anthropic.
      const server = await serveClaudeCode(options.claudeCode && { command: options.claudeCode });
      undo.push(() => server.stop());
      model = "anthropic:" + model.slice(CLAUDE_CODE.length);
      claude = { ANTHROPIC_BASE_URL: server.url, ANTHROPIC_API_KEY: server.key };
    }
    const port = await freePort();
    const program = start("api", work, {
      ...shared,
      ...claude,
      AF_PROFILE: "local",
      AF_AUTH_PROVIDER: "local",
      AF_LOCAL_USER_EMAIL: PERSON.email,
      AF_LOCAL_USER_NAME: PERSON.name,
      AF_API_HOST: "127.0.0.1",
      AF_API_PORT: String(port),
      AF_DB_SCHEMA: schemas[0],
      AF_AUTO_MIGRATE: "true",
      AF_CONFIG_PATH: catalog,
      AF_DATA_DIR: join(directory, "data"),
      AF_SCM_PROVIDER: "gitlab",
      AF_GITHUB_ENABLED: "false",
      AF_GITLAB_ENABLED: "true",
      AF_GITLAB_OAUTH_CLIENT_ID: "chat-evaluator",
      AF_JIRA_DEMO: "true",
      AF_JIRA_PLUGIN_MODE: "demo",
      AF_AVAILABLE_MODELS: model,
      AF_DEFAULT_MODEL: model,
      AF_AUTHOR_MODEL: model,
      AF_TITLE_MODEL: "off",
      AF_SUGGESTIONS_MINUTES: world.project ? "2" : "0",
      AF_ADMIN_ENABLED: "false",
      // Its own record of its work says which tools were called. It is sent to this process.
      AF_BRAINTRUST_PROJECT: "chat-evaluator",
      AF_BRAINTRUST_CONTENT: "true",
      BRAINTRUST_API_KEY: "none",
      BRAINTRUST_API_URL: traces.url,
    });
    undo.push(() => program.stop());
    const client = createClient({ baseUrl: `http://127.0.0.1:${port}` });
    for (const until = Date.now() + STARTS_MS; ; await sleep(200, undefined, { signal })) {
      if (program.exitCode() !== undefined || Date.now() > until)
        throw new Broken("The chat service did not start: " + program.output());
      if (await client.me().then(Boolean, () => false)) break;
    }
    await connect(client, gitlab, world);
    const { output, exitCode } = program;
    return { client, model, gitlab, traces, output, exitCode, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function within(program: Program, ms: number, signal: AbortSignal) {
  const timer = new AbortController();
  const late = sleep(ms, undefined, { signal: AbortSignal.any([timer.signal, signal]) });
  try {
    return await Promise.race([program.ended, late]);
  } finally {
    timer.abort();
    late.catch(() => undefined);
  }
}

/** What the person did before the chat: they connected their accounts and taught the app about them. */
async function connect(client: AgentFactoryClient, gitlab: SimulatedGitLab, world: World) {
  if (world.gitlab)
    await client.connectGitLab({
      code: gitlab.code,
      codeVerifier: randomBytes(32).toString("hex"),
      redirectUri: "http://127.0.0.1/connected",
    });
  if (world.jira) {
    await client.connectPlugin("jira");
    for (const [key, body] of world.jira.comments ?? []) {
      const id = Number(key.split("-")[1]);
      const issue = (await client.jiraBoard()).issues.find((entry) => entry.id === id);
      if (!issue) throw new Broken(`The sample board has no ${key}.`);
      const { revision } = issue;
      await client.changeJira({ action: "comment", id, revision, body, nonce: randomUUID() });
    }
  }
  if (world.project) {
    const repo = world.project.with.split("/").at(-1)!;
    await client.saveProject({ name: "Shop", repositories: [{ tla: TEAM, repo }] });
  }
  if (world.memories)
    await client.changeMemories({ remember: world.memories.map((text) => ({ text })) });
  for (const skill of world.skills ?? []) await client.saveSkill(skill);
}

/** Longer than any test chat takes. */
const OLD_SECONDS = 2 * 60 * 60;

/** Removes the schemas of test chats whose process was killed before it could do that itself. */
export async function sweep(db: Db): Promise<number> {
  const { rows } = await db.query<{ name: string }>(
    `SELECT nspname AS name FROM pg_namespace
     WHERE nspname ~ $1 AND split_part(nspname,'_',3)::bigint<extract(epoch FROM now())-$2`,
    [`^${SCHEMA_PREFIX}[0-9]{10}_[0-9a-f]{8}(_index)?$`, OLD_SECONDS],
  );
  for (const { name } of rows) await db.query(`DROP SCHEMA IF EXISTS ${name} CASCADE`);
  return rows.length;
}
