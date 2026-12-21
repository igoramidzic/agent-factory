import { createHash } from "node:crypto";
import {
  isDevProcessCommand,
  allowsPublicDependencies,
  managedWorkspaceRoute,
  privateIsolation,
  hostCiPolicy,
  replayGitLabEdit,
  type ExecutionResult,
  executeCommand,
  publishDraft,
  type PublicationClaim,
  type ModelRegistry,
  PreparedWorkspaces,
  projectRoot,
  type ExecutionClaim,
  type Env,
  type ExecutionUpdate,
  type RunnerStore,
  type SandboxProvider,
} from "@af/core";
import { openGitRepository, openGitHubRepository, resolveRemoteUrl } from "@af/scm-git";
import { openGitLabRepository } from "@af/scm-gitlab";
import { createScmRegistry, pipelineConfig } from "./providers";
import { environmentImage } from "./environment-image";
import { packageRegistry } from "./package-registry";
import { createPnpmMirror } from "./pnpm-mirror";
import { workspaceWorker, type WorkspaceExecutor } from "./workspaces";

export function executionWorker(
  env: Env,
  store: RunnerStore,
  workerId: string,
  sandboxes: SandboxProvider,
  personal: (
    claim: Pick<ExecutionClaim, "taskId" | "requesterId" | "lease">,
  ) => Promise<string | null>,
  models?: ModelRegistry,
) {
  function open(
    repo: ExecutionClaim["repo"],
    revision: ExecutionClaim["revision"],
    signal: AbortSignal,
    token?: string,
  ) {
    if (revision.provider === "gitlab" && !token) throw Error("Missing credential");
    return revision.provider === "gitlab"
      ? openGitLabRepository(
          { url: env.AF_SCM_GITLAB_URL, token: token! },
          repo.slug,
          revision.sha,
          signal,
        )
      : revision.provider === "github"
        ? openGitHubRepository(repo.slug, revision.sha, signal)
        : openGitRepository(
            resolveRemoteUrl(repo.slug, {
              baseDir: projectRoot(),
              urlTemplate: env.AF_SCM_GIT_URL_TEMPLATE,
            }),
            revision.sha,
            signal,
          );
  }
  const mirror = env.AF_PNPM_MIRROR_POLICY
    ? createPnpmMirror(env.AF_PNPM_MIRROR_POLICY)
    : undefined;
  // A saved environment can opt out of the operator's mirror, never widen it.
  // Omit the reader itself so offline runs also skip policy reads and rechecks.
  const mirrorFor = (claim: ExecutionClaim | PublicationClaim) =>
    claim.environment?.dependencyAccess === "offline" ? undefined : mirror;
  const registryFor = (claim: ExecutionClaim | PublicationClaim) =>
    env.AF_PUBLIC_DEPENDENCIES &&
    env.AF_SANDBOX_NETWORK !== "none" &&
    sandboxes.id === "docker" &&
    !mirror &&
    allowsPublicDependencies(claim.repo, claim.environment)
      ? packageRegistry
      : undefined;
  const automaticServices = env.AF_AUTOMATIC_SERVICES && sandboxes.id === "docker";
  const cache = new PreparedWorkspaces(
    Math.min(env.AF_RUNNER_MAX_WARM, env.AF_RUNNER_MAX),
    env.AF_RUNNER_IDLE_SECONDS * 1000,
  );
  const devProcessRepos = env.AF_DEV_PROCESS_COMMAND_REPOS;
  if (devProcessRepos && (env.AF_WORKER_MODE !== "once" || sandboxes.id !== "process"))
    throw Error("Dev commands require a one-shot process job");
  const gitlabOnly = env.AF_GITLAB_DRAFTS_ONLY || !!devProcessRepos;
  const managed: WorkspaceExecutor = {
    route: managedWorkspaceRoute,
    async publish(claim: PublicationClaim, stop: AbortSignal) {
      const { action, lease } = claim;
      if (
        !models ||
        !store.publicationUpdate ||
        !env.AF_CONVERSATION_EDITS ||
        (!env.AF_CONVERSATION_PUBLICATION && action.phase !== "reconciling") ||
        (gitlabOnly
          ? action.base.provider !== "gitlab" ||
            claim.repo.scmProvider !== "gitlab" ||
            (action.phase !== "preparing" && action.evidence?.policy !== hostCiPolicy)
          : !privateIsolation(sandboxes))
      )
        throw Error("Publication unavailable");
      let credential: string | undefined;
      // Image detection reads the same pinned repository under the same
      // connector and credential checks as the subsequent publication.
      async function authorize() {
        if (action.base.provider === "gitlab" && env.AF_GITLAB_ENABLED) {
          const token = env.AF_GITLAB_SIGNIN
            ? await personal({ taskId: action.taskId, lease, requesterId: action.actor })
            : env.GITLAB_TOKEN;
          if (!token || (credential && credential !== token)) throw Error("Access unavailable");
          credential = token;
        }
        return createScmRegistry(env, { gitlabToken: credential }).get(action.base.provider);
      }
      await publishDraft(
        {
          models,
          mirror: mirrorFor(claim),
          registry: registryFor(claim),
          automaticServices,
          sandboxes,
          config: pipelineConfig(env),
          resolveImage: (signal) =>
            environmentImage(env, claim.environment?.profile, async () => {
              await authorize();
              const snapshot = await open(claim.repo, action.base, signal, credential);
              if (snapshot.revision.sha !== action.base.sha) throw Error("Access changed");
              return snapshot;
            }),
          update: (change) => store.publicationUpdate!(action.taskId, workerId, lease, change),
          authorize,
        },
        claim,
        stop,
      );
    },
    async run(claim: ExecutionClaim, stop: AbortSignal) {
      const { taskId, lease, repo, revision } = claim;
      const devCommand = isDevProcessCommand(devProcessRepos, claim);
      if (
        gitlabOnly &&
        !devCommand &&
        (!claim.edit ||
          !claim.proposal ||
          claim.baseline ||
          repo.readOnly ||
          repo.scmProvider !== "gitlab" ||
          revision.provider !== "gitlab" ||
          claim.operation.command !== "Edit files" ||
          claim.operation.cwd !== ".")
      )
        throw Error("Expected a GitLab draft edit");
      const cancel = new AbortController();
      const deadline = Date.now() + 1200000;
      const signal = AbortSignal.any([stop, cancel.signal, AbortSignal.timeout(1200000)]);
      const update = (msg: ExecutionUpdate) => store.executionUpdate!(taskId, workerId, lease, msg);
      async function send(msg: ExecutionUpdate) {
        signal.throwIfAborted();
        const state = await update(msg);
        if (state !== "ok") cancel.abort(state);
        signal.throwIfAborted();
      }
      let selected: string | undefined;
      let checked = 0;
      let scope: string | undefined;
      async function authorize() {
        const token =
          revision.provider === "gitlab" && env.AF_GITLAB_ENABLED
            ? env.AF_GITLAB_SIGNIN
              ? await personal(claim)
              : env.GITLAB_TOKEN
            : undefined;
        if (revision.provider === "gitlab" && !token) throw new Error("Missing credential");
        const scm = createScmRegistry(
          { ...env, AF_SCM_GIT_MODE: "read-only", AF_SCM_GITLAB_MODE: "read-only" },
          token ? { gitlabToken: token } : {},
        ).get(revision.provider);
        const snapshot = await open(repo, revision, signal, token ?? undefined);
        selected ??=
          repo.sandboxImage ??
          (await environmentImage(env, claim.environment?.profile, async () => snapshot));
        const current = createHash("sha256")
          .update(token ?? revision.provider)
          .digest("hex");
        if (snapshot.revision.sha !== revision.sha || (scope && current !== scope))
          throw new Error("Access changed");
        checked = Date.now();
        scope = current;
        return { scm, scope: current, image: selected };
      }
      // This path has no sandbox, command, image, setup or checkout capability.
      async function replay(): Promise<ExecutionResult> {
        const result: ExecutionResult = {
          exitCode: null,
          durationMs: null,
          warm: false,
          truncated: false,
          stdout: "",
          stderr: "",
          timing: {},
        };
        let stage: ExecutionResult["failure"] = "access";
        try {
          await send({ phase: "checkout" });
          const token = await personal(claim);
          if (!token) throw Error("Access unavailable");
          const snapshot = await openGitLabRepository(
            { url: env.AF_SCM_GITLAB_URL, token },
            repo.slug,
            revision.ref,
            signal,
          );
          if (snapshot.revision.sha !== revision.sha) throw Error("Branch changed");
          await send({ phase: "running", actualSha: revision.sha });
          stage = "edit";
          await send({ phase: "progress", step: "editing" });
          const started = Date.now();
          const digest = await replayGitLabEdit(snapshot, claim);
          result.timing.editMs = Math.max(0, Date.now() - started);
          await send({ phase: "progress", step: "capturing" });
          stage = "access";
          if (digest !== claim.proposal?.digest || (await personal(claim)) !== token)
            throw Error("Access changed");
          result.actualSha = revision.sha;
          result.exitCode = 0;
          result.durationMs = result.timing.editMs;
        } catch {
          result.failure = signal.aborted ? "cancelled" : stage;
        }
        return result;
      }
      let checking = false;
      let beating = false;
      let lastBeat = Date.now();
      const beat = setInterval(() => {
        if (Date.now() - lastBeat > 25000) cancel.abort("lost");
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
        if (!checking && checked && Date.now() - checked > 15000) {
          checking = true;
          void authorize()
            .catch(() => cancel.abort("access"))
            .finally(() => {
              checking = false;
            });
        }
      }, 1000);
      try {
        const result =
          gitlabOnly && !devCommand
            ? await replay()
            : await executeCommand(
                {
                  cache,
                  devProcessRepos,
                  mirror: mirrorFor(claim),
                  registry: registryFor(claim),
                  automaticServices,
                  sandboxes,
                  image: env.AF_SANDBOX_IMAGE,
                  deadline,
                  setupTimeoutMs: env.AF_VERIFY_TIMEOUT_SECONDS * 1000,
                  authorize,
                },
                claim,
                send,
                signal,
              );
        if (signal.reason === "access") {
          result.failure = "access";
          delete result.setupFailure;
          result.stdout = "";
          result.stderr = "";
        }
        if (signal.aborted && !result.failure) result.failure = "cancelled";
        await update({
          phase: "finish",
          result,
          ...(!result.failure && claim.proposal && { captured: claim.proposal.digest }),
        });
      } finally {
        clearInterval(beat);
        cancel.abort();
      }
    },
  };
  const { workspaceRoutes, ...work } = workspaceWorker(
    gitlabOnly || privateIsolation(sandboxes) ? [managed] : [],
  );
  return {
    ...work,
    limits: {
      workspaceRoutes,
      ...(env.AF_GITLAB_DRAFTS_ONLY && { gitlabDraftsOnly: true }),
      ...(devProcessRepos && { devProcessRepos }),
      environments: true,
      drafts: env.AF_CONVERSATION_EDITS,
      publicationRecovery: Boolean(env.AF_CONVERSATION_EDITS && models),
      publication: Boolean(env.AF_CONVERSATION_PUBLICATION && env.AF_CONVERSATION_EDITS && models),
      max: env.AF_RUNNER_MAX,
      perUser: env.AF_USER_MAX_ACTIVE_TASKS,
    },
    close: () => cache.close(),
  };
}
