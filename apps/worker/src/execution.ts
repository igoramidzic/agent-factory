import { createHash } from "node:crypto";
import {
  executeCommand,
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
import { createScmRegistry } from "./providers";

export function executionWorker(
  env: Env,
  store: RunnerStore,
  workerId: string,
  sandboxes: SandboxProvider,
  personal: (claim: ExecutionClaim) => Promise<string | null>,
) {
  const cache = new PreparedWorkspaces(
    Math.min(env.AF_RUNNER_MAX_WARM, env.AF_RUNNER_MAX),
    env.AF_RUNNER_IDLE_SECONDS * 1000,
  );
  return {
    limits: {
      drafts: env.AF_CONVERSATION_EDITS,
      max: env.AF_RUNNER_MAX,
      perUser: env.AF_USER_MAX_ACTIVE_TASKS,
    },
    close: () => cache.close(),
    async run(claim: ExecutionClaim, stop: AbortSignal) {
      const { taskId, lease, repo, revision } = claim;
      const cancel = new AbortController();
      const signal = AbortSignal.any([stop, cancel.signal, AbortSignal.timeout(1200000)]);
      const update = (msg: ExecutionUpdate) => store.executionUpdate!(taskId, workerId, lease, msg);
      async function send(msg: ExecutionUpdate) {
        signal.throwIfAborted();
        const state = await update(msg);
        if (state !== "ok") cancel.abort(state);
        signal.throwIfAborted();
      }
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
        const snapshot =
          revision.provider === "gitlab"
            ? await openGitLabRepository(
                { url: env.AF_SCM_GITLAB_URL, token: token! },
                repo.slug,
                revision.sha,
                signal,
              )
            : revision.provider === "github"
              ? await openGitHubRepository(repo.slug, revision.sha, signal)
              : await openGitRepository(
                  resolveRemoteUrl(repo.slug, {
                    baseDir: projectRoot(),
                    urlTemplate: env.AF_SCM_GIT_URL_TEMPLATE,
                  }),
                  revision.sha,
                  signal,
                );
        const current = createHash("sha256")
          .update(token ?? revision.provider)
          .digest("hex");
        if (snapshot.revision.sha !== revision.sha || (scope && current !== scope))
          throw new Error("Access changed");
        checked = Date.now();
        scope = current;
        return { scm, scope: current };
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
        const result = await executeCommand(
          {
            cache,
            sandboxes,
            image: env.AF_SANDBOX_IMAGE,
            setupTimeoutMs: env.AF_VERIFY_TIMEOUT_SECONDS * 1000,
            authorize,
          },
          claim,
          send,
          signal,
        );
        if (signal.reason === "access") {
          result.failure = "access";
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
}
