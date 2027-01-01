/** The addresses of auto review's evaluations. Those that a page posts to change something. */

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Database, Query } from "../database";
import { logOf, nameOf, one, sharedRoutes } from "../evaluations/routes";
import { oneOf, Refused, skip, type Who } from "../http";
import { describeCase, listCases } from "./cases";
import { continueEvaluation, CONTINUED, createEvaluation, NEW_EVALUATION } from "./changes";
import { describeEvaluation, EVALUATION_KINDS, listEvaluations } from "./evaluations";
import { GRADED_FILTERS, gradedFindings, grading, RULING, ruleOn } from "./grading";
import { describeInstructions, knownVersions, listInstructions } from "./instructions";
import { latestReviews } from "./latest";
import { previewReviews } from "./report";
import { reviewerSettings, runnerOf, type EvaluationWorker } from "./runner";
import { offered, setup, type Models } from "./setup";
import { standing } from "./standing";
import { setTargets, TARGETS } from "./targets";
import { describeTrial } from "./trial";
import { trialTables } from "./trials";

export interface EvaluationParts {
  database: Database;
  /** Read each time, since the settings of one machine can change meanwhile. */
  models: () => Models;
  who?: Who;
  /** Runs them on this machine. In a deployment auto review does. */
  worker?: EvaluationWorker;
}

/** The version of some instructions. */
const hash = z.string().regex(/^[0-9a-z]{1,64}$/);

export function evaluationsApi(
  app: FastifyInstance,
  { database, models, who, worker }: EvaluationParts,
): void {
  const works = async () => (await runnerOf(database, worker)).works;
  /** Whether anybody runs trials now. Nothing starts where nobody ever would. */
  const wanted = async () => {
    const { state, works } = await runnerOf(database, worker);
    if (state === "off" || state === "new")
      throw new Refused(
        "Auto review runs no evaluations here. AF_AUTO_REVIEW_EVALUATIONS says so.",
      );
    return works;
  };
  /** In a deployment, auto review makes its tables itself. */
  const prepared = async (has: (db: Query) => Promise<boolean>) => {
    if (worker && !(await database.read("reviews", has))) await worker.prepare();
  };
  const log = logOf(app, who);

  sharedRoutes(app, {
    database,
    area: "reviews",
    who,
    path: "/evaluations",
    what: "auto review",
    preview: async (of) => previewReviews(database, { of, works: await works() }),
    prepared,
    goOn: async (id, body) => {
      const limit = CONTINUED.parse(body);
      await continueEvaluation(database, id, { ...limit, works: await wanted() });
      worker?.wake();
    },
  });

  app.get("/evaluations", async ({ query }) => {
    const { kind = "all", skip: from } = z
      .object({ kind: oneOf(["all", ...EVALUATION_KINDS]), skip })
      .parse(query);
    return listEvaluations(database, { kind, skip: from, works: await works() });
  });
  app.get("/evaluations/runner", () => runnerOf(database, worker));
  app.get("/evaluations/setup", async () => {
    await worker?.tell();
    return setup(database, models());
  });
  app.get("/evaluations/models", () => standing(database));
  app.get("/evaluations/cases", () => listCases(database));
  // Its ID has a slash in it.
  app.get("/evaluations/case", ({ query }) =>
    describeCase(database, z.object({ id: z.string().min(1).max(200) }).parse(query).id),
  );
  app.get("/evaluations/grading", () => grading(database));
  app.get("/evaluations/findings", ({ query }) =>
    gradedFindings(
      database,
      z
        .object({ filter: oneOf(GRADED_FILTERS), evaluation: z.uuid().optional(), skip })
        .parse(query),
    ),
  );
  app.get("/evaluations/versions", () => knownVersions(database));
  app.get("/evaluations/instructions", async () => {
    await worker?.tell();
    return listInstructions(database);
  });
  app.get("/evaluations/instructions/:version", ({ params, query }) =>
    describeInstructions(database, {
      ...z.object({ version: hash }).parse(params),
      ...z.object({ against: hash.optional() }).parse(query),
    }),
  );
  app.get("/evaluations/latest", async () => {
    await worker?.tell();
    return latestReviews(database, { works: await works() });
  });
  app.get("/evaluations/trials/:id", ({ params }) => describeTrial(database, one.parse(params).id));
  app.get("/evaluations/:id", async ({ params }) =>
    describeEvaluation(database, { ...one.parse(params), works: await works() }),
  );

  app.post("/evaluations", async (request, reply) => {
    const input = NEW_EVALUATION.parse(request.body);
    await prepared(async (db) => (await trialTables(db)) === "there");
    const works = await wanted();
    const available = offered(models(), await database.read("reviews", reviewerSettings));
    const by = nameOf(who, request);
    const created = await createEvaluation(database, input, { by, available, works });
    log(request, "Started an evaluation of auto review", { evaluation: created.id });
    worker?.wake();
    return reply.code(201).send(created);
  });
  app.post("/evaluations/targets", async (request) => {
    const { targets } = z.strictObject({ targets: TARGETS.nullable() }).parse(request.body);
    await setTargets(database, targets, nameOf(who, request));
    log(request, "Changed the targets for new instructions", { targets });
    return {};
  });
  app.post("/evaluations/findings/:id", async (request) => {
    const { id } = one.parse(request.params);
    await ruleOn(database, id, RULING.parse(request.body), nameOf(who, request));
    log(request, "Graded a finding", { finding: id });
    return {};
  });
}
