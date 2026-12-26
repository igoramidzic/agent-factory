import {
  JiraError,
  proposalName,
  proposalText,
  StoreError,
  type CarriedOut,
  type JiraWrite,
  type OpenProposal,
  type OpenProposals,
  type PluginAction,
  type RequestReply,
} from "@af/core";
import type { ActingTurn, OpenAction, OpenSkill, PgStore } from "@af/db";
import { jiraSession, type JiraPlugin } from "./plugins";
import type { RequestHosts } from "./request-hosts";

const SEND_MS = 20_000;

type Sent = NonNullable<PluginAction["result"]> | "rejected" | "uncertain";
/** Where one goes, with the requester's own connection. A reason: there is none now. */
type Target = { connectionId: string; send: () => Promise<Sent> } | { missing: string };

/** The chat, and how much of it the turn has read by the time it sends something. */
export type ProposalChat = Omit<ActingTurn, "through"> & { userId: string; through: () => number };

const cameOf = ({ status, result }: PluginAction): CarriedOut =>
  status === "completed"
    ? { outcome: "done", url: result?.url ?? null }
    : { outcome: status === "rejected" ? "refused" : "unknown" };

/**
 * What a chat's agent proposed and can do once the requester says so. Every one is read from the
 * database again and goes out exactly as they were shown it: the agent only says which.
 */
export function chatProposals(options: {
  store: Pick<PgStore, "pluginActions" | "skillDrafts" | "claimPluginAction" | "saveProposedSkill">;
  jira?: Pick<JiraPlugin, "access"> | undefined;
  hosts?: Pick<RequestHosts, "open"> | undefined;
}) {
  const { store, jira, hosts } = options;

  async function jiraTarget(user: string, write: JiraWrite): Promise<Target> {
    const access = await jiraSession(jira, user);
    if (!access)
      return { missing: "Jira is not connected. They can connect it in Settings > Plugins." };
    return {
      connectionId: access.connectionId,
      send: () =>
        access.execute(write).catch((error: unknown) =>
          // Known validation and permission errors are safe to distinguish from an interrupted POST.
          error instanceof JiraError && error.code !== "unavailable" ? "rejected" : "uncertain",
        ),
    };
  }

  /** Access is read again here: it can have ended since the reply was written. */
  async function replyTarget(
    user: string,
    plugin: "github" | "gitlab",
    write: RequestReply,
  ): Promise<Target> {
    const host = await hosts?.open(user, write.repoId).catch(() => null);
    if (host?.provider !== plugin)
      return {
        missing:
          plugin === "gitlab"
            ? "They have to sign in with GitLab again, or lost access to this repository."
            : "GitHub is not connected here, or they lost access to this repository.",
      };
    return {
      connectionId: plugin,
      send: () =>
        host
          .reply(write.number, write, AbortSignal.timeout(SEND_MS))
          .catch(() => "uncertain" as const),
    };
  }

  async function send(turn: ActingTurn & { userId: string }, action: PluginAction) {
    const target =
      action.plugin === "jira"
        ? await jiraTarget(turn.userId, action.write)
        : await replyTarget(turn.userId, action.plugin, action.write);
    if ("missing" in target) return { outcome: "disconnected", reason: target.missing } as const;
    const refused = await store.claimPluginAction(turn, action.id, target.connectionId);
    if (refused === "lease") return refused;
    if (refused) return { outcome: refused };
    // Stopping the turn does not stop this: what became of it is kept either way.
    const sent = await target.send();
    await store.pluginActions.finish(action.id, sent);
    return cameOf({
      ...action,
      ...(typeof sent === "string"
        ? { status: sent, result: null }
        : { status: "completed", result: sent }),
    } as PluginAction);
  }

  async function save(turn: ActingTurn, skill: OpenSkill) {
    try {
      const refused = await store.saveProposedSkill(turn, skill.id);
      if (refused === "lease") return refused;
      return refused ? { outcome: refused } : ({ outcome: "done" } as const);
    } catch (error) {
      if (!(error instanceof StoreError)) throw error;
      return { outcome: "refused", reason: error.message } as const;
    }
  }

  /** `lost`: the chat is no longer this worker's. It ends the turn. */
  return async (chat: ProposalChat, lost: () => never): Promise<OpenProposals | undefined> => {
    const { taskId, turn } = chat;
    const [actions, skill] = await Promise.all([
      store.pluginActions.open(taskId, turn),
      store.skillDrafts.open(taskId, turn),
    ]);
    const found: (OpenAction | OpenSkill)[] = [...actions, ...(skill ? [skill] : [])];
    if (!found.length) return;
    const list = found.map((one, at): OpenProposal => {
      const base = { label: `P${at + 1}`, latest: one.turn === turn - 1 };
      return "plugin" in one
        ? {
            ...base,
            kind: one.plugin === "jira" ? "jira" : "reply",
            name: proposalName(one.write),
            text: proposalText(one.write),
            waiting: one.status === "waiting",
            ...(one.acted && { came: cameOf(one) }),
          }
        : {
            ...base,
            kind: "skill",
            name: proposalName({ action: "skill" }),
            // Its instructions are long, and the answer that showed them has them all.
            text: `/${one.name}: ${one.description}`,
            ...(one.acted && { came: { outcome: "done" } }),
          };
    });
    return {
      list,
      async carryOut(label) {
        const one = found[list.findIndex((entry) => entry.label === label)];
        if (!one) return { outcome: "gone" };
        const acting = { ...chat, through: chat.through() };
        const came = await ("plugin" in one ? send(acting, one) : save(acting, one));
        return came === "lease" ? lost() : came;
      },
    };
  };
}
