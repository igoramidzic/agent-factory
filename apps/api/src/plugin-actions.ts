import {
  JiraError,
  pluginDecisionSchema,
  type JiraAction,
  type PluginAction,
  type ReplyAction,
  type Task,
} from "@af/core";
import type { PgStore } from "@af/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { HttpError } from "./errors";
import { jiraSession, type JiraPlugin } from "./plugins";
import type { RequestHosts } from "./request-hosts";

const SEND_MS = 20_000;

type Outcome = NonNullable<PluginAction["result"]> | "rejected" | "uncertain";
interface Sender {
  connectionId: string;
  send: (action: PluginAction) => Promise<Outcome>;
}

export function registerPluginActions(
  api: FastifyInstance,
  ownTask: (request: FastifyRequest) => Promise<Task>,
  store: Pick<PgStore, "pluginActions" | "claimPluginAction" | "finishPluginAction">,
  jira?: Pick<JiraPlugin, "access">,
  hosts?: Pick<RequestHosts, "open">,
) {
  const path = "/tasks/:id/plugin-actions";
  const actions = store.pluginActions;
  api.get(path, async (request) => actions.list((await ownTask(request)).id));

  async function jiraSender(user: string): Promise<Sender> {
    const access = await jiraSession(jira, user);
    if (!access)
      throw new HttpError(
        409,
        "disconnected",
        "Reconnect Jira in Settings and request a new proposal.",
      );
    return {
      connectionId: access.connectionId,
      async send(action) {
        try {
          return await access.execute((action as JiraAction).write);
        } catch (error) {
          // Known validation and permission errors are safe to distinguish from an interrupted POST.
          return error instanceof JiraError && error.code !== "unavailable"
            ? "rejected"
            : "uncertain";
        }
      },
    };
  }

  /** Access is read again here: it can have ended since the reply was drafted. */
  async function replySender(user: string, { plugin, write }: ReplyAction): Promise<Sender> {
    const host = await hosts?.open(user, write.repoId).catch(() => null);
    if (host?.provider !== plugin)
      throw new HttpError(
        409,
        "disconnected",
        plugin === "gitlab"
          ? "Sign in with GitLab again, or check your access to this repository."
          : "GitHub is not connected here, or you lost access to this repository.",
      );
    return {
      connectionId: plugin,
      send: () =>
        host
          .reply(write.number, write, AbortSignal.timeout(SEND_MS))
          .catch(() => "uncertain" as const),
    };
  }

  api.post(path, async (request) => {
    const task = await ownTask(request);
    const parsed = pluginDecisionSchema.safeParse(request.body);
    if (!parsed.success) throw new HttpError(400, "invalid_request", "Choose a proposed change.");
    const { id, decision } = parsed.data;
    const unavailable = () =>
      new HttpError(409, "conflict", "This change is no longer available. Check the chat.");
    let sender: Sender | undefined;
    if (decision === "confirm") {
      const proposed = (await actions.list(task.id)).find((action) => action.id === id);
      if (!proposed) throw unavailable();
      if (proposed.status === "waiting")
        throw new HttpError(
          409,
          "conflict",
          "This reply tells of a change that is not pushed yet. Push it first.",
        );
      sender =
        proposed.plugin === "jira"
          ? await jiraSender(task.requesterId)
          : await replySender(task.requesterId, proposed);
    }
    const action = await store.claimPluginAction(task.id, id, sender?.connectionId ?? null);
    if (!action) throw unavailable();
    // The request supplies only an ID. Neither client nor agent can edit a confirmed payload.
    return sender ? store.finishPluginAction(task.id, id, await sender.send(action)) : action;
  });
}
