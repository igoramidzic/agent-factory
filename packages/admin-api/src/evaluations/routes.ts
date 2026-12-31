/** The addresses of the evaluations. Those that a page posts to change something. */

import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Database } from "../database";
import { oneOf, Refused, skip, type Who } from "../http";
import { describeCase, listCases } from "./cases";
import { TARGETS } from "./comparison";
import {
  continueEvaluation,
  CONTINUED,
  createEvaluation,
  deleteEvaluation,
  describeEvaluation,
  EVALUATION_KINDS,
  listEvaluations,
  NEW_EVALUATION,
  stopEvaluation,
} from "./evaluations";
import { describeInstructions, knownVersions, listInstructions } from "./instructions";
import { comparisonOn, reportOn, setTargets } from "./report";
import { runnerOf, type EvaluationWorker } from "./runner";
import {
  GRADED_FILTERS,
  gradedFindings,
  grading,
  offered,
  reviewerSettings,
  setup,
  standing,
  type Models,
} from "./standing";
import { describeTrial, RULING, ruleOn } from "./trial";
import { trialTables } from "./trials";

export interface EvaluationParts {
  database: Database;
  /** Read each time, since the settings of one machine can change meanwhile. */
  models: () => Models;
  who?: Who;
  /** Runs them on this machine. In a deployment auto review does. */
  worker?: EvaluationWorker;
}

const one = z.object({ id: z.uuid() });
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
  /** Says who changed what. The log of a request only has what goes wrong. */
  const changed = (request: FastifyRequest, message: string, fields: Record<string, unknown>) =>
    app.log.info({ ...(who && { user: who(request).id }), ...fields }, message);

  app.get("/evaluations", async ({ query }) => {
    const { kind = "reviews", skip: from } = z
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
  app.get("/evaluations/report", async ({ query }) =>
    reportOn(database, {
      id: z.object({ of: z.uuid().optional() }).parse(query).of,
      works: await works(),
    }),
  );
  app.get("/evaluations/comparison", async ({ query }) => {
    const { of: id, with: against } = z
      .object({ of: z.uuid().optional(), with: z.uuid().optional() })
      .parse(query);
    return comparisonOn(database, { id, against, works: await works() });
  });
  app.get("/evaluations/trials/:id", ({ params }) => describeTrial(database, one.parse(params).id));
  app.get("/evaluations/:id", async ({ params }) =>
    describeEvaluation(database, { ...one.parse(params), works: await works() }),
  );

  app.post("/evaluations", async (request, reply) => {
    const input = NEW_EVALUATION.parse(request.body);
    if (worker && (await database.read("reviews", trialTables)) !== "there") await worker.prepare();
    const works = await wanted();
    const available = offered(models(), await database.read("reviews", reviewerSettings));
    const by = who?.(request).name ?? null;
    const created = await createEvaluation(database, input, { by, available, works });
    changed(request, "Started an evaluation", { evaluation: created.id });
    worker?.wake();
    return reply.code(201).send(created);
  });
  app.post("/evaluations/:id/stop", async (request) => {
    const { id } = one.parse(request.params);
    await stopEvaluation(database, id);
    changed(request, "Stopped an evaluation", { evaluation: id });
    return {};
  });
  app.post("/evaluations/:id/continue", async (request) => {
    const { id } = one.parse(request.params);
    const limit = CONTINUED.parse(request.body);
    await continueEvaluation(database, id, { ...limit, works: await wanted() });
    changed(request, "Let an evaluation go on", { evaluation: id });
    worker?.wake();
    return {};
  });
  app.post("/evaluations/:id/delete", async (request) => {
    const { id } = one.parse(request.params);
    await deleteEvaluation(database, id);
    changed(request, "Deleted an evaluation", { evaluation: id });
    return {};
  });
  app.post("/evaluations/targets", async (request) => {
    const { targets } = z.strictObject({ targets: TARGETS.nullable() }).parse(request.body);
    await setTargets(database, targets, who?.(request).name ?? null);
    changed(request, "Changed the targets for new instructions", { targets });
    return {};
  });
  app.post("/evaluations/findings/:id", async (request) => {
    const { id } = one.parse(request.params);
    await ruleOn(database, id, RULING.parse(request.body), who?.(request).name ?? null);
    changed(request, "Graded a finding", { finding: id });
    return {};
  });
}
