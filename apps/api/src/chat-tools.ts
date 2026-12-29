import {
  builtInSkill,
  changesSince,
  JiraError,
  parseState,
  StoreError,
  subagentStatus,
  type ChecklistKeeper,
  type Documents,
  type JiraPlugin,
  type JiraProposals,
  type Memories,
  type OfferedSkills,
  type PipelineState,
  type SkillWriter,
  type SubagentInfo,
  type Subagents,
  type Task,
} from "@af/core";
import type { PgStore } from "@af/db";
import type { ChatLease } from "./chat-lease";
import { jiraSession, type JiraPlugin as JiraConnections } from "./plugins";

/** The chat whose turn uses these. Whatever a turn keeps goes through its lease. */
interface Chat {
  store: PgStore;
  task: Task;
  state: PipelineState;
  lease: ChatLease;
}

const subagentInfo = ({ id, agent, options, status }: Task): SubagentInfo => ({
  taskId: id,
  name: agent!.name,
  ordinal: agent!.ordinal,
  ...(options.model && { model: options.model }),
  ...(options.effort && { effort: options.effort }),
  status: subagentStatus(status),
});

const isNamed = (name: string) => (entry: Task) =>
  entry.agent?.name.toLowerCase() === name.toLowerCase();

/** The commit that a chat is on in each of its repositories. */
const commitsOf = ({ repoId, options }: Task, { baseSha }: PipelineState) =>
  new Map([
    [repoId, baseSha],
    ...(options.contextRepos ?? []).map(({ id, revision }) => [id, revision.sha] as const),
  ]);

export async function chatSubagents(
  { store, task, state, lease }: Chat,
  { max, models, planning }: Pick<Subagents, "max" | "models"> & { planning: boolean },
): Promise<Subagents> {
  const { worker, kept } = lease;
  return {
    agents: (await store.listAgents(task.id)).map(subagentInfo),
    max,
    models,
    async start(request) {
      const started = await kept(store.spawnAgent(task.id, worker, { ...request, maxActive: max }));
      if ("agent" in started) return { started: subagentInfo(started.agent) };
      if (started.refused === "exists")
        return { refused: "exists", existing: subagentInfo(started.existing) };
      return { refused: started.refused === "nested" ? "unavailable" : started.refused };
    },
    async message(name, text) {
      // One started before plan mode came on may still change files. One started in it never can.
      const named = planning && (await store.listAgents(task.id)).find(isNamed(name));
      if (named && named.options.delegation?.intent === "edit") return { refused: "planning" };
      const sent = await kept(store.messageAgent(task.id, worker, name, text));
      return "agent" in sent ? { sent: subagentInfo(sent.agent), started: sent.started } : sent;
    },
    async changes(name) {
      const agent = (await store.listAgents(task.id)).find(isNamed(name));
      if (!agent) return { refused: "unknown" };
      if (["waiting", "working"].includes(subagentStatus(agent.status)))
        return { refused: "working" };
      const { others, ...own } = await store.workingDraft(agent);
      const all = [own, ...others];
      // Its last turn broke off in the middle of an edit.
      if (all.some(({ attempt }) => attempt)) return { refused: "unfinished" };
      const repositories = all.flatMap(({ repo, draft, start }) => {
        const files = changesSince(start?.files, draft?.files ?? []);
        return repo && files.length ? [{ repository: repo.id, files }] : [];
      });
      // Its changes are to the commit it was started on, which this chat may have left since.
      const [from, now] = [commitsOf(agent, parseState(agent.state)), commitsOf(task, state)];
      if (repositories.some(({ repository: id }) => from.get(id) !== now.get(id)))
        return { refused: "revision" };
      return { repositories, granted: !!agent.options.delegation?.edits };
    },
  };
}

export const chatDocuments = async ({ store, task, lease }: Chat): Promise<Documents> => ({
  list: await store.documents.list(task.id),
  save: (input) => lease.kept(store.saveDocument(task.id, lease.worker, input)),
  read: (name, version) => store.documents.read(task.id, { name }, version),
});

/** The steps of this turn, and at its start those that the turn before it left open. */
export function chatChecklist({ state, lease }: Chat): ChecklistKeeper {
  const { turn, checklist } = state;
  return {
    ...(checklist?.turn === turn && { current: checklist }),
    ...(checklist?.turn === turn - 1 && { left: checklist }),
    save: (checklist) => lease.record({ kind: "checklist", checklist }),
  };
}

export const changeMemories =
  ({ store, task, lease }: Chat): NonNullable<Memories["change"]> =>
  (changes) =>
    lease.kept(store.learnMemories(task.id, lease.worker, changes));

/** The skill a chat works by, and those of the requester that its agent may use by itself. */
export async function chatSkills(store: PgStore, task: Task, turn: number, through: number) {
  const [named, all, usedBefore, given] = await Promise.all([
    store.skills.inChat(task.id, through),
    store.skills.list(task.requesterId),
    // A turn that starts again after a command goes on with the skills it had.
    store.skills.usedIn(task.id, turn),
    // A sub-agent may also use the one its chat works by, which its brief can name.
    task.agent ? store.skills.inChat(task.agent.parentId, Number.MAX_SAFE_INTEGER) : null,
  ]);
  const skill = typeof named === "string" ? builtInSkill(named) : named;
  const other = ({ name }: { name: string }) => name !== skill?.name;
  const offered: OfferedSkills = {
    skills: all.filter(
      (entry) =>
        other(entry) &&
        (entry.automatic || (given && typeof given !== "string" && given.id === entry.id)),
    ),
    used: usedBefore.filter(other),
    use: (id) => store.skills.use(task.id, turn, id, { automatic: true }),
  };
  return {
    skill,
    offered,
    /** Keeps that the requester called the skill up in this turn, unless it comes with the app. */
    async noteUse() {
      if (named && typeof named !== "string")
        await store.skills.use(task.id, turn, named.id, { automatic: false });
    },
    /** Set while the chat works by the skill that helps write one. */
    writing:
      named === "create-skill"
        ? { skills: all, draft: await store.skillDrafts.latest(task.id) }
        : undefined,
  };
}

export const chatSkillWriter = (
  { store, task, state, lease }: Chat,
  writing: Pick<SkillWriter, "skills" | "draft">,
): SkillWriter => ({
  ...writing,
  read: (id) =>
    store.skills.read(task.requesterId, id).catch((error: unknown) => {
      if (error instanceof StoreError) return null;
      throw error;
    }),
  propose: (skill, changes) =>
    lease.kept(store.proposeSkill(task.id, lease.worker, state.turn, skill, changes)),
});

/**
 * Jira as the requester, and what the agent proposes to write there. Every turn of a chat has it,
 * so the connection is opened only when the agent turns to it: a turn that needs no Jira neither
 * waits for Atlassian nor fails with it.
 */
export async function chatJira(
  connections: Pick<JiraConnections, "access" | "status"> | undefined,
  user: string,
  previous: JiraProposals | undefined,
) {
  const check = (id: string | undefined, now: string | undefined) => {
    if (id !== now) throw new Error("Jira connection changed.");
  };
  /** Set once the connection is open. */
  let proposals: JiraProposals | undefined;
  async function connect() {
    const access = await jiraSession(connections, user).catch(() => {
      throw new JiraError("unavailable");
    });
    if (previous) check(previous.connectionId, access?.connectionId);
    if (!access) throw new JiraError("denied");
    const { client, connectionId, site } = access;
    proposals = { connectionId, site, writes: previous?.writes ?? [] };
    return { client, writes: proposals.writes };
  }
  let session: ReturnType<typeof connect> | undefined;
  const open = () =>
    (session ??= connect().catch((error: unknown) => {
      // The next call tries again.
      session = undefined;
      throw error;
    }));
  // The rest of a turn that used Jira goes on only with the same connection.
  if (previous) await open();
  const status = await connections?.status(user);
  if (!status?.connected) return { plugin: "disconnected" as const };
  const plugin: JiraPlugin = {
    get used() {
      return !!proposals;
    },
    demo: !!status.demo,
    client: async (query, signal) => (await open()).client(query, signal),
    async propose(write) {
      const { writes } = await open();
      const same = JSON.stringify(write);
      if (!writes.some((entry) => JSON.stringify(entry) === same)) writes.push(write);
    },
  };
  return {
    plugin,
    /** What to keep of a turn that used Jira. */
    proposals: () => proposals,
    /** The requester can connect another account while the model works. */
    async checkAccess() {
      if (proposals) check(proposals.connectionId, (await connections?.access(user))?.connectionId);
    },
  };
}
