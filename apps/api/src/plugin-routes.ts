/** Connecting a person's own accounts at other services, such as Jira, for their chats. */

import {
  connectGitLabRequestSchema,
  pluginCatalog,
  pluginIds,
  ROUTES,
  type PluginId,
  type PluginsResponse,
} from "@af/core";
import type { FastifyInstance } from "fastify";
import { HttpError } from "./errors";
import { parse, userOf, type RateLimiter } from "./http";
import type { Service } from "./service";

function configured<Id extends PluginId>(plugins: Service["plugins"], id: Id) {
  const plugin = plugins?.[id];
  if (!plugin)
    throw new HttpError(503, "plugin_disabled", pluginCatalog[id].name + " is not configured.");
  return plugin as NonNullable<NonNullable<Service["plugins"]>[Id]>;
}

export function registerPlugins(
  api: FastifyInstance,
  { store, plugins, ownTask }: Pick<Service, "store" | "plugins" | "ownTask">,
  connections: RateLimiter,
) {
  api.get(ROUTES.plugins, async (request): Promise<PluginsResponse> => {
    const user = userOf(request);
    // GitLab is no plugin where it signs people in, or where everyone shares one token.
    const offered = pluginIds.filter((id) => id !== "gitlab" || plugins?.gitlab);
    const status = async (id: PluginId) =>
      (await plugins?.[id]?.status(user)) ?? { id, configured: false, connected: false };
    return { plugins: await Promise.all(offered.map(status)) };
  });

  api.post(ROUTES.connectPlugin("jira"), async (request, reply) => {
    const plugin = configured(plugins, "jira");
    const user = userOf(request);
    connections.take(user);
    const result = await plugin.connect(user);
    if ("demo" in result) return result;
    reply.header("set-cookie", result.cookie);
    return { url: result.url };
  });
  api.post(ROUTES.connectPlugin("gitlab"), async (request) => {
    const plugin = configured(plugins, "gitlab");
    const user = userOf(request);
    connections.take(user);
    await plugin.connect(user, parse(connectGitLabRequestSchema, request.body));
    return { ok: true };
  });
  for (const id of pluginIds)
    api.delete(ROUTES.plugin(id), async (request) => {
      await configured(plugins, id).disconnect(userOf(request));
      return { ok: true };
    });

  // What a chat's agent proposed, for the answers from before their text was a part of them.
  api.get("/tasks/:id/plugin-actions", async (request) =>
    store.pluginActions.list((await ownTask(request)).id),
  );
}

/** Where the service's own sign-in page sends the browser back to. It cannot carry an API token. */
export function registerPluginCallbacks(
  open: FastifyInstance,
  { plugins }: Pick<Service, "plugins">,
) {
  open.get(
    ROUTES.pluginCallback("jira"),
    // Routine request logs would hold the OAuth code.
    { logLevel: "warn", exposeHeadRoute: false },
    async (request, reply) => {
      const plugin = configured(plugins, "jira");
      if (!("callback" in plugin)) throw new HttpError(404, "not_found", "OAuth is disabled.");
      const { url, cookie } = await plugin.callback(request.query, request.headers.cookie);
      return reply
        .header("cache-control", "no-store")
        .header("referrer-policy", "no-referrer")
        .header("set-cookie", cookie)
        .redirect(url);
    },
  );
}
