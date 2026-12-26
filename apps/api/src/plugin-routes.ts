/** Connecting a person's own accounts at other services, such as Jira, for their chats. */

import { pluginCatalog, pluginIds, ROUTES, type PluginId, type PluginsResponse } from "@af/core";
import type { FastifyInstance } from "fastify";
import { HttpError } from "./errors";
import { userOf, type RateLimiter } from "./http";
import type { Service } from "./service";

function configured(plugins: Service["plugins"], id: PluginId) {
  const plugin = plugins?.[id];
  if (!plugin)
    throw new HttpError(503, "plugin_disabled", pluginCatalog[id].name + " is not configured.");
  return plugin;
}

export function registerPlugins(
  api: FastifyInstance,
  { store, plugins, ownTask }: Pick<Service, "store" | "plugins" | "ownTask">,
  connections: RateLimiter,
) {
  api.get(ROUTES.plugins, async (request): Promise<PluginsResponse> => {
    const user = userOf(request);
    const status = async (id: PluginId) =>
      (await plugins?.[id]?.status(user)) ?? { id, configured: false, connected: false };
    return { plugins: await Promise.all(pluginIds.map(status)) };
  });

  for (const id of pluginIds) {
    api.post(ROUTES.connectPlugin(id), async (request, reply) => {
      const plugin = configured(plugins, id);
      const user = userOf(request);
      connections.take(user);
      const result = await plugin.connect(user);
      if ("demo" in result) return result;
      reply.header("set-cookie", result.cookie);
      return { url: result.url };
    });
    api.delete(ROUTES.plugin(id), async (request) => {
      await configured(plugins, id).disconnect(userOf(request));
      return { ok: true };
    });
  }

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
  for (const id of pluginIds)
    open.get(
      ROUTES.pluginCallback(id),
      // Routine request logs would hold the OAuth code.
      { logLevel: "warn", exposeHeadRoute: false },
      async (request, reply) => {
        const plugin = configured(plugins, id);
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
