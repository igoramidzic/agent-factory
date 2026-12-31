/**
 * The addresses that the pages of the admin app ask. The service of the chats has them where it is
 * deployed, and the admin app has them on one machine. All of them only read, except for the one that
 * asks Cloud Run to start the job of the index, those that save which repositories are chosen, and those
 * of the evaluations of auto review and of the chats.
 */

import { SHARED_KINDS } from "@af/core";
import type { FastifyInstance } from "fastify";
import { z, ZodError } from "zod";
import { chatEvaluationsApi, type ChatEvaluatorParts } from "./chat-evaluations/routes";
import { failures } from "./chat-failures";
import { adoption, usage } from "./chat-usage";
import { activeChats, endedTurns, TURN_OUTCOMES, type ActiveChat } from "./chats";
import { addChoices, type ChoiceParts } from "./choices";
import { answer, QUESTIONS } from "./codebase-index/answers";
import { IndexBrowser } from "./codebase-index/browser";
import { CatalogCache, type Catalog } from "./codebase-index/catalog";
import { describeName, listNames, listPlaces, type ListedName } from "./codebase-index/names";
import {
  describeRepository,
  findRepositories,
  listRepositories,
  REPOSITORY_SORTS,
  REPOSITORY_STATES,
  type FoundRepository,
} from "./codebase-index/repositories";
import { indexState, listRuns } from "./codebase-index/runs";
import { RunStarter, type StartJob } from "./codebase-index/starter";
import { AreaError, type Area } from "./database";
import { evaluationsApi, type EvaluationParts } from "./evaluations/routes";
import {
  feedback,
  FINDING_OUTCOMES,
  FINDING_SORTS,
  listFindings,
  SEGMENTS,
  SEVERITIES,
} from "./findings";
import { Failed, NotFound, oneOf, Refused, skip, text, type Who } from "./http";
import { overview } from "./overview";
import { reviewFailures, reviewUsage } from "./review-runs";
import {
  describeReview,
  listReviews,
  REVIEW_FILTERS,
  reviewQueue,
  watched,
  watchedProjects,
} from "./reviews";
import type { AdminSettings } from "./settings";
import { TIME_UNITS } from "./time";

/** What the pages need to know about where they are. */
export interface AppInfo {
  /** The database and its server, without anything that opens it. */
  database: { name: string; host: string };
  /** Where each part has its tables. */
  schemas: Record<Area, string>;
  gitlabUrl: string;
  /** Whether this is a deployment, where nobody can run a command or edit `.env`. */
  deployed: boolean;
  /** Whether runs of the index can be started here, by asking the deployed job. */
  startsRuns: boolean;
  /** Whether the chats can be evaluated here. */
  evaluator: boolean;
}

export interface Problem {
  message: string;
  /** Set when one of the parts cannot be read, and why. */
  area?: Area;
  problem?: AreaError["problem"];
}

/** What has a text in its name, for a quick jump there. */
export interface Found {
  repositories: FoundRepository[];
  names: ListedName[];
}
const FOUND = 8;

export interface AdminParts extends EvaluationParts {
  settings: AdminSettings;
  deployed: boolean;
  /** Tells a run that ended with its process, whatever its row still says. */
  isOver?: (run: string) => boolean;
  /** Lets people choose the repositories of the index and of auto review. */
  choices: ChoiceParts;
  /** Starts the deployed job of the index. Without it nobody can do that here. */
  startJob?: StartJob;
  /** Holds test chats, which takes a machine that can start the programs of each. */
  evaluator?: ChatEvaluatorParts;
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
/** The last days or weeks. Without a unit it is a quarter. */
const time = z.object({
  last: z.coerce.number().int().min(1).max(31).default(12),
  unit: z.enum(TIME_UNITS).default("week"),
  zone,
});

/** Where the data is, for the page. The address of a database can hold its password. */
export function databaseOf(settings: AdminSettings): AppInfo["database"] {
  const { AF_DB_AUTH, AF_DB_NAME, AF_DB_HOST, DATABASE_URL } = settings;
  if (AF_DB_AUTH === "gcp-iam") return { name: AF_DB_NAME ?? "", host: AF_DB_HOST ?? "" };
  if (!URL.canParse(DATABASE_URL)) return { name: "PostgreSQL", host: "" };
  const { pathname, hostname } = new URL(DATABASE_URL);
  return { name: decodeURIComponent(pathname.slice(1)) || "PostgreSQL", host: hostname };
}

/** Adds the addresses to a part of a server that has nothing else in it. Who may ask is up to that. */
export function adminApi(
  app: FastifyInstance,
  { settings, deployed, isOver, startJob, choices, evaluator, ...parts }: AdminParts,
): void {
  const { database, who } = parts;
  const browser = new IndexBrowser(database.pools.index);
  const catalog = new CatalogCache(database);
  /** Answers from the index, whose reader has a connection of its own. */
  const fromIndex = <T>(work: (known: Catalog) => Promise<T> | T) =>
    database.explained("index", async () => work(await catalog.get()));
  const index = () => indexState(database, isOver);

  app.addHook("onRequest", async (_request, reply) => {
    reply.header("cache-control", "private, no-store").header("x-content-type-options", "nosniff");
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AreaError) {
      // Without its tables a part is not set up, which is no mistake.
      if (error.problem !== "missing") request.log.warn(error);
      return reply
        .code(503)
        .send({ message: error.said, area: error.area, problem: error.problem } satisfies Problem);
    }
    if (error instanceof NotFound) return reply.code(404).send({ message: error.message });
    if (error instanceof Refused) return reply.code(409).send({ message: error.message });
    if (error instanceof Failed) {
      request.log.error(error.said);
      return reply.code(502).send({ message: error.message } satisfies Problem);
    }
    if (error instanceof ZodError)
      return reply.code(400).send({ message: z.prettifyError(error) } satisfies Problem);
    const { statusCode = 500, message } = error as { statusCode?: number; message: string };
    if (statusCode < 500) return reply.code(statusCode).send({ message } satisfies Problem);
    request.log.error(error);
    return reply.code(500).send({ message: "Something went wrong here. The log says what." });
  });

  const api = (path: string, handler: (request: { params: unknown; query: unknown }) => unknown) =>
    app.get(path, async (request) => handler(request));

  api("/app", (): AppInfo => ({
    database: databaseOf(settings),
    schemas: database.schemas,
    gitlabUrl: settings.AF_SCM_GITLAB_URL,
    deployed,
    startsRuns: !!startJob,
    evaluator: !!evaluator,
  }));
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
    return listRepositories(database, filter);
  });
  api("/index/repositories/:id", ({ params }) => {
    const { id } = repositoryId.parse(params);
    return describeRepository(database, id);
  });
  api("/index/repositories/:id/names", ({ params, query }) => {
    const { id } = repositoryId.parse(params);
    const filter = z.object({ role: role.optional(), kind, text, skip }).parse(query);
    return database.explained("index", () => browser.own(id, filter));
  });
  api("/index/names", ({ query }) => {
    const filter = z.object({ kind, text, skip }).parse(query);
    return fromIndex((known) => listNames(browser, known, filter));
  });
  const nameId = z.object({ kind: z.enum(SHARED_KINDS), key: z.string().min(1).max(1000) });
  api("/index/name", ({ query }) => {
    const name = nameId.parse(query);
    return database.explained("index", () => describeName(browser, name));
  });
  api("/index/name/places", ({ query }) => {
    const { kind, key, ...filter } = nameId.extend({ text, version: text, skip }).parse(query);
    return fromIndex((known) => listPlaces(browser, known, { kind, key }, filter));
  });
  api("/index/find", ({ query }) => {
    const wanted = z.object({ text }).parse(query);
    return fromIndex(async (known): Promise<Found> => {
      const [repositories, { rows: names }] = await Promise.all([
        findRepositories(database, wanted.text, FOUND),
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
  if (startJob) addStart(app, new RunStarter(database, startJob), who);

  addChoices(app, database, choices, who);

  // Auto review.
  api("/reviews/queue", () => reviewQueue(database));
  api("/reviews/watched", () => watched(database));
  api("/reviews/projects", ({ query }) =>
    watchedProjects(database, z.object({ scope: z.uuid().optional(), text, skip }).parse(query)),
  );
  api("/reviews/usage", ({ query }) => reviewUsage(database, time.parse(query)));
  api("/reviews/failures", ({ query }) => reviewFailures(database, time.parse(query)));
  api("/reviews/feedback", ({ query }) =>
    feedback(
      database,
      z
        .object({
          ...time.shape,
          by: oneOf(SEGMENTS),
          text,
          severity: oneOf(SEVERITIES),
          model: text,
          reviewer: text,
        })
        .parse(query),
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
          model: text,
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
  evaluationsApi(app, parts);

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
  api("/chats/failures", ({ query }) => failures(database, time.parse(query)));
  api("/chats/usage", ({ query }) => usage(database, time.parse(query)));
  api("/chats/adoption", ({ query }) => adoption(database, time.parse(query)));
  if (evaluator) chatEvaluationsApi(app, { database, who, evaluator });

  app.get("/*", async (_request, reply) =>
    reply.code(404).send({ message: "There is no such address." } satisfies Problem),
  );
}

function addStart(app: FastifyInstance, starter: RunStarter, who?: Who) {
  app.get("/index/start", () => starter.pending());
  app.post("/index/start", async (request, reply) => {
    const { reset } = z.strictObject({ reset: z.boolean() }).parse(request.body);
    const { id, name } = who?.(request) ?? { id: null, name: "Somebody" };
    const run = await starter.start({ by: name, reset });
    // Not the log of the request, which only has what goes wrong.
    app.log.info({ user: id, reset }, "Started a run of the codebase index");
    return reply.code(202).send(run);
  });
}
