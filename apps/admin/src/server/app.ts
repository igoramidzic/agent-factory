/** The addresses of the admin app, and what every request has to pass. */

import { SHARED_KINDS } from "@af/core";
import fastify, { LogController, type FastifyInstance } from "fastify";
import { z, ZodError } from "zod";
import { activeChats, endedTurns, failures, TURN_OUTCOMES, usage, type ActiveChat } from "./chats";
import { answer, QUESTIONS } from "./codebase-index/answers";
import { IndexBrowser, ORIGINS } from "./codebase-index/browser";
import { CatalogCache, type Catalog } from "./codebase-index/catalog";
import type { Job } from "./codebase-index/job";
import { describeName, listEnds, listNames, listOwn, type NameRow } from "./codebase-index/names";
import {
  describeRepository,
  findRepositories,
  linked,
  listRepositories,
  reached,
  REPOSITORY_SORTS,
  REPOSITORY_STATES,
  type FoundRepository,
} from "./codebase-index/repositories";
import { indexed, indexState, listRuns } from "./codebase-index/runs";
import { AreaError, type Area, type Database } from "./database";
import { refusal } from "./guard";
import { NotFound, oneOf, Refused, skip, text } from "./http";
import { overview } from "./overview";
import {
  describeReview,
  FINDING_OUTCOMES,
  FINDING_SORTS,
  findingWeeks,
  listFindings,
  listReviews,
  REVIEW_FILTERS,
  reviewQueue,
  SEVERITIES,
  watched,
  watchedProjects,
} from "./reviews";
import type { Settings } from "./settings";

/** What the pages need to know about where they are. */
export interface AppInfo {
  /** The database and its server, without anything that opens it. */
  database: { name: string; host: string };
  /** Where each of the three parts has its tables. */
  schemas: Record<Area, string>;
  gitlabUrl: string;
  /** Whether this is the dev environment, seen from another machine. */
  onDev: boolean;
}

export interface Problem {
  message: string;
  /** Set when one of the three parts cannot be read, and why. */
  area?: Area;
  problem?: AreaError["problem"];
}

/** What has a text in its name, for a quick jump there. */
export interface Found {
  repositories: FoundRepository[];
  names: NameRow[];
}
const FOUND = 8;

export interface AppParts {
  settings: Settings;
  database: Database;
  job: Job;
}

const uuid = z.object({ id: z.uuid() });
/** The index counts its repositories. */
const repositoryId = z.object({ id: z.string().regex(/^\d{1,18}$/) });
const kind = oneOf(SHARED_KINDS);
const role = z.enum(["provides", "uses"]);
const flag = z.preprocess((value) => value === "true" || value === "1", z.boolean());
const zone = z
  .string()
  .default("UTC")
  .refine((name) => {
    try {
      return !!new Intl.DateTimeFormat("en", { timeZone: name });
    } catch {
      return false;
    }
  }, "Unknown time zone.");
const days = z.coerce.number().int().min(1).max(365).default(30);

/** Where the data is, for the page. The address of a database can hold its password. */
export function databaseOf(settings: Settings): AppInfo["database"] {
  const { AF_DB_AUTH, AF_DB_NAME, AF_DB_HOST, DATABASE_URL } = settings;
  if (AF_DB_AUTH === "gcp-iam") return { name: AF_DB_NAME ?? "", host: AF_DB_HOST ?? "" };
  if (!URL.canParse(DATABASE_URL)) return { name: "PostgreSQL", host: "" };
  const { pathname, hostname } = new URL(DATABASE_URL);
  return { name: decodeURIComponent(pathname.slice(1)) || "PostgreSQL", host: hostname };
}

export function createApp({ settings, database, job }: AppParts): FastifyInstance {
  const app = fastify({
    logger: { level: settings.LOG_LEVEL },
    logController: new LogController({ disableRequestLogging: true }),
    // An open page asks again and again, and would keep the app from ending.
    forceCloseConnections: true,
  });
  const browser = new IndexBrowser(database.pools.index);
  const catalog = new CatalogCache(database, browser);
  /** Answers from the index, whose reader has a connection of its own. */
  const fromIndex = <T>(work: (known: Catalog) => Promise<T> | T) =>
    database.explained("index", async () => work(await catalog.get()));

  /**
   * Every request passes here first, whatever it asks for. Once people have to sign in, this is
   * where to ask who they are and what they may do.
   */
  app.addHook("onRequest", async (request, reply) => {
    const { url, headers, method } = request;
    const refused = refusal({ url, headers }, settings.AF_ADMIN_URL);
    reply.header("X-Content-Type-Options", "nosniff").header("Referrer-Policy", "same-origin");
    if (refused) return reply.code(403).send({ message: refused } satisfies Problem);
    // Another site can only send other types without being asked for leave first.
    if (
      method !== "GET" &&
      method !== "HEAD" &&
      !/^application\/json\b/.test(headers["content-type"] ?? "")
    )
      return reply.code(415).send({ message: "Send JSON." } satisfies Problem);
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AreaError)
      return reply
        .code(503)
        .send({ message: error.said, area: error.area, problem: error.problem } satisfies Problem);
    if (error instanceof NotFound) return reply.code(404).send({ message: error.message });
    if (error instanceof Refused) return reply.code(409).send({ message: error.message });
    if (error instanceof ZodError)
      return reply.code(400).send({ message: z.prettifyError(error) } satisfies Problem);
    const { statusCode = 500, message } = error as { statusCode?: number; message: string };
    if (statusCode < 500) return reply.code(statusCode).send({ message } satisfies Problem);
    request.log.error(error);
    return reply
      .code(500)
      .send({ message: "Something went wrong here. The log of the admin app says what." });
  });

  const api = (path: string, handler: (request: { params: unknown; query: unknown }) => unknown) =>
    app.get("/api" + path, async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      return handler(request);
    });

  api("/app", (): AppInfo => ({
    database: databaseOf(settings),
    schemas: database.schemas,
    gitlabUrl: settings.AF_SCM_GITLAB_URL,
    onDev: !!settings.onDev,
  }));
  /** A run of this app is over with its process, whatever its row still says. */
  const index = async () => {
    const state = await indexState(database);
    return !state?.running || job.goesOn(state.running.id)
      ? state
      : { ...state, running: null, workingOn: [] };
  };
  api("/overview", () => overview(database, index));

  // The codebase index.
  api("/index", index);
  api("/index/filters", () => fromIndex(({ groups, languages }) => ({ groups, languages })));
  api("/index/repositories", ({ query }) => {
    const filter = z
      .object({
        text,
        group: text,
        language: text,
        state: oneOf(REPOSITORY_STATES),
        sort: oneOf(REPOSITORY_SORTS),
        skip,
      })
      .parse(query);
    return fromIndex((known) => listRepositories(database, known, filter));
  });
  api("/index/repositories/:id", ({ params }) => {
    const { id } = repositoryId.parse(params);
    return fromIndex((known) => describeRepository(database, browser, known, id));
  });
  api("/index/repositories/:id/linked", ({ params, query }) => {
    const { id } = repositoryId.parse(params);
    const filter = z
      .object({ side: z.enum(["uses", "usedBy"]), text, other: text, skip })
      .parse(query);
    return fromIndex((known) => linked(browser, known, id, filter));
  });
  api("/index/repositories/:id/names", ({ params, query }) => {
    const { id } = repositoryId.parse(params);
    const filter = z.object({ role: role.optional(), kind, text, skip }).parse(query);
    return fromIndex((known) => listOwn(browser, known, id, filter));
  });
  api("/index/repositories/:id/reach", ({ params }) => {
    const { id } = repositoryId.parse(params);
    return fromIndex((known) => reached(browser, known, id));
  });
  api("/index/names", ({ query }) => {
    const filter = z.object({ kind, text, from: oneOf(ORIGINS), skip }).parse(query);
    return fromIndex((known) => listNames(browser, known, filter));
  });
  const nameId = z.object({ kind: z.enum(SHARED_KINDS), key: z.string().min(1).max(1000) });
  api("/index/name", ({ query }) => {
    const name = nameId.parse(query);
    return database.explained("index", () => describeName(browser, name));
  });
  api("/index/name/ends", ({ query }) => {
    const { kind, key, ...filter } = nameId
      .extend({ role, text, version: text, skip })
      .parse(query);
    return fromIndex((known) => listEnds(browser, known, { kind, key }, filter));
  });
  api("/index/find", ({ query }) => {
    const wanted = z.object({ text }).parse(query);
    return fromIndex(async (known): Promise<Found> => {
      const [repositories, { rows: names }] = await Promise.all([
        findRepositories(database, known, wanted.text, FOUND),
        listNames(browser, known, { ...wanted, skip: 0, most: FOUND }),
      ]);
      return { repositories, names };
    });
  });
  api("/index/answer", ({ query }) => {
    const question = QUESTIONS.parse(query);
    return fromIndex((known) => answer(browser, known, question));
  });
  api("/index/runs", ({ query }) => listRuns(database, z.object({ skip }).parse(query).skip));
  api("/index/job", ({ query }) => job.look(z.object({ after: skip }).parse(query).after));
  api("/index/job/plan", async () => job.plan(await indexed(database)));
  app.post("/api/index/job", async ({ body }, reply) => {
    const { dropping } = z.strictObject({ dropping: z.int().min(0) }).parse(body);
    // It would go by the settings of this machine, and remove what they do not name.
    if (settings.onDev)
      throw new Refused(
        "The index of the dev environment is only read here. Its own job fills it.",
      );
    if ((await index())?.running)
      throw new Refused("Another run is in progress. Wait until it has ended.");
    const plan = job.plan(await indexed(database));
    if (plan.problem) throw new Refused("The settings do not allow a run. Look at them again.");
    // Whoever starts it has to have seen what it removes. The settings may have changed since.
    const { count } = plan.dropped;
    if (count > dropping)
      throw new Refused(
        `This run would remove ${count} ${count === 1 ? "repository" : "repositories"} from the index. Look at its settings again.`,
      );
    job.start();
    return reply.code(202).send(job.look());
  });
  app.post("/api/index/job/stop", async (_request, reply) => {
    void job.stop();
    return reply.code(202).send(job.look());
  });

  // Auto review.
  api("/reviews/queue", () => reviewQueue(database));
  api("/reviews/watched", () => watched(database));
  api("/reviews/projects", ({ query }) =>
    watchedProjects(database, z.object({ scope: z.uuid().optional(), text, skip }).parse(query)),
  );
  api("/reviews/weeks", ({ query }) =>
    findingWeeks(
      database,
      z.object({ weeks: z.coerce.number().int().min(1).max(52).default(12), zone }).parse(query),
    ),
  );
  api("/reviews/findings", ({ query }) =>
    listFindings(
      database,
      z
        .object({
          text,
          severity: oneOf(SEVERITIES),
          outcome: oneOf(FINDING_OUTCOMES),
          sort: oneOf(FINDING_SORTS),
          skip,
        })
        .parse(query),
    ),
  );
  api("/reviews", ({ query }) =>
    listReviews(
      database,
      z
        .object({ text, filter: oneOf(REVIEW_FILTERS), project: text, open: flag, skip })
        .parse(query),
    ),
  );
  api("/reviews/:id", ({ params }) => describeReview(database, uuid.parse(params).id));

  // The chats.
  api("/chats/active", (): Promise<ActiveChat[]> => activeChats(database));
  api("/chats/turns", ({ query }) =>
    endedTurns(
      database,
      z
        .object({
          outcome: oneOf(TURN_OUTCOMES),
          person: z.uuid().optional(),
          before: z
            .string()
            .regex(/^\d{1,18}$/)
            .optional(),
        })
        .parse(query),
    ),
  );
  api("/chats/failures", ({ query }) => failures(database, z.object({ days }).parse(query).days));
  api("/chats/usage", ({ query }) => usage(database, z.object({ days, zone }).parse(query)));

  app.get("/api/*", async (_request, reply) =>
    reply.code(404).send({ message: "There is no such address." } satisfies Problem),
  );
  return app;
}
