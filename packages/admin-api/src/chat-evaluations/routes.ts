/** The addresses of the chat evaluator. Those that a page posts to change something. */

import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Database } from "../database";
import type { TrialWorker } from "../evaluations/runner";
import { oneOf, skip, type Who } from "../http";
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
import { chatComparisonOn, chatReportOn } from "./report";
import { describeChatTrial } from "./trial";
import { hasTables } from "./trials";

export interface ChatEvaluatorParts {
  /** Read each time, since the settings of one machine can change meanwhile. */
  models: () => ChatModels;
  /** Holds the test chats on this machine. */
  worker: TrialWorker;
}

/** Who holds the test chats, as a page shows it. */
export interface ChatRunner {
  /** `broken`: the process that holds them ended with an error. */
  state: "ready" | "broken";
  atOnce: number;
  /** What the process said last, if it is broken. */
  said: string[];
}

function runnerOf(worker: TrialWorker): ChatRunner {
  const { atOnce, said } = worker.look();
  return { state: said ? "broken" : "ready", atOnce, said: said ?? [] };
}

const one = z.object({ id: z.uuid() });

export function chatEvaluationsApi(
  app: FastifyInstance,
  { database, who, evaluator }: { database: Database; who?: Who; evaluator: ChatEvaluatorParts },
): void {
  const { worker, models } = evaluator;
  const works = () => worker.look().running;
  /** Says who changed what. The log of a request only has what goes wrong. */
  const changed = (request: FastifyRequest, message: string, fields: Record<string, unknown>) =>
    app.log.info({ ...(who && { user: who(request).id }), ...fields }, message);

  app.get("/chat-evaluations", ({ query }) =>
    listChatEvaluations(database, { ...z.object({ skip }).parse(query), works: works() }),
  );
  app.get("/chat-evaluations/runner", async () => runnerOf(worker));
  app.get("/chat-evaluations/setup", () => chatSetup(database, models()));
  app.get("/chat-evaluations/report", ({ query }) =>
    chatReportOn(database, {
      id: z.object({ of: z.uuid().optional() }).parse(query).of,
      works: works(),
    }),
  );
  app.get("/chat-evaluations/comparison", ({ query }) => {
    const { of: id, with: against } = z
      .object({ of: z.uuid().optional(), with: z.uuid().optional() })
      .parse(query);
    return chatComparisonOn(database, { id, against, works: works() });
  });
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
  app.get("/chat-evaluations/:id", ({ params }) =>
    describeChatEvaluation(database, { ...one.parse(params), works: works() }),
  );

  app.post("/chat-evaluations", async (request, reply) => {
    const input = NEW_CHAT_EVALUATION.parse(request.body);
    if (!(await database.read("evaluator", hasTables))) await worker.prepare();
    const by = who?.(request).name ?? null;
    const { usual, available } = models();
    const created = await createChatEvaluation(database, input, {
      by,
      available: [usual, ...available],
      works: works(),
    });
    changed(request, "Started an evaluation of the chats", { evaluation: created.id });
    worker.wake();
    return reply.code(201).send(created);
  });
  app.post("/chat-evaluations/:id/stop", async (request) => {
    const { id } = one.parse(request.params);
    await stopChatEvaluation(database, id);
    changed(request, "Stopped an evaluation of the chats", { evaluation: id });
    return {};
  });
  app.post("/chat-evaluations/:id/continue", async (request) => {
    const { id } = one.parse(request.params);
    await continueChatEvaluation(database, id, { works: works() });
    changed(request, "Let an evaluation of the chats go on", { evaluation: id });
    worker.wake();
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
