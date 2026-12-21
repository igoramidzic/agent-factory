import { JiraError, pluginDecisionSchema, type PluginAction, type Task } from "@af/core";
import type { PgStore } from "@af/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { HttpError } from "./errors";
import { jiraSession, type JiraPlugin } from "./plugins";

export function registerPluginActions(
  api: FastifyInstance,
  ownTask: (request: FastifyRequest) => Promise<Task>,
  store: Pick<PgStore, "pluginActions">,
  jira?: Pick<JiraPlugin, "access">,
) {
  const path = "/tasks/:id/plugin-actions";
  const actions = store.pluginActions;
  api.get(path, async (request) => actions.list((await ownTask(request)).id));

  api.post(path, async (request) => {
    const task = await ownTask(request);
    const parsed = pluginDecisionSchema.safeParse(request.body);
    if (!parsed.success) throw new HttpError(400, "invalid_request", "Choose a proposed change.");
    const { id, decision } = parsed.data;
    const confirm = decision === "confirm";
    const access = confirm ? await jiraSession(jira, task.requesterId) : null;
    if (confirm && !access)
      throw new HttpError(
        409,
        "disconnected",
        "Reconnect Jira in Settings and request a new proposal.",
      );
    const action = await actions.claim(task.id, id, access?.connectionId ?? null);
    if (!action)
      throw new HttpError(
        409,
        "conflict",
        "This change is no longer available. Check the chat and your Jira connection.",
      );
    if (!access) return action;

    // The request supplies only an ID. Neither client nor agent can edit a confirmed payload.
    let result: NonNullable<PluginAction["result"]>;
    try {
      result = await access.execute(action.write);
    } catch (error) {
      // Known validation and permission errors are safe to distinguish from an interrupted POST.
      return actions.finish(
        id,
        error instanceof JiraError && error.code !== "unavailable" ? "rejected" : "uncertain",
      );
    }
    return actions.finish(id, result);
  });
}
