/** The addresses of the experiments. Some of them change something, which no other page does here. */

import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Database } from "../database";
import { oneOf, Refused, skip, type Who } from "../http";
import { describeCase, listCases } from "./cases";
import {
  continueExperiment,
  CONTINUED,
  createExperiment,
  deleteExperiment,
  describeExperiment,
  listExperiments,
  NEW_EXPERIMENT,
  stopExperiment,
} from "./experiments";
import { runnerOf, type ExperimentWorker } from "./runner";
import { GRADED_FILTERS, gradedFindings, grading, setup, standing, type Models } from "./standing";
import { describeTrial, RULING, ruleOn } from "./trial";
import { hasTrials } from "./trials";

export interface ExperimentParts {
  database: Database;
  /** Read each time, since the settings of one machine can change meanwhile. */
  models: () => Models;
  who?: Who;
  /** Runs them on this machine. In a deployment auto review does. */
  worker?: ExperimentWorker;
}

const one = z.object({ id: z.uuid() });

export function experimentsApi(
  app: FastifyInstance,
  { database, models, who, worker }: ExperimentParts,
): void {
  const works = async () => (await runnerOf(database, worker)).works;
  /** Whether anybody runs trials now. Nothing starts where nobody ever would. */
  const wanted = async () => {
    const { state, works } = await runnerOf(database, worker);
    if (state === "off" || state === "new")
      throw new Refused(
        "Auto review runs no experiments here. AF_AUTO_REVIEW_EXPERIMENTS says so.",
      );
    return works;
  };
  /** Says who changed what. The log of a request only has what goes wrong. */
  const changed = (request: FastifyRequest, message: string, fields: Record<string, unknown>) =>
    app.log.info({ ...(who && { user: who(request).id }), ...fields }, message);

  app.get("/experiments", async ({ query }) =>
    listExperiments(database, { ...z.object({ skip }).parse(query), works: await works() }),
  );
  app.get("/experiments/runner", () => runnerOf(database, worker));
  app.get("/experiments/setup", () => setup(database, models()));
  app.get("/experiments/models", () => standing(database));
  app.get("/experiments/cases", () => listCases(database));
  // Its ID has a slash in it.
  app.get("/experiments/case", ({ query }) =>
    describeCase(database, z.object({ id: z.string().min(1).max(200) }).parse(query).id),
  );
  app.get("/experiments/grading", () => grading(database));
  app.get("/experiments/findings", ({ query }) =>
    gradedFindings(database, z.object({ filter: oneOf(GRADED_FILTERS), skip }).parse(query)),
  );
  app.get("/experiments/trials/:id", ({ params }) => describeTrial(database, one.parse(params).id));
  app.get("/experiments/:id", async ({ params }) =>
    describeExperiment(database, { ...one.parse(params), works: await works() }),
  );

  app.post("/experiments", async (request, reply) => {
    const input = NEW_EXPERIMENT.parse(request.body);
    if (worker && !(await database.read("reviews", hasTrials))) await worker.prepare();
    await wanted();
    const { available } = await setup(database, models()).then(({ models }) => ({
      available: models,
    }));
    const by = who?.(request).name ?? null;
    const created = await createExperiment(database, input, {
      ...{ by, available, works: await works() },
    });
    changed(request, "Started an experiment", { experiment: created.id });
    worker?.wake();
    return reply.code(201).send(created);
  });
  app.post("/experiments/:id/stop", async (request) => {
    const { id } = one.parse(request.params);
    await stopExperiment(database, id);
    changed(request, "Stopped an experiment", { experiment: id });
    return {};
  });
  app.post("/experiments/:id/continue", async (request) => {
    const { id } = one.parse(request.params);
    const limit = CONTINUED.parse(request.body);
    await continueExperiment(database, id, { ...limit, works: await wanted() });
    changed(request, "Let an experiment go on", { experiment: id });
    worker?.wake();
    return {};
  });
  app.post("/experiments/:id/delete", async (request) => {
    const { id } = one.parse(request.params);
    await deleteExperiment(database, id);
    changed(request, "Deleted an experiment", { experiment: id });
    return {};
  });
  app.post("/experiments/findings/:id", async (request) => {
    const { id } = one.parse(request.params);
    await ruleOn(database, id, RULING.parse(request.body), who?.(request).name ?? null);
    changed(request, "Graded a finding", { finding: id });
    return {};
  });
}
