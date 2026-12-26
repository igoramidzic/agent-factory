/**
 * The one public API. Every client (CLI, MCP server, chat bots later) talks to
 * these routes and nothing else; the contract lives in @af/core/api-contract.
 */

import { API_PREFIX, ROUTES, TRANSCRIPTION_PROTOCOL, type ErrorResponse } from "@af/core";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import { registerAccount } from "./account";
import { registerAnalyst } from "./analyst";
import { createCatalog, registerCatalog } from "./catalog";
import { registerChats } from "./chats";
import { registerCitations } from "./citations";
import { createDrafts, registerDrafts } from "./drafts";
import { HttpError, publicError } from "./errors";
import { EventHub } from "./events";
import { RateLimiter, setPrincipal } from "./http";
import { registerJiraBoard, registerJiraDemo } from "./jira";
import { createLauncher } from "./launch";
import { registerMcp } from "./mcp";
import { registerMemories } from "./memories";
import { registerMessages } from "./messages";
import { registerPluginCallbacks, registerPlugins } from "./plugin-routes";
import { registerProjects } from "./projects";
import { registerRequests } from "./requests";
import { registerReviews } from "./reviews";
import { createService, type AppOptions } from "./service";
import { registerShares } from "./shares";
import { registerSideChats } from "./side-chats";
import { registerSignIn } from "./sign-in";
import { registerSkills } from "./skills";
import { registerStreams } from "./streams";
import { registerSuggestions } from "./suggestions";
import { createTaskViews } from "./task-views";
import { MAX_AUDIO_FRAME, registerTranscription, socketAuthorization } from "./transcription";

export type { AppOptions };

/** Google Cloud reads `severity`. The other fields are Pino's own. */
const SEVERITY: Record<string, string> = {
  trace: "DEBUG",
  debug: "DEBUG",
  info: "INFO",
  warn: "WARNING",
  error: "ERROR",
  fatal: "CRITICAL",
};
export const logSettings = (level: string) => ({
  level,
  formatters: {
    level: (label: string, value: number) => ({ level: value, severity: SEVERITY[label] }),
  },
});

/** Also serves the web app, for every path that is not the API's. */
function answerErrors(app: FastifyInstance, { web }: Pick<AppOptions, "web">) {
  app.setErrorHandler((error, request, reply) => {
    const send = (status: number, code: string, message: string) =>
      reply.status(status).send({ error: { code, message } } satisfies ErrorResponse);
    const known = publicError(error);
    if (known) return send(known.status, known.code, known.message);
    const status = (error as { statusCode?: number }).statusCode;
    if (status !== undefined && status >= 400 && status < 500) {
      return send(status, "invalid_request", (error as Error).message);
    }
    request.log.error(error);
    return send(500, "internal", "Internal error.");
  });
  app.setNotFoundHandler(async (request, reply) => {
    const path = request.url.split("?")[0] ?? "/";
    const isApi = path === API_PREFIX || path.startsWith(API_PREFIX + "/");
    if (web && !isApi && (request.method === "GET" || request.method === "HEAD")) {
      const file = await web.find(path);
      if (file) {
        return reply
          .header("content-type", file.type)
          .header("cache-control", file.cacheControl)
          .send(file.body);
      }
    }
    return reply
      .status(404)
      .send({ error: { code: "not_found", message: "Not found." } } satisfies ErrorResponse);
  });
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const service = await createService(options);
  const { store, auth, sideChats, reviews, analyst, transcription, jiraDemo } = service;
  const app = Fastify({
    logger: options.logLevel ? logSettings(options.logLevel) : false,
    forceCloseConnections: true,
    // Behind the platform's proxy, so `request.ip` is the caller and not the proxy.
    trustProxy: true,
  });
  answerErrors(app, options);

  const closing = new AbortController();
  const openStreams = new Set<() => void>();
  const views = createTaskViews(service);
  const catalog = createCatalog(service, app.log);
  const drafts = createDrafts(service);
  const launcher = createLauncher(service, catalog, views, app.log, closing.signal);
  const hub = new EventHub(
    store,
    (task) => views.detail(task, task.names),
    (error) => app.log.error(error, "task updates failed"),
  );
  await hub.start();
  app.addHook("onClose", async () => {
    closing.abort();
    for (const close of openStreams) close();
    await hub.stop();
    await launcher.settled();
  });

  app.get("/health", () => ({ ok: true }));
  const deliver = jiraDemo && registerJiraDemo(app, jiraDemo, service, launcher);
  if (transcription) {
    await app.register(websocket, {
      options: {
        maxPayload: MAX_AUDIO_FRAME,
        // The token is offered as a protocol too, and is never sent back.
        handleProtocols: (offered) => offered.has(TRANSCRIPTION_PROTOCOL) && TRANSCRIPTION_PROTOCOL,
      },
    });
  }

  await app.register(
    async (api) => {
      api.addHook("onRequest", async (request, reply) => {
        // Every answer is one person's own.
        reply.header("cache-control", "private, no-store");
        const { headers, routeOptions } = request;
        const mcp = routeOptions.url === API_PREFIX + ROUTES.mcp;
        // Only native clients. No browser origin is trusted to invoke tools.
        if (mcp && headers.origin !== undefined) {
          throw new HttpError(403, "forbidden", "Browser origins are not allowed for MCP.");
        }
        const socket = routeOptions.url === API_PREFIX + ROUTES.transcription;
        const authorization = socket ? socketAuthorization(request) : headers.authorization;
        const principal = await auth.authenticate(
          { authorization, host: headers.host, origin: headers.origin },
          mcp,
        );
        if (!principal) throw new HttpError(401, "unauthorized", "Missing or invalid API token.");
        setPrincipal(request, principal);
      });

      const connections = new RateLimiter(
        20,
        10 * 60_000,
        "Too many connection attempts. Try again later.",
      );
      registerAccount(api, service);
      registerPlugins(api, service, connections);
      if (analyst) registerAnalyst(api, analyst, connections);
      registerMemories(api, service);
      registerSkills(api, service);
      registerCatalog(api, service, catalog);
      registerProjects(api, service, catalog);
      const { requestHosts: hosts, suggestions } = service;
      if (hosts && suggestions)
        registerSuggestions(api, service, { hosts, wake: suggestions.wake }, launcher, views);
      registerChats(api, service, catalog, launcher, views);
      registerMessages(api, service, views, drafts);
      registerDrafts(api, service, drafts);
      registerCitations(api, service);
      registerRequests(api, service, views);
      registerShares(api, service);
      if (sideChats) registerSideChats(api, sideChats, service);
      if (reviews) registerReviews(api, reviews, service);
      if (transcription) registerTranscription(api, transcription, catalog);
      registerStreams(api, service, hub, openStreams);
      registerMcp(api, service, catalog, launcher, views);
      if (jiraDemo && deliver) registerJiraBoard(api, jiraDemo, deliver);
    },
    { prefix: API_PREFIX },
  );

  // Browser callbacks and sign-in cannot carry an API bearer token.
  await app.register(
    async (open) => {
      registerPluginCallbacks(open, service);
      registerSignIn(open, service);
    },
    { prefix: API_PREFIX },
  );

  return app;
}
