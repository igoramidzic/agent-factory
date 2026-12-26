import type { Task } from "@af/core";
import type { PgStore } from "@af/db";
import type { FastifyInstance, FastifyRequest } from "fastify";

/** What a chat's agent proposed, for the answers from before their text was a part of them. */
export function registerPluginActions(
  api: FastifyInstance,
  ownTask: (request: FastifyRequest) => Promise<Task>,
  store: Pick<PgStore, "pluginActions">,
) {
  api.get("/tasks/:id/plugin-actions", async (request) =>
    store.pluginActions.list((await ownTask(request)).id),
  );
}
