import {
  readErrors,
  RepositoryError,
  requestName,
  requestSignals,
  StoreError,
  type OpenedChat,
  type PipelineState,
  type RequestActivity,
  type RequestWork,
  type Task,
} from "@af/core";
import type { PgStore } from "@af/db";
import { ScmError } from "@af/scm-gitlab";
import type { ChatLease } from "./chat-lease";
import { currentRevision, type ConversationRepositories } from "./repositories";
import type { RequestHost, RequestHosts } from "./request-hosts";

/** How long the code host has to answer. The chat is already there and says when it did not. */
const OPEN_MS = 20_000;

export interface Opening {
  /** Absent when the request is over, so there is no branch to work on. */
  chat?: OpenedChat;
  /** The request as it was read, so that the same turn need not read it again. */
  seen?: { host: RequestHost; activity: RequestActivity };
  /** Why nothing is left of what the chat was started for. */
  settled?: string;
}

const ended = { merged: "was merged", closed: "was closed" };

interface Sources {
  store: Pick<PgStore, "getAccessibleRepo" | "openConversation">;
  repositories: ConversationRepositories | undefined;
  hosts: Pick<RequestHosts, "open"> | undefined;
}

/**
 * What a chat's first turn does before anything else. Starting the chat only saves it, so that
 * it is on screen at once: access and commits are read here, and the chat says so.
 */
export async function openChat<T extends Task>(
  sources: Sources,
  task: T,
  state: PipelineState,
  { worker, record }: ChatLease,
  signal: AbortSignal,
): Promise<Opening & { task: T }> {
  const { request } = state;
  const started = Date.now();
  async function report(
    at:
      | { phase: "started" }
      | { phase: "finished"; durationMs: number; isError: boolean; error?: string },
  ) {
    if (!request) return;
    const about = { toolCallId: "open-request", summary: requestName(request) };
    await record({ kind: "activity", activity: { tool: "open_request", ...about, ...at } });
  }
  const finish = (error?: string) =>
    report({
      phase: "finished",
      durationMs: Date.now() - started,
      isError: !!error,
      ...(error && { error }),
    });
  await report({ phase: "started" });
  try {
    const opened = await readOpening(sources, task, state, signal);
    const saved =
      opened.chat && (await sources.store.openConversation(task.id, worker, opened.chat));
    signal.throwIfAborted();
    if (opened.chat && !saved) throw new RepositoryError("unavailable");
    await finish();
    return { ...opened, task: { ...task, ...saved } };
  } catch (error) {
    signal.throwIfAborted();
    // Any other error can hold private addresses and tokens.
    await finish(error instanceof RepositoryError ? error.message : readErrors.unavailable);
    // Access that changed since the chat was started.
    throw error instanceof StoreError ? new RepositoryError("unavailable") : error;
  }
}

async function readOpening(
  { store, repositories, hosts }: Sources,
  task: Pick<Task, "requesterId" | "repoId" | "options">,
  { opening, request: work }: Pick<PipelineState, "opening" | "request">,
  signal: AbortSignal,
): Promise<Opening> {
  const user = task.requesterId;
  const limit = AbortSignal.any([signal, AbortSignal.timeout(OPEN_MS)]);

  async function accessible(id: string | null) {
    const repo = id && (await store.getAccessibleRepo(user, id));
    if (!repo || !repositories) throw new RepositoryError("unavailable");
    const at = (branch?: string) => currentRevision(repositories, user, repo, limit, branch);
    return { repo, at };
  }

  async function sources() {
    return Promise.all(
      (opening?.sources ?? []).map(async ({ baseBranch, ...source }) => {
        const { repo, at } = await accessible(source.id);
        if (repo.tlaId !== source.tlaId || repo.slug !== source.slug)
          throw new RepositoryError("unavailable");
        return { ...source, revision: await at(baseBranch) };
      }),
    );
  }

  async function own(): Promise<Omit<Opening, "chat"> & { chat?: Omit<OpenedChat, "sources"> }> {
    const { repo, at } = await accessible(task.repoId);
    if (!work) return { chat: { repo, revision: await at(task.options.baseBranch) } };
    return ownRequest(work, repo, at);
  }

  async function ownRequest(
    work: RequestWork,
    repo: OpenedChat["repo"],
    at: (branch?: string) => Promise<OpenedChat["revision"]>,
  ) {
    const host = await hosts?.open(user, repo.id);
    if (!host) {
      // Says so itself where only the person's account is missing.
      await at();
      throw new RepositoryError("unavailable");
    }
    const activity = await host.read(work.number, limit).catch(async (error: unknown) => {
      if (error instanceof ScmError && error.status === 401) await at();
      throw new RepositoryError("unreachable");
    });
    const name = requestName(work);
    const nothing = " in the meantime, so there is nothing left to do here.";
    if (!activity?.mine || !activity.sameRepo || activity.state !== "open") {
      const how = activity && activity.state !== "open" ? ended[activity.state] : "went away";
      return { settled: name[0]!.toUpperCase() + name.slice(1) + " " + how + nothing };
    }
    const current = requestSignals(activity);
    const signals = work.signals.filter((entry) => current.includes(entry));
    const [revision, target] = await Promise.all([
      at(activity.sourceBranch),
      at(activity.targetBranch),
    ]);
    return {
      chat: {
        repo,
        revision,
        request: {
          work: { ...work, url: activity.url, ...(signals.length && { signals }) },
          adopt: {
            repository: host.repository,
            target: activity.targetBranch,
            targetHead: target.sha,
            link: { number: activity.number, url: activity.url },
          },
        },
      },
      seen: { host, activity },
      ...(!signals.length && { settled: `This was settled on ${name}${nothing}` }),
    };
  }

  try {
    const [{ chat, ...found }, others] = await Promise.all([own(), sources()]);
    return { ...found, ...(chat && { chat: { ...chat, sources: others } }) };
  } catch (error) {
    signal.throwIfAborted();
    throw limit.aborted ? new RepositoryError("unreachable") : error;
  }
}
