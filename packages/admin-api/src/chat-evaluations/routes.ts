/** The addresses of the chat evaluator. Those that a page posts to change something. */

import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Database, Query } from "../database";
import type { TrialWorker } from "../evaluations/runner";
import { oneOf, Refused, skip, type Who } from "../http";
import {
  CHOSEN,
  describeReport,
  hasReports,
  listReports,
  NEW_REPORT,
  saveReport,
} from "../reports";
import {
  chatSetup,
  continueChatEvaluation,
  createChatEvaluation,
  deleteChatEvaluation,
  describeChatEvaluation,
  listChatEvaluations,
  NEW_CHAT_EVALUATION,
  stopChatEvaluation,
  type ChatModels,
} from "./evaluations";
import { CHAT_RULING, chatGrading, GRADE_FILTERS, listGrades, ruleOnGrade } from "./grading";
import { latestChats, type CodeOfChats } from "./latest";
import { previewChats, type ChatContent } from "./report";
import { chatRunnerOf } from "./runner";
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

const one = z.object({ id: z.uuid() });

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
  /** Says who changed what. The log of a request only has what goes wrong. */
  const changed = (request: FastifyRequest, message: string, fields: Record<string, unknown>) =>
    app.log.info({ ...(who && { user: who(request).id }), ...fields }, message);

  app.get("/chat-evaluations", async ({ query }) =>
    listChatEvaluations(database, { ...z.object({ skip }).parse(query), works: await works() }),
  );
  app.get("/chat-evaluations/runner", () => chatRunnerOf(database, worker));
  app.get("/chat-evaluations/setup", () => chatSetup(database, models()));
  app.get("/chat-evaluations/latest", async () =>
    latestChats(database, { code, works: await works() }),
  );
  app.get("/chat-evaluations/preview", async ({ query }) =>
    previewChats(database, { ...CHOSEN.parse(query), works: await works() }),
  );
  app.get("/chat-evaluations/reports", ({ query }) =>
    listReports<ChatContent>(database, "evaluator", z.object({ skip }).parse(query)),
  );
  app.get("/chat-evaluations/reports/:id", ({ params }) =>
    describeReport<ChatContent>(database, "evaluator", one.parse(params).id),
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
    const by = who?.(request).name ?? null;
    const { usual, available } = models();
    const created = await createChatEvaluation(database, input, {
      by,
      available: [usual, ...available],
      works: await works(),
    });
    changed(request, "Started an evaluation of the chats", { evaluation: created.id });
    worker?.wake();
    return reply.code(201).send(created);
  });
  app.post("/chat-evaluations/reports", async (request, reply) => {
    const input = NEW_REPORT.parse(request.body);
    await prepared(hasReports);
    const preview = await previewChats(database, { of: input.evaluations, works: await works() });
    const by = who?.(request).name ?? null;
    const saved = await saveReport(database, "evaluator", input, { ...preview, by });
    changed(request, "Saved a report on the chats", { report: saved.id });
    return reply.code(201).send(saved);
  });
  app.post("/chat-evaluations/:id/stop", async (request) => {
    const { id } = one.parse(request.params);
    await stopChatEvaluation(database, id);
    changed(request, "Stopped an evaluation of the chats", { evaluation: id });
    return {};
  });
  app.post("/chat-evaluations/:id/continue", async (request) => {
    const { id } = one.parse(request.params);
    await continueChatEvaluation(database, id, { works: await works() });
    changed(request, "Let an evaluation of the chats go on", { evaluation: id });
    worker?.wake();
    return {};
  });
  app.post("/chat-evaluations/:id/delete", async (request) => {
    const { id } = one.parse(request.params);
    await deleteChatEvaluation(database, id);
    changed(request, "Deleted an evaluation of the chats", { evaluation: id });
    return {};
  });
  app.post("/chat-evaluations/grades/:id", async (request) => {
    const { id } = one.parse(request.params);
    await ruleOnGrade(database, id, CHAT_RULING.parse(request.body), who?.(request).name ?? null);
    changed(request, "Graded a chat", { grade: id });
    return {};
  });
}
