import { randomUUID } from "node:crypto";
import {
  jiraChangeSchema,
  jiraRequest,
  ROUTES,
  type JiraDemoStore,
  type JiraEvent,
  type JiraService,
  type Repo,
} from "@af/core";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { HttpError, publicError } from "./errors";
import { parse, userOf } from "./http";
import type { Launcher } from "./launch";
import type { Service } from "./service";

async function receive(jira: JiraService, id: string, service: Service, launcher: Launcher) {
  const { store, auth, personalGitLab, jiraPersonalGitLab } = service;
  const event = await jira.readComment(id);
  if (!event) return;
  const user = await store.getUser(event.author);
  if (!user) return;
  const request = jiraRequest(event, await store.listReposForUser(user.id));
  if (!request) return;
  if ("reply" in request) return jira.reply(id, request.reply);
  const { prompt } = request;
  if ("gitlab" in request || request.repo.scmProvider === "gitlab") {
    if (!(await jiraPersonalGitLab?.(user.id)))
      return jira.reply(
        id,
        "This requires personal GitLab sign-in in Agent Factory. Connect your account and try again.",
      );
  } else if (auth.id !== "local" || !["git", "github"].includes(request.repo.scmProvider)) {
    return jira.reply(
      id,
      "Choose a GitLab repository connected to your account. Machine Git credentials are only available in single-user local mode.",
    );
  }
  let repo: Repo | undefined;
  if ("gitlab" in request) {
    try {
      repo = await personalGitLab?.select(user.id, request.gitlab);
    } catch (error) {
      if (!publicError(error)) throw error;
    }
    if (!repo || repo.readOnly || repo.scmProvider !== "gitlab")
      return jira.reply(
        id,
        "I couldn't verify a writable GitLab project. Use Choose repository and send the command again.",
      );
  } else repo = request.repo;
  try {
    await launcher.startFromTicket(
      { userId: user.id, email: user.email, displayName: user.displayName, isAdmin: user.isAdmin },
      repo,
      prompt,
      id,
    );
  } catch (error) {
    const known = publicError(error);
    if (!known) throw error;
    // The board is shared. Don't post private details of the requester's account.
    await jira.reply(
      id,
      known.status === 429
        ? "You have too many chats working. Try again when one finishes."
        : "I couldn't start this chat. Review the ticket and send the command again.",
    );
  }
}

/**
 * Exercise both directions over HTTP with Fastify's in-process transport.
 * Credentials are disposable, scoped to this process and never sent to the web app.
 * Only comment IDs cross the webhook boundary.
 */
export function registerJiraDemo(
  app: FastifyInstance,
  demo: JiraDemoStore,
  service: Service,
  launcher: Launcher,
) {
  const base = "/internal/jira-demo";
  const client = {
    client_id: "Codi-Integration",
    client_secret: randomUUID(),
    grant_type: "client_credentials",
  };
  const webhook = randomUUID();
  const token = randomUUID();
  app.post(base + "/token", async (request) => {
    const body = z
      .object({
        client_id: z.literal(client.client_id),
        client_secret: z.literal(client.client_secret),
        grant_type: z.literal(client.grant_type),
      })
      .safeParse(request.body);
    if (!body.success) throw new HttpError(401, "unauthorized", "Invalid demo client.");
    return { access_token: token };
  });
  app.post(base + "/comment", async (request) => {
    if (request.headers.authorization !== "Bearer " + token)
      throw new HttpError(401, "unauthorized", "Invalid demo token.");
    const { id, reply } = z
      .object({ id: z.uuid(), reply: z.string().optional() })
      .parse(request.body);
    if (reply) {
      await demo.reply(id, reply);
      return { ok: true };
    }
    return { event: await demo.readComment(id) };
  });

  async function post(path: string, payload: object, authorization?: string) {
    const result = await app.inject({
      method: "POST",
      url: base + path,
      payload,
      headers: authorization ? { authorization } : {},
    });
    if (result.statusCode !== 200)
      throw new HttpError(503, "unavailable", "Demo delivery failed. Retry this comment.");
    return result;
  }

  app.post(base + "/webhook", async (request) => {
    if (request.headers.authorization !== "Bearer " + webhook)
      throw new HttpError(401, "unauthorized", "Invalid demo webhook.");
    const { id } = z.object({ id: z.uuid() }).parse(request.body);
    const { access_token } = (await post("/token", client)).json<{ access_token: string }>();
    const auth = "Bearer " + access_token;
    await receive(
      {
        readComment: async (id) =>
          (await post("/comment", { id }, auth)).json<{ event: JiraEvent | null }>().event,
        reply: async (id, reply) => {
          await post("/comment", { id, reply }, auth);
        },
      },
      id,
      service,
      launcher,
    );
    return { ok: true };
  });
  return async (id: string) => {
    await post("/webhook", { id }, "Bearer " + webhook);
  };
}

/** The demo's own board. A comment that mentions the integration is delivered at once. */
export function registerJiraBoard(
  api: FastifyInstance,
  demo: JiraDemoStore,
  deliver: (comment: string) => Promise<void>,
) {
  api.get(ROUTES.jira, (request) => demo.board(userOf(request)));
  api.post(ROUTES.jira, async (request) => {
    const change = parse(jiraChangeSchema, request.body);
    const { id, commentId } = await demo.change(userOf(request), change);
    if (commentId && change.action === "comment" && /^@Codi-Integration\b/i.test(change.body))
      await deliver(commentId);
    return { id };
  });
}
