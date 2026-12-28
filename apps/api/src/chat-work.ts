/**
 * What a chat asks for beyond talking: a shell command, a batch of file edits,
 * or publishing its draft. The conversation queues the work and stops. This
 * loop does it in the service and hands the result back, and the conversation
 * resumes. Nothing here starts a job or waits for another machine.
 */

import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { createScmRegistry, environmentImage } from "@af/adapters";
import {
  type ChatWorkspaces,
  errorMessage,
  projectRoot,
  publishDraft,
  replayEdit,
  RepositoryError,
  sanitizeExecutionText,
  usesPersonalGitLab,
  type Env,
  type ExecutionClaim,
  type ExecutionResult,
  type ExecutionStore,
  type ExecutionUpdate,
  type PublicationClaim,
  type RepositoryRevision,
  type RepositorySnapshot,
  type ScmProvider,
} from "@af/core";
import { openGitHubRepository, openGitRepository, resolveRemoteUrl } from "@af/scm-git";
import { openGitLabRepository } from "@af/scm-gitlab";

/** Only local owners can be checked without contacting another host. */
export function abandonedChatOwner(owner: string) {
  const prefix = hostname() + "-";
  if (!owner.startsWith(prefix)) return false;
  const suffix = owner.slice(prefix.length);
  if (!/^[1-9]\d{0,9}$/.test(suffix)) return false;
  try {
    process.kill(Number(suffix), 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

const LEASE_MS = 30_000;
const BEAT_MS = 2000;
/** No single piece of work may hold a chat for longer than this. */
const LIMIT_MS = 20 * 60_000;

export interface ChatWorkOptions {
  env: Env;
  store: ExecutionStore & {
    onTaskQueued(listener: () => void): Promise<() => Promise<void>>;
  };
  /** Absent where chats run no commands. Edits and publication need no workspace. */
  workspaces?: ChatWorkspaces;
  /** The requester's own GitLab token, where people sign in with GitLab. */
  personalToken?: (userId: string) => Promise<string | null>;
  warn: (message: string) => void;
  /** Test seam: how often the queue is looked at without a notification. */
  pollMs?: number;
}

const empty = (): ExecutionResult => ({
  exitCode: null,
  durationMs: null,
  warm: false,
  truncated: false,
  stdout: "",
  stderr: "",
  timing: {},
});

export async function startChatWork(options: ChatWorkOptions) {
  const { env, store, workspaces, warn } = options;
  const workerId = `chat-${hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`;
  const limits = {
    max: env.AF_CHAT_WORKSPACES,
    perUser: env.AF_USER_MAX_ACTIVE_TASKS,
    // Another replica or revision may have boxes. Leave commands for it.
    commands: !!workspaces,
  };
  const stop = new AbortController();
  const active = new Set<Promise<void>>();

  /** A GitLab repository is read with the requester's own token where people have one. */
  async function credential(provider: string, userId: string) {
    if (provider !== "gitlab") return undefined;
    const token = !env.AF_GITLAB_ENABLED
      ? null
      : usesPersonalGitLab(env)
        ? await options.personalToken?.(userId)
        : env.GITLAB_TOKEN;
    if (!token) throw new Error("Missing credential");
    return token;
  }

  function open(
    slug: string,
    revision: RepositoryRevision,
    ref: string,
    signal: AbortSignal,
    token?: string,
  ): Promise<RepositorySnapshot> {
    if (revision.provider === "gitlab") {
      if (!token) throw new Error("Missing credential");
      return openGitLabRepository({ url: env.AF_SCM_GITLAB_URL, token }, slug, ref, signal);
    }
    if (revision.provider === "github") {
      // The GitHub CLI's account is this machine's user: one person, one machine.
      if (env.AF_PROFILE !== "local" || env.AF_AUTH_PROVIDER !== "local" || !env.AF_GITHUB_ENABLED)
        throw new Error("GitHub unavailable");
      return openGitHubRepository(slug, ref, signal);
    }
    return openGitRepository(
      resolveRemoteUrl(slug, { baseDir: projectRoot(), urlTemplate: env.AF_SCM_GIT_URL_TEMPLATE }),
      ref,
      signal,
    );
  }

  async function execute(claim: ExecutionClaim) {
    const { taskId, lease, repo, revision } = claim;
    const cancel = new AbortController();
    const signal = AbortSignal.any([stop.signal, cancel.signal, AbortSignal.timeout(LIMIT_MS)]);
    const update = (message: ExecutionUpdate) =>
      store.executionUpdate(taskId, workerId, lease, message);
    async function send(message: ExecutionUpdate) {
      signal.throwIfAborted();
      const state = await update(message);
      if (state !== "ok") cancel.abort(state);
      signal.throwIfAborted();
    }

    // One credential for the whole command. A changed or withdrawn token ends it.
    let pinned: { token: string | undefined; scm: ScmProvider; image?: string } | undefined;
    let checked = 0;
    async function authorize() {
      const token = await credential(revision.provider, claim.requesterId);
      if (pinned && pinned.token !== token) throw new Error("Access changed");
      const snapshot = await open(repo.slug, revision, revision.sha, signal, token);
      if (snapshot.revision.sha !== revision.sha) throw new Error("Access changed");
      pinned ??= {
        token,
        // Reading the commit never needs the right to push.
        scm: createScmRegistry(
          { ...env, AF_SCM_GIT_MODE: "read-only", AF_SCM_GITLAB_MODE: "read-only" },
          token ? { gitlabToken: token } : {},
        ).get(revision.provider),
      };
      pinned.image ??=
        repo.sandboxImage ??
        (await environmentImage(env, claim.environment?.profile, () => Promise.resolve(snapshot)));
      checked = Date.now();
      return { scm: pinned.scm, image: pinned.image };
    }

    /** An edit is replayed against the pinned commit. It needs no checkout and runs nothing. */
    async function edit(): Promise<ExecutionResult> {
      const result = empty();
      let stage: NonNullable<ExecutionResult["failure"]> = "access";
      try {
        await send({ phase: "checkout" });
        const token = await credential(revision.provider, claim.requesterId);
        const snapshot = await open(repo.slug, revision, revision.ref, signal, token);
        if (snapshot.revision.sha !== revision.sha) throw new Error("Branch changed");
        await send({ phase: "running", actualSha: revision.sha });
        stage = "edit";
        await send({ phase: "progress", step: "editing" });
        const started = Date.now();
        const digest = await replayEdit(snapshot, claim);
        result.timing.editMs = Math.max(0, Date.now() - started);
        await send({ phase: "progress", step: "capturing" });
        stage = "access";
        if (
          digest !== claim.proposal?.digest ||
          (await credential(revision.provider, claim.requesterId)) !== token
        )
          throw new Error("Access changed");
        result.actualSha = revision.sha;
        result.exitCode = 0;
        result.durationMs = result.timing.editMs;
      } catch (error) {
        const silent = error instanceof RepositoryError && error.code === "unreachable";
        result.failure = signal.aborted ? "cancelled" : silent ? "infrastructure" : stage;
        if (result.failure === "infrastructure") result.boxFailure = "unreachable";
        if (!signal.aborted)
          warn(
            `Chat edit ${claim.id} failed (${stage}): ${sanitizeExecutionText(errorMessage(error)).slice(0, 1000)}`,
          );
      }
      return result;
    }

    let beating = false;
    let checking = false;
    let lastBeat = Date.now();
    const beat = setInterval(() => {
      if (Date.now() - lastBeat > LEASE_MS - 5000) cancel.abort("lost");
      if (!beating && !signal.aborted) {
        beating = true;
        const start = Date.now();
        void send({ phase: "heartbeat" })
          .then(() => {
            lastBeat = start;
          })
          .catch(() => cancel.abort("lost"))
          .finally(() => {
            beating = false;
          });
      }
      // Access can be withdrawn while a long command runs.
      if (!checking && checked && Date.now() - checked > 15_000 && !signal.aborted) {
        checking = true;
        void authorize()
          .catch(() => cancel.abort("access"))
          .finally(() => {
            checking = false;
          });
      }
    }, BEAT_MS);
    try {
      if (!claim.edit && !workspaces)
        warn(`Chat command ${claim.id} failed: this process is not set up to run commands`);
      const { result, draft } = claim.edit
        ? { result: await edit(), draft: undefined }
        : workspaces
          ? await workspaces.run(claim, authorize, send, signal)
          : {
              result: {
                ...empty(),
                failure: "infrastructure" as const,
                boxFailure: "unsupported" as const,
              },
              draft: undefined,
            };
      if (signal.reason === "access") {
        result.failure = "access";
        result.stdout = "";
        result.stderr = "";
        delete result.changes;
      }
      if (signal.aborted && !result.failure) result.failure = "cancelled";
      const finish = {
        phase: "finish" as const,
        result,
        ...(!result.failure && claim.proposal && { captured: claim.proposal.digest }),
      };
      try {
        await update({ ...finish, ...(draft && !signal.aborted && { draft }) });
      } catch (error) {
        if (!draft) throw error;
        // The files could not be saved. The command still ran, and its result still counts.
        await update({
          ...finish,
          result: {
            ...result,
            changes: {
              saved: claim.draft?.files.length ?? 0,
              unsaved: draft.files.map((file) => file.path).slice(0, 20),
              incomplete: true,
            },
          },
        });
        await workspaces?.release(taskId);
      }
    } finally {
      clearInterval(beat);
      cancel.abort();
    }
  }

  async function publish(claim: PublicationClaim) {
    const { action, lease } = claim;
    let token: string | undefined;
    await publishDraft(
      {
        update: (change) => store.publicationUpdate(action.taskId, workerId, lease, change),
        async authorize() {
          const current = await credential(action.base.provider, action.actor);
          if (token !== undefined && token !== current) throw new Error("Access changed");
          token = current;
          return createScmRegistry(env, current ? { gitlabToken: current } : {}).get(
            action.base.provider,
          );
        },
        warn,
      },
      claim,
      stop.signal,
    );
  }

  let scanning: Promise<void> | undefined;
  let requested = false;
  async function drain() {
    while (!stop.signal.aborted && active.size < limits.max) {
      requested = false;
      const claim = await store.claimWork(workerId, LEASE_MS, limits);
      if (!claim) break;
      const work = claim.publication
        ? publish(claim.publication)
        : claim.execution
          ? execute(claim.execution)
          : Promise.resolve();
      const job = work
        // The lease runs out, and the conversation is told the result is unknown.
        .catch((error: unknown) =>
          warn(`Chat work for ${claim.id} stopped: ${errorMessage(error)}`),
        )
        .finally(() => {
          active.delete(job);
          wake();
        });
      active.add(job);
    }
  }
  function wake() {
    if (stop.signal.aborted || active.size >= limits.max) return;
    if (scanning) {
      requested = true;
      return;
    }
    scanning = drain()
      .catch((error: unknown) => warn(`Could not claim chat work: ${errorMessage(error)}`))
      .finally(() => {
        scanning = undefined;
        if (requested) wake();
      });
  }

  const unsubscribe = await store.onTaskQueued(wake);
  // Notifications make the common case immediate. A claim skips a row that is
  // being written at that instant, so the queue is also looked at on a timer.
  const timer = setInterval(wake, options.pollMs ?? 2000);
  wake();
  return {
    workerId,
    wake,
    async stop() {
      stop.abort();
      clearInterval(timer);
      await unsubscribe();
      await scanning;
      await Promise.all(active);
      await workspaces?.close();
    },
  };
}
