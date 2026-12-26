/** The hosted MCP server. It calls the same functions as the routes, without a loopback request. */

import { ROUTES } from "@af/core";
import { ApiError } from "@af/client";
import { handleMcpRequest } from "@af/mcp-server";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Catalog } from "./catalog";
import { HttpError, publicError } from "./errors";
import { principalOf } from "./http";
import type { Launcher } from "./launch";
import type { Service } from "./service";
import type { TaskViews } from "./task-views";

export function registerMcp(
  api: FastifyInstance,
  { store, github }: Pick<Service, "store" | "github">,
  catalog: Catalog,
  launcher: Launcher,
  views: TaskViews,
) {
  api.route({
    method: ["GET", "DELETE"],
    url: ROUTES.mcp,
    handler: async (_request, reply) => reply.header("allow", "POST").status(405).send(),
  });

  api.post(ROUTES.mcp, async (request) => {
    const principal = principalOf(request);
    const { userId } = principal;
    if (Array.isArray(request.body))
      throw new HttpError(400, "invalid_request", "Send one MCP message per request.");
    // The transport needs protocol headers and the already parsed body, never
    // credentials or a user-controlled host.
    const headers = new Headers();
    for (const key of ["accept", "content-type", "mcp-protocol-version"]) {
      const value = request.headers[key];
      if (typeof value === "string") headers.set(key, value);
    }
    const message = new Request("http://localhost/v1/mcp", { method: "POST", headers });
    async function call<T>(operation: () => Promise<T>): Promise<T> {
      try {
        return await operation();
      } catch (error) {
        const known = publicError(error);
        if (known) throw new ApiError(known.status, known.code, known.message);
        request.log.error(error);
        throw new ApiError(500, "internal", "Internal error.");
      }
    }
    return handleMcpRequest(message, request.body, {
      catalog: (query) => call(() => catalog.read(userId, query)),
      ...(github && {
        githubStatus: () => call(() => github.status()),
        addGitHubRepo: (slug: string) => call(() => github.add(userId, slug)),
      }),
      createTask: (input) => call(async () => (await launcher.startTask(principal, input)).task),
      listTasks: (input) => call(() => views.list(userId, input)),
      getTask: (id) =>
        call(async () => {
          const task = z.uuid().safeParse(id).success
            ? await store.getTaskForUser(id, userId)
            : null;
          if (!task) throw new HttpError(404, "not_found", "No such task.");
          return views.detail(task);
        }),
    });
  });
}
