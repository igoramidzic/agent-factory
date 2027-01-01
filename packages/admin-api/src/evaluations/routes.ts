/** The addresses that both evaluators have: the reports, and what people do to an evaluation. */

import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Area, Database, Query } from "../database";
import { skip, type Who } from "../http";
import type { Preview } from "./preview";
import { CHOSEN, describeReport, hasReports, listReports, NEW_REPORT, saveReport } from "./reports";
import { deleteEvaluation, stopEvaluation } from "./state";

/** What an address names by its ID. */
export const one = z.object({ id: z.uuid() });

export const nameOf = (who: Who | undefined, request: FastifyRequest): string | null =>
  who?.(request).name ?? null;

/** Says who changed what. The log of a request only has what goes wrong. */
export const logOf =
  (app: FastifyInstance, who: Who | undefined) =>
  (request: FastifyRequest, message: string, fields: Record<string, unknown>): void =>
    app.log.info({ ...(who && { user: who(request).id }), ...fields }, message);

export interface SharedRoutes<Content> {
  database: Database;
  area: Area;
  who?: Who | undefined;
  /** Where its addresses are: `/evaluations`. */
  path: string;
  /** What it evaluates, for the log. */
  what: string;
  preview: (of: string[]) => Promise<Preview<unknown, Content>>;
  /** Makes the tables where they are missing, if that can be done here. */
  prepared: (has: (db: Query) => Promise<boolean>) => Promise<void>;
  /** Lets an evaluation go on with what the page says about it. */
  goOn: (id: string, body: unknown) => Promise<void>;
}

export function sharedRoutes<Content>(
  app: FastifyInstance,
  { database, area, who, path, what, preview, prepared, goOn }: SharedRoutes<Content>,
): void {
  const log = logOf(app, who);

  app.get(`${path}/preview`, ({ query }) => preview(CHOSEN.parse(query).of));
  app.get(`${path}/reports`, ({ query }) =>
    listReports<Content>(database, area, z.object({ skip }).parse(query)),
  );
  app.get(`${path}/reports/:id`, ({ params }) =>
    describeReport<Content>(database, area, one.parse(params).id),
  );
  app.post(`${path}/reports`, async (request, reply) => {
    const input = NEW_REPORT.parse(request.body);
    await prepared(hasReports);
    const { content, running } = await preview(input.evaluations);
    const by = nameOf(who, request);
    const saved = await saveReport(database, area, input, { by, content, running });
    log(request, `Saved a report on ${what}`, { report: saved.id });
    return reply.code(201).send(saved);
  });

  /** Something that is done to one evaluation. */
  const act = (name: string, done: string, work: (id: string, body: unknown) => Promise<void>) =>
    app.post(`${path}/:id/${name}`, async (request) => {
      const { id } = one.parse(request.params);
      await work(id, request.body);
      log(request, `${done} an evaluation of ${what}`, { evaluation: id });
      return {};
    });
  act("stop", "Stopped", (id) => stopEvaluation(database, area, id));
  act("continue", "Continued", goOn);
  act("delete", "Deleted", (id) => deleteEvaluation(database, area, id));
}
