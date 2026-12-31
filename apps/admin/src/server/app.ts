/** The admin app on one machine: what every request has to pass, and the runs that it can start. */

import {
  adminApi,
  chosenForIndex,
  indexed,
  indexState,
  newestRun,
  Refused,
  resetBefore,
  skip,
  type AdminParts,
  type Database,
  type Problem,
} from "@af/admin-api";
import { ChatCode } from "@af/chat-cases/code";
import { githubBrowser } from "@af/scm-git";
import { gitlabBrowser } from "@af/scm-gitlab";
import fastify, { LogController, type FastifyInstance } from "fastify";
import { z } from "zod";
import { dataRefusal, refusal } from "./guard";
import type { ChatEvaluator } from "./chat-evaluations";
import type { Evaluations } from "./evaluations";
import type { Job } from "./job";
import type { Settings } from "./settings";

export interface AppParts {
  settings: Settings;
  database: Database;
  job: Job;
  evaluations: Evaluations;
  evaluator: ChatEvaluator;
}

export function createApp({
  settings,
  database,
  job,
  evaluations,
  evaluator,
}: AppParts): FastifyInstance {
  const app = fastify({
    logger: { level: settings.LOG_LEVEL },
    logController: new LogController({ disableRequestLogging: true }),
    // An open page asks again and again, and would keep the app from ending.
    forceCloseConnections: true,
  });

  // Nobody signs in on one machine, so other websites must not get in either.
  app.addHook("onRequest", async (request, reply) => {
    const { headers, method } = request;
    const refused = refusal(headers, settings.AF_ADMIN_URL);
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
      // Here and not above, since an address can be written in more than one way.
      api.addHook("onRequest", async ({ headers }, reply) => {
        const refused = dataRefusal(headers);
        if (refused) return reply.code(403).send({ message: refused } satisfies Problem);
      });
      // A run of this app is over with its process.
      const isOver = (run: string) => !job.goesOn(run);
      adminApi(api, {
        settings,
        database,
        deployed: false,
        isOver,
        choices: choicesOf(job),
        models: () => evaluations.models(),
        worker: evaluations,
        evaluator: {
          models: () => evaluator.models(),
          worker: evaluator,
          code: new ChatCode(),
        },
      });
      addRuns(api, { database, job, isOver });
    },
    { prefix: "/api" },
  );
  return app;
}

/** Looks around with the accounts that the job and auto review have on this machine. */
function choicesOf(job: Job): AdminParts["choices"] {
  const github = githubBrowser();
  return {
    // The next run reads `.env` afresh. Auto review has read it at its start, and wrote that down.
    settings: (area) => (area === "index" ? job.named() : null),
    browsers(area) {
      const { url, token } = job.gitlabAccess(area);
      return {
        github,
        gitlab: token
          ? gitlabBrowser({ url, token })
          : `There is no token for GitLab. Set ${area === "index" ? "AF_CODEBASE_INDEX_GITLAB_TOKEN" : "AF_AUTO_REVIEW_GITLAB_TOKEN"} in .env.`,
      };
    },
  };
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
  const plan = async () => job.plan(await indexed(database), await chosenForIndex(database));
  api.get("/index/job/plan", plan);
  api.post("/index/job", async ({ body }, reply) => {
    const { dropping, reset } = z
      .strictObject({ dropping: z.int().min(0), reset: z.boolean().default(false) })
      .parse(body);
    if ((await indexState(database, isOver))?.running)
      throw new Refused("Another run is in progress. Wait until it has ended.");
    const { problem, dropped } = await plan();
    if (problem) throw new Refused("The settings do not allow a run. Look at them again.");
    // Whoever starts it has to have seen what it removes. The choice may have changed since.
    const { count } = dropped;
    if (count > dropping)
      throw new Refused(
        `This run would remove ${count} ${count === 1 ? "repository" : "repositories"} from the index. Look at what it reads again.`,
      );
    job.start(reset ? resetBefore((await newestRun(database)).now) : {});
    return reply.code(202).send(job.look());
  });
  api.post("/index/job/stop", async (_request, reply) => {
    void job.stop();
    return reply.code(202).send(job.look());
  });
}
