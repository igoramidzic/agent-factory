/** The admin app on one machine: what every request has to pass, and the runs that it can start. */

import {
  adminApi,
  indexed,
  indexState,
  newestRun,
  Refused,
  resetBefore,
  skip,
  type Database,
  type Problem,
} from "@af/admin-api";
import fastify, { LogController, type FastifyInstance } from "fastify";
import { z } from "zod";
import { refusal } from "./guard";
import type { Job } from "./job";
import type { Settings } from "./settings";

export interface AppParts {
  settings: Settings;
  database: Database;
  job: Job;
}

export function createApp({ settings, database, job }: AppParts): FastifyInstance {
  const app = fastify({
    logger: { level: settings.LOG_LEVEL },
    logController: new LogController({ disableRequestLogging: true }),
    // An open page asks again and again, and would keep the app from ending.
    forceCloseConnections: true,
  });

  // Nobody signs in on one machine, so other websites must not get in either.
  app.addHook("onRequest", async (request, reply) => {
    const { url, headers, method } = request;
    const refused = refusal({ url, headers }, settings.AF_ADMIN_URL);
    if (refused) return reply.code(403).send({ message: refused } satisfies Problem);
    // Another site can only send other types without being asked for leave first.
    if (
      method !== "GET" &&
      method !== "HEAD" &&
      !/^application\/json\b/.test(headers["content-type"] ?? "")
    )
      return reply.code(415).send({ message: "Send JSON." } satisfies Problem);
  });

  void app.register(
    async (api) => {
      // A run of this app is over with its process.
      const isOver = (run: string) => !job.goesOn(run);
      adminApi(api, { settings, database, deployed: false, isOver });
      addRuns(api, { database, job, isOver });
    },
    { prefix: "/api" },
  );
  return app;
}

/** Runs as processes of this app. A deployment has the job on Cloud Run, with an account of its own. */
function addRuns(
  api: FastifyInstance,
  {
    database,
    job,
    isOver,
  }: Pick<AppParts, "database" | "job"> & { isOver: (run: string) => boolean },
) {
  api.get("/index/job", async ({ query }) =>
    job.look(z.object({ after: skip }).parse(query).after),
  );
  api.get("/index/job/plan", async () => job.plan(await indexed(database)));
  api.post("/index/job", async ({ body }, reply) => {
    const { dropping, reset } = z
      .strictObject({ dropping: z.int().min(0), reset: z.boolean().default(false) })
      .parse(body);
    if ((await indexState(database, isOver))?.running)
      throw new Refused("Another run is in progress. Wait until it has ended.");
    const plan = job.plan(await indexed(database));
    if (plan.problem) throw new Refused("The settings do not allow a run. Look at them again.");
    // Whoever starts it has to have seen what it removes. The settings may have changed since.
    const { count } = plan.dropped;
    if (count > dropping)
      throw new Refused(
        `This run would remove ${count} ${count === 1 ? "repository" : "repositories"} from the index. Look at its settings again.`,
      );
    job.start(reset ? resetBefore((await newestRun(database)).now) : {});
    return reply.code(202).send(job.look());
  });
  api.post("/index/job/stop", async (_request, reply) => {
    void job.stop();
    return reply.code(202).send(job.look());
  });
}
