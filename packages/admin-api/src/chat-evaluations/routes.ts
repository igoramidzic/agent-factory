/** The addresses of the chat evaluator. Those that a page posts to change something. */

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Database, Query } from "../database";
import { logOf, nameOf, one, sharedRoutes } from "../evaluations/routes";
import type { TrialWorker } from "../evaluations/worker";
import { oneOf, Refused, skip, type Who } from "../http";
import { continueChatEvaluation, createChatEvaluation, NEW_CHAT_EVALUATION } from "./changes";
import { describeChatEvaluation, listChatEvaluations } from "./evaluations";
import { CHAT_RULING, chatGrading, GRADE_FILTERS, listGrades, ruleOnGrade } from "./grading";
import { latestChats, type CodeOfChats } from "./latest";
import { previewChats } from "./report";
import { chatRunnerOf } from "./runner";
import { chatSetup, type ChatModels } from "./setup";
import { describeChatTrial } from "./trial";
import { hasTables } from "./trials";

export interface ChatEvaluatorParts {
  /** Read each time, since the settings of one machine can change meanwhile. */
  models: () => ChatModels;
  /** Holds the test chats on this machine. Without it, the evaluator of the deployment does. */
  worker?: TrialWorker;
  /** Whether the chats have changed. */
  code: CodeOfChats;
}

const NOT_YET =
  "The evaluator has not made its tables yet. It does so when it starts, so try again in a minute.";

export function chatEvaluationsApi(
  app: FastifyInstance,
  { database, who, evaluator }: { database: Database; who?: Who; evaluator: ChatEvaluatorParts },
): void {
  const { worker, models, code } = evaluator;
  const works = async () => (await chatRunnerOf(database, worker)).works;
  /** Nothing can be written down before there are tables. */
  const prepared = async (has: (db: Query) => Promise<boolean>) => {
    if (await database.read("evaluator", has)) return;
    if (!worker) throw new Refused(NOT_YET);
    await worker.prepare();
  };
  const log = logOf(app, who);

  sharedRoutes(app, {
    database,
    area: "evaluator",
    who,
    path: "/chat-evaluations",
    what: "the chats",
    preview: async (of) => previewChats(database, { of, works: await works() }),
    prepared,
    goOn: async (id) => {
      await continueChatEvaluation(database, id, { works: await works() });
      worker?.wake();
    },
  });

  app.get("/chat-evaluations", async ({ query }) =>
    listChatEvaluations(database, { ...z.object({ skip }).parse(query), works: await works() }),
  );
  app.get("/chat-evaluations/runner", () => chatRunnerOf(database, worker));
  app.get("/chat-evaluations/setup", () => chatSetup(database, models()));
  app.get("/chat-evaluations/latest", async () =>
    latestChats(database, { code, works: await works() }),
  );
  app.get("/chat-evaluations/grading", () => chatGrading(database));
  app.get("/chat-evaluations/grades", ({ query }) =>
    listGrades(
      database,
      z
        .object({ filter: oneOf(GRADE_FILTERS), evaluation: z.uuid().optional(), skip })
        .parse(query),
    ),
  );
  app.get("/chat-evaluations/trials/:id", ({ params }) =>
    describeChatTrial(database, one.parse(params).id),
  );
  app.get("/chat-evaluations/:id", async ({ params }) =>
    describeChatEvaluation(database, { ...one.parse(params), works: await works() }),
  );

  app.post("/chat-evaluations", async (request, reply) => {
    const input = NEW_CHAT_EVALUATION.parse(request.body);
    await prepared(hasTables);
    const by = nameOf(who, request);
    const { usual, available } = models();
    const created = await createChatEvaluation(database, input, {
      by,
      available: [usual, ...available],
      works: await works(),
    });
    log(request, "Started an evaluation of the chats", { evaluation: created.id });
    worker?.wake();
    return reply.code(201).send(created);
  });
  app.post("/chat-evaluations/grades/:id", async (request) => {
    const { id } = one.parse(request.params);
    await ruleOnGrade(database, id, CHAT_RULING.parse(request.body), nameOf(who, request));
    log(request, "Graded a chat", { grade: id });
    return {};
  });
}
