/** The addresses of the test chats. Those that a page posts to change something. */

import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Database } from "../database";
import type { ExperimentWorker } from "../experiments/runner";
import { skip, type Who } from "../http";
import {
  checkSetup,
  continueChecks,
  createChecks,
  deleteChecks,
  describeCheckTrial,
  describeChecks,
  hasRuns,
  listChecks,
  NEW_CHECKS,
  stopChecks,
  type ChatModels,
} from "./runs";

export interface CheckParts {
  /** Read each time, since the settings of one machine can change meanwhile. */
  models: () => ChatModels;
  /** Holds the test chats on this machine. */
  worker: ExperimentWorker;
}

/** Who holds the test chats, as a page shows it. */
export interface CheckRunner {
  /** `broken`: the process that holds them ended with an error. */
  state: "ready" | "broken";
  atOnce: number;
  /** What the process said last, if it is broken. */
  said: string[];
}

function runnerOf(worker: ExperimentWorker): CheckRunner {
  const { atOnce, said } = worker.look();
  return { state: said ? "broken" : "ready", atOnce, said: said ?? [] };
}

const one = z.object({ id: z.uuid() });

export function checksApi(
  app: FastifyInstance,
  { database, who, checks }: { database: Database; who?: Who; checks: CheckParts },
): void {
  const { worker, models } = checks;
  const works = () => worker.look().running;
  /** Says who changed what. The log of a request only has what goes wrong. */
  const changed = (request: FastifyRequest, message: string, run: string) =>
    app.log.info({ ...(who && { user: who(request).id }), run }, message);

  app.get("/checks", ({ query }) =>
    listChecks(database, { ...z.object({ skip }).parse(query), works: works() }),
  );
  app.get("/checks/runner", async () => runnerOf(worker));
  app.get("/checks/setup", async () => checkSetup(models()));
  app.get("/checks/trials/:id", ({ params }) => describeCheckTrial(database, one.parse(params).id));
  app.get("/checks/:id", ({ params }) =>
    describeChecks(database, { ...one.parse(params), works: works() }),
  );

  app.post("/checks", async (request, reply) => {
    const input = NEW_CHECKS.parse(request.body);
    if (!(await database.read("checks", hasRuns))) await worker.prepare();
    const by = who?.(request).name ?? null;
    const { models: available } = checkSetup(models());
    const created = await createChecks(database, input, { by, available, works: works() });
    changed(request, "Started test chats", created.id);
    worker.wake();
    return reply.code(201).send(created);
  });
  app.post("/checks/:id/stop", async (request) => {
    const { id } = one.parse(request.params);
    await stopChecks(database, id);
    changed(request, "Stopped test chats", id);
    return {};
  });
  app.post("/checks/:id/continue", async (request) => {
    const { id } = one.parse(request.params);
    await continueChecks(database, id, { works: works() });
    changed(request, "Let test chats go on", id);
    worker.wake();
    return {};
  });
  app.post("/checks/:id/delete", async (request) => {
    const { id } = one.parse(request.params);
    await deleteChecks(database, id);
    changed(request, "Deleted test chats", id);
    return {};
  });
}
