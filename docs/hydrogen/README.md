# Update the company deployment for New chat

Hydrogen, reconcile the application and its `gcp-resources` definitions together. [Identify the source](#identify-the-source), [update the local snapshot](#update-the-local-snapshot), [configure the workspace](#configure-the-workspace) and [run chats in the service](#run-chats-in-the-service). Complete the deployment comparison even if the application snapshot is already current. Preserve existing Jira and Analyst integrations and verify their settings where enabled.

Keep snapshot commits local. Leave deployment edits uncommitted for review. Do not push, deploy, run migrations or change live resources. Never connect the two remotes or import upstream Git history into GitLab.

## Configure the workspace

1. Find the effective API settings across versioned service definitions, inherited templates and environment overlays. Remove `AF_CONVERSATIONS_ENABLED` and any downstream condition that uses it to disable chat routes or the conversation processor. The API always starts chat. There is no replacement switch.
2. Use the following values for the cloud deployment. Change only missing or conflicting overrides. Keep the existing GitLab URL, sign-in, project restrictions, model routing, certificates, proxy settings and secret references.

   ```dotenv
   AF_PROFILE=cloud
   AF_GITLAB_ENABLED=true
   AF_GITHUB_ENABLED=false
   ```

3. Set `AF_SCM_GITLAB_GROUPS` on the API service in every environment to the company's top-level GitLab group path, without the instance address. Separate several groups with commas. Take the path from the application checkout's own `origin` and confirm it with the operator. Pickers and chat search then list only projects in those groups and their subgroups. Projects people already saved and catalog entries stay listed, and GitLab permissions still decide access. First confirm the snapshot has this setting in [the runtime configuration](../../packages/core/src/config.ts). After rollout, search the picker for a project outside the group and expect no match.
4. Check that the API has the approved chat model configuration and repository read access. Preserve the private repository adapter in any custom API entry point. It lets projects hold repositories. The web client needs `projects: true` and `workspaceEnvironments: true` in `GET /v1/catalog`. Do not hardcode this response. No GitLab Reviews switch is needed for the picker.
5. Follow [Run chats in the service](#run-chats-in-the-service) for editing, shell commands and merge requests. Retire separate worker, dispatcher and job roles after draining active tasks. CLI, MCP and Jira submissions now start chats. Old task history remains accessible.
6. Check that web and API releases match and the rollout plan applies all [migrations](../../packages/db/migrations) before startup. Remove downstream calls to `/v1/suggestions` and its subroutes. Retire any separate automatic MR task scheduler. Preserve explicit Reviews.

## Run chats in the service

Hydrogen, first [identify the source](#identify-the-source) and [update the local snapshot](#update-the-local-snapshot) if you haven't already. Confirm the snapshot contains `AF_CHAT_SHELL` in [the runtime configuration](../../packages/core/src/config.ts). From that revision the service itself reads, edits, runs commands and opens merge requests for a chat. The one-shot job is no longer started for chat work. Read [how chats work](../workspace-chat.md) first.

### Reconcile the application and gcp-resources

Prepare the actual configuration edits in the existing `gcp-resources` checkout (`<RESOURCES_FOLDER>`). Confirm its origin, branch and repository instructions independently of the application checkout. Record both starting revisions. Preserve existing edits and report any overlapping work. If a checkout is missing, finish the independent checks and identify the exact missing input.

1. Compare the last imported tree, the updated snapshot and the company branch. Trace company changes to removed worker files to their purpose. Preserve required behavior in the API, shared adapters or deployment configuration. Flag unresolved differences before rollout. Keep company CI, authentication, branding, certificates and approved registries intact.
2. Trace the deployed service from its image build and release pipeline through Terraform modules, variable defaults, service definitions and environment overrides. Search both repositories for obsolete references. Start with filenames to avoid printing credentials. Run this in each checkout.

   ```sh
   git grep -lE 'apps/worker|@af/worker|scripts/start[.]mjs|AF_(START_ROLES|WORKER_|RUNNER|STORE_URL|CONVERSATION|CHAT_|GITLAB_|SANDBOX_|PREPARED_|DEV_PROCESS_|PUBLIC_DEPENDENCIES|AUTOMATIC_SERVICES|PNPM_MIRROR_)'
   ```

3. Update the source templates and their callers together. Build the web app and API from the same revision, include `packages/adapters`, and remove worker build filters and job invocations. Use the [service entry point](../../scripts/start.mjs) with the API role. Preserve the database migration step and unrelated jobs. Check that the image reference comes from the company build. Record a pending image digest if the new build is unavailable.
4. Remove obsolete worker and dispatcher wiring from the proposed service configuration, including `AF_WORKER_MODE`, `AF_WORKER_CONCURRENCY`, `AF_WORKER_LEASE_SECONDS`, `AF_RUNNER`, `AF_RUNNER_*` and `AF_STORE_URL`. Keep `AF_WORKER_MAX_ATTEMPTS` for chat recovery and `AF_VERIFY_TIMEOUT_SECONDS` for setup. Review legacy verification and review overrides against [the current schema](../../packages/core/src/config.ts). Update downstream CLI and MCP calls that supply a PR number or review-round count.
5. Inventory job triggers, invoker grants, service accounts, secret references, caches, dashboards and alerts. Identify shared consumers. Separate any resource deletion or IAM revocation from the service cutover and list it for approval after the rollback window. Keep secrets and state out of the diff. Do not transfer a former runner's broad permissions to the API.
6. For each environment, report the file that supplies each effective value, its before and after behavior and any unresolved approvals. Cover sign-in, repository access, shell isolation, web egress, publication, Reviews, CPU allocation, memory, instance count and concurrency. Check that inherited settings cannot enable development commands outside dev.

Run the application checks described in [testing](../testing.md) against the reconciled company code. In both checkouts inspect the complete diff and run `git diff --check`. In `gcp-resources`, use the repository's existing validation commands, including `terraform fmt -check` on changed Terraform files and `terraform validate` in initialized modules. Report any unavailable checks. Leave deployment, live smoke tests and all Terraform applies to the operator.

### Remove the retired settings in every environment

The API refuses to start with these retired settings. Remove them from service definitions, inherited templates and overrides.

```text
AF_GITLAB_CI
AF_GITLAB_CI_TRACES
AF_GITLAB_DISCUSSIONS
AF_GITLAB_REVIEW_FIXES
AF_GITLAB_DRAFTS_ONLY
AF_CONVERSATION_EDITS
AF_CONVERSATION_EXECUTION
AF_CONVERSATION_PUBLICATION
AF_DEV_PROCESS_COMMAND_REPOS
AF_PUBLIC_DEPENDENCIES
AF_AUTOMATIC_SERVICES
AF_PNPM_MIRROR_POLICY
AF_PREPARED_CACHE_HOURS
AF_PREPARED_CACHE_MAX
AF_PREPARED_CACHE_BUCKET
```

Use `AF_SANDBOX_PROVIDER=process` on Cloud Run. Unset `AF_START_ROLES` or select `api` alone. Remove dispatcher and runner settings from the new service definition. Keep the previous release configuration available for rollback.

Review `AF_GITLAB_REVIEWS` before enabling it. With personal GitLab sign-in it now includes discussions, CI status and on-demand job traces. Write mode allows discussion actions. Fixes also require publication access. If the combined access is not approved, set it to `false`.

### What follows from the remaining settings

Check each environment and report what users will be able to do.

| Ability        | Decided by               | Note                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read and edit  | Repository access        | A writable project supports private drafts without a shell. Read-only projects allow inspection.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Merge requests | `AF_SCM_GITLAB_MODE`     | Unset means `read-write`. With write mode and no `AF_SCM_GITLAB_GIT_URL_TEMPLATE`, a chat can open an MR as the signed-in user. There is no separate publication switch.                                                                                                                                                                                                                                                                                                                                                                                                  |
| Shell commands | `AF_CHAT_SHELL`          | Unset means off with the `process` provider and on with `cloud-run`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Web pages      | `AF_CHAT_WEB`            | Defaults to on. While the service sends requests through a Node environment proxy, it is offered only with [`AF_CHAT_WEB_PROXY=true`](#allow-web-pages-through-the-proxy).                                                                                                                                                                                                                                                                                                                                                                                                |
| Opening the MR | `AF_CHAT_AUTO_PUBLISH`   | Defaults to on: a chat opens the MR itself when the requester's message asks for one. Set `false` only if every MR must start from the button.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Sub-agents     | `AF_CHAT_SUBAGENTS`      | Defaults to 6 working at once per chat. Each is a model conversation of its own with its own checkout when it runs commands, so it adds to model usage and to `AF_CHAT_WORKSPACES`. Set `0` to turn them off.                                                                                                                                                                                                                                                                                                                                                             |
| Suggestions    | `AF_SUGGESTIONS_MINUTES` | Defaults to 2. Every two minutes the service reads the open merge requests of people who used a project within seven days, with each person's own GitLab sign-in, and a model judges what is new. It adds GitLab requests and model usage without anyone sending a message. Choosing a fix also pushes it to that merge request, unless `AF_CHAT_AUTO_PUBLISH=false`. Replies wait for the person. Both need `AF_SCM_GITLAB_MODE=read-write`. `AF_SUGGESTION_MODEL` picks a cheaper approved model. Set `0` to turn it off. Needs migrations `0046` and `0050` to `0053`. |

**Review write access per environment.** The old publication switch is gone. Where GitLab writes are not approved, propose `AF_SCM_GITLAB_MODE=read-only`. Confirm any impact on Reviews. Preserve personal sign-in and existing project restrictions.

**Review outbound access per environment.** If direct outbound requests are unavailable or disallowed, set `AF_CHAT_WEB=false`. Keep the approved proxy settings in place. Shell network access must be restricted separately.

### Allow web pages through the proxy

Do this only after the operator confirms that chats may read public web pages through the approved proxy, and that the proxy refuses internal destinations. This section prepares dev only.

1. Confirm that the snapshot contains `AF_CHAT_WEB_PROXY` in `packages/core/src/config.ts`. If not, [update the local snapshot](#update-the-local-snapshot) first.
2. On the dev service, set `AF_CHAT_WEB_PROXY=true`. Leave `AF_CHAT_WEB` unset or `true`. Change no proxy setting and no other environment.
3. Confirm that `HTTP_PROXY` and `HTTPS_PROXY`, or their lowercase forms, are set on the service. Confirm that `NO_PROXY` covers the company's internal domains: chats are refused every host it names, subdomains included. Report missing domains. Do not add them yourself.
4. Report the diff and leave it uncommitted.

After the operator deploys the release and the setting, the startup log must say `Chats read public web pages through this service's proxy.` In a new chat, ask for a public documentation page and expect a fetch entry with an answer. Then ask for an internal address and expect a refusal. If the public page fails, the proxy may block that site. Try another site before changing anything.

### Prepare the dev settings

Change only missing or conflicting settings. Scope them to dev so other environments keep their values. Keep the approved HTTPS `AF_SCM_GITLAB_URL`, personal GitLab sign-in, project restrictions, certificates, proxy settings and secret references.

On the **service** in dev only:

```dotenv
AF_DEPLOYMENT_ENV=dev
AF_SANDBOX_PROVIDER=process
AF_CHAT_SHELL=true
AF_CHAT_WORKSPACES=2
AF_CHAT_WORKSPACE_IDLE_MINUTES=15
AF_SIGNUP=allowlist
```

Derive `AF_DEPLOYMENT_ENV` from the actual deployment environment. The service refuses to enable process commands unless `AF_DEPLOYMENT_ENV=dev`. Do not copy these dev settings to other environments.

**Trust boundary.** With `AF_CHAT_SHELL=true` on the `process` provider, a command, setup script or dependency runs inside the service container. It can use the service's filesystem and network, reach what the service's identity reaches through the metadata server, and reach the database, model and sign-in credentials the service holds. This is wider than the earlier dev job, which held no database access or service secrets. Any signed-in user can run commands on a project they can read, including read-only, public and internal projects on the configured instance. Review who can sign in and what the dev service can reach. Keep production data and credentials out of its reach. Use trusted code only. If that access cannot be shared safely, leave `AF_CHAT_SHELL` unset: chats still read, edit and, where approved, open MRs.

**Service capacity.** Checkouts and installed dependencies now live in the service container, where files count against memory.

1. Report the service's current CPU and memory limits, instance limits and CPU allocation. Commands need CPU outside requests and one instance kept running, so queued work can progress after the HTTP request ends.
2. Each workspace holds one checkout with its dependencies. `AF_CHAT_WORKSPACES` is also the number of commands that run at once. Propose a memory limit that fits the value above, or lower the value.
3. Commands use the tools in the service image. Confirm the development image includes the required runtimes, package managers and certificates.
4. A single instance is simplest in dev. With several, a chat's workspace is rebuilt from its saved draft whenever another instance takes its next command.

Report the upstream SHA, changed files, the effective settings and abilities for each environment, any blocked checks and the rollout steps below. Omit secret values. Leave live checks to the authorized operator.

### Operator rollout and rollback

1. Pause intake, drain pending work and reconcile uncertain writes. Apply migrations, retire legacy workers and roll out the matching web and service images with their new settings. Verify that clients no longer send automatic review rounds or existing MR targets on task submission.
2. In dev, verify that the signed-in `GET /v1/catalog` advertises editing, execution and unisolated commands. Check publication on the selected GitLab project itself. The catalog flag can also reflect other providers. Outside dev, execution and unisolated commands must be absent when using the process provider.
3. Start a new chat with one trusted, writable GitLab project. Ask for a small README edit, then ask for `node --version`. Verify the output and exit status, and that no job execution started for either.
4. Ask it to install dependencies and run one test, then ask for a second command. The second must start without installing again. Ask it to change a file from the shell and confirm the change appears under **Changes**.
5. Select a read-only project in a new chat. Expect `chat.execute: true`, `chat.edit: false` and no MR action. Verify a user without repository read access cannot start a chat on the project.
6. If web pages are on, ask for a public documentation page and expect a fetch entry in the chat activity. Ask for an internal address and expect a refusal.
7. Where MRs are approved, review the diff and target, then select **Create MR** only for an authorized change. Expect one branch and one ready MR linked in Changes. Check GitLab CI separately.
8. To turn off shell commands only, remove `AF_CHAT_SHELL` from the dev service and redeploy. Drafts stay in the database. To roll back completely, pause intake, drain work, reconcile any uncertain GitLab writes and redeploy the previous images with their previous settings.

**Production requirement.** Never promote the dev shell setting. Keep `AF_CHAT_SHELL` unset outside dev until commands can run in an approved isolated sandbox. [Cloud Run sandboxes](#prepare-cloud-run-sandboxes) are the candidate.

## Prepare Cloud Run sandboxes

Hydrogen, first [identify the source](#identify-the-source) and [update the local snapshot](#update-the-local-snapshot). Confirm the snapshot contains `packages/sandbox-cloud-run`. Stop and report if it does not. Read [the setup and its limits](../cloud-run.md#isolated-shell-commands-with-cloud-run-sandboxes) first. This section prepares dev only. Leave every other environment unchanged. Leave edits uncommitted for review. Do not push, deploy or apply.

### Report before changing anything

1. In `<RESOURCES_FOLDER>`, find the resource that defines the dev service. Report whether it is a direct `google_cloud_run_v2_service` or a company module, the Google provider version in use and the current `launch_stage`.
2. Report whether that provider version accepts `sandbox_launcher` on the container and a `sandboxes` block with `templates` on the service template. Use the provider's schema from an initialized module, such as `terraform providers schema -json`. Do not guess. If either is missing, stop and report which one.
3. Report the service's CPU limit, memory limit, CPU allocation, minimum and maximum instances and execution environment.
4. Report how the service reaches the network: direct VPC egress or a connector, the egress setting and which internal ranges are reachable. Report whether an outbound proxy is configured on the API.
5. Report which registry holds the service's image and how it is built and promoted there. The same image serves as the workspace.

### Prepare the sandbox plan

Do this after the operator has the plans of `<PLAN_BASE_BRANCH>` and `<PLAN_MODULE_BRANCH>`, found no difference between them, and deployed the new application release to dev. The operator gives you `<WORKSPACE_IMAGE>`. Stop and ask for it if it is missing. Push nothing, open no merge request and start no pipeline.

**Pipeline risk.** In `<RESOURCES_FOLDER>` a push to any branch except the default one applies to dev, and opening a merge request against the default branch applies to the next environment. The pipeline applies whenever its apply variable (`<APPLY_VARIABLE>`) has any value, `false` included. Only an empty value gives a plan alone.

1. Replace `<WORKSPACE_IMAGE>` in `2-dev-sandbox.patch` with the image reference. Change nothing else in it.
2. In a disposable worktree, create the local branch `<PLAN_SANDBOX_BRANCH>` from `<PLAN_MODULE_BRANCH>` and commit the patch there. Keep `<APPLY_VARIABLE>` empty. Do not write `[skip ci]` in the commit message.
3. Confirm that no placeholder is left in the Terraform files and run `git diff --check`.

Report the commit and the full diff against `<PLAN_MODULE_BRANCH>`.

### Prepare the apply

Do this after the operator has approved the plan of `<PLAN_SANDBOX_BRANCH>`. The operator gives you `<WORKING_BRANCH>`, the branch in `<RESOURCES_FOLDER>` that receives the change. Stop and ask for it if it is missing. Prepare local commits only. **Do not push, open a merge request or start a pipeline.** A push applies to dev, so the operator does it.

Use the commits that were planned, not the uncommitted files in `<RESOURCES_FOLDER>`. Those files can differ from the approved plan. Leave them as they are.

1. In `<RESOURCES_FOLDER>`, run `git fetch origin`. Then create a new worktree outside the checkout with `git worktree add --detach <APPLY_WORKTREE> origin/<WORKING_BRANCH>`.
2. In `<APPLY_WORKTREE>`, run `git cherry-pick <PLAN_MODULE_BRANCH> <PLAN_SANDBOX_BRANCH>`. This copies the last commit of each branch: the module copy and the dev sandbox settings. Leave out the commit of `<PLAN_BASE_BRANCH>`, which only turned applying off. On a conflict, run `git cherry-pick --abort`, stop and report it.
3. Run `git diff <PLAN_SANDBOX_BRANCH> HEAD`. The only difference must be the value of `<APPLY_VARIABLE>` in `.gitlab-ci.yml`. If anything else differs, stop and report it.
4. Run `git log --oneline origin/<WORKING_BRANCH>..HEAD`. It must list exactly two commits. Neither message may contain `[skip ci]`. Run `git status --short`, which must print nothing.
5. Compare the uncommitted files in `<RESOURCES_FOLDER>` with `HEAD` of `<APPLY_WORKTREE>` and report every difference. Change nothing there.
6. For each setting the two commits change, report the value every other environment would get and whether it differs from today.

Report the output of steps 3 to 6, the path of `<APPLY_WORKTREE>` and the exact push command for the operator. Keep the worktree.

### Plan, then apply

For the operator. Never open a merge request from the temporary branches or merge them.

1. In the resources repository's CI/CD settings on GitLab, check the project variables and the inherited group variables. `<APPLY_VARIABLE>` must not be there. Either one overrides the empty value in `.gitlab-ci.yml`. If it is there, stop.
2. Push the temporary branches without starting a pipeline.

   ```sh
   git push -o ci.skip origin <PLAN_BASE_BRANCH> <PLAN_MODULE_BRANCH>
   ```

3. On GitLab's **Run pipeline** page, select `<PLAN_BASE_BRANCH>`, set the environment variable to dev explicitly and enter nothing for `<APPLY_VARIABLE>`. Run this branch first and wait for it to finish. It holds what dev already has, so it also tests that nothing is applied. The apply job's log must say that it skipped the apply. If not, stop.
4. Do the same with `<PLAN_MODULE_BRANCH>`. Its plan must match the first one. Ideally both show no changes. A difference that appears in both was there before, such as a revision name set by an application deployment. Anything that appears only in the second comes from the module copy. Stop and report it.
5. Deploy an application release to dev that contains `packages/sandbox-cloud-run` and a `Dockerfile` that creates `/workspace`. Confirm that dev runs it. An older release does not accept `AF_SANDBOX_PROVIDER=cloud-run` and fails to start.
6. Read the image reference from the running Cloud Run revision, with its digest. Do not take it from the build log: the build can push to a different registry than the one Cloud Run pulls from. Have Hydrogen [prepare the sandbox plan](#prepare-the-sandbox-plan) with it, push that branch with `-o ci.skip` and get its plan the same way. Beyond what the first plan showed, it must show one update in place to the dev service, and nothing added, destroyed or replaced. Expect only these changes.
   - The launch stage, sandbox launcher, sandbox template and CPU allocation.
   - `AF_SANDBOX_PROVIDER` from `process` to `cloud-run`, `AF_SANDBOX_CLOUD_RUN_TEMPLATE` added and `AF_CHAT_SHELL` removed.
7. Have Hydrogen [prepare the apply](#prepare-the-apply) and check its report. Check on GitLab that `<WORKING_BRANCH>` has no open merge request. With one open, a push can start its pipeline too, and that pipeline applies to the next environment. Close it first. Then push from its worktree with `git push origin HEAD:<WORKING_BRANCH>`. This applies to dev. A plan cannot prove that Google accepts the Preview fields or can pull the workspace image. The apply shows that.
8. Get one more plan. If it wants to undo the launch stage or execution environment, report it before the next apply.
9. Deploy the application once more and confirm the service still has its launcher and template. A deployment that replaces the whole service definition would remove them.
10. Delete the temporary branches.

A push of another branch by anyone also applies that branch to dev and can undo this change. Agree on who pushes while testing. The other environments get their own plans before any merge request, compared in the same way.

**CPU allocation.** If the dev service has CPU throttling on (`cpu_idle = true`), report it as a separate finding. Chat work continues after a response ends and needs CPU always allocated, with or without sandboxes.

**Network.** If the service sends all traffic through a VPC connector and an outbound proxy, a sandbox with network on reaches the same internal ranges. Keep `AF_SANDBOX_CLOUD_RUN_EGRESS` unset in the proposal. If it is approved later, sandboxes need the proxy settings by name in `AF_SANDBOX_ENV` (`HTTP_PROXY,HTTPS_PROXY,NO_PROXY`) and the company certificates in the workspace image.

### Prepare the dev change

Continue only when steps 1 to 5 found no blocker.

1. Use the service's own image as the workspace image. Record its pending reference as `<WORKSPACE_IMAGE>`. Keep the registry address out of upstream files.
2. On the dev service's API container, set `sandbox_launcher = true`. Add one sandbox template named `workspace` with image `<WORKSPACE_IMAGE>`. Set the launch stage the provider requires for these fields.
3. On the dev service only, replace the process shell settings with these.

   ```dotenv
   AF_SANDBOX_PROVIDER=cloud-run
   AF_SANDBOX_CLOUD_RUN_TEMPLATE=workspace
   AF_CHAT_WORKSPACES=2
   AF_CHAT_WORKSPACE_IDLE_MINUTES=15
   ```

   Remove `AF_CHAT_SHELL=true` so the provider's default applies. Keep `AF_DEPLOYMENT_ENV` as it is. Leave `AF_SANDBOX_CLOUD_RUN_EGRESS` unset. Remove `AF_SANDBOX_FILES` and `AF_SANDBOX_VOLUMES` from this service if present and report what they supplied.

4. Propose a memory limit. Sandbox files live in memory and share the service's limit. Allow for the API plus two workspaces, each with a checkout, installed dependencies and a running build. State the figure and how you derived it.
5. Run `terraform fmt -check` on changed files and `terraform validate` in initialized modules. Inspect the full diff and run `git diff --check`.

Report the files changed, the before and after value of each setting, the schema findings and any blocked check. Omit registry addresses, project identifiers and secret values.

### Operator checks in dev

Wait until the previous revision has no running instances and no traffic tag. Until then its process still takes chat commands from the shared queue, so a command can fail with **Box failed** or run with the old settings.

The operator applies the change and runs the checks under [Verify on the deployment](../cloud-run.md#verify-on-the-deployment). Report each result. Three decide what happens next.

- If the metadata request prints a service account with network on, keep `AF_SANDBOX_CLOUD_RUN_EGRESS` unset in every environment and report it.
- If commands fail because dependency downloads need the network, report which hosts they need. Do not enable network without approval of what the service can reach.
- If the service runs out of memory, report the workspace count and repository involved.

To roll back, restore the previous dev settings and remove the launcher and template from the service definition.

### Check failed replies and boxes in dev

Hydrogen, do this after the operator deploys a snapshot that contains `logSettings` in [the API](../../apps/api/src/app.ts), removes older revisions and tries a few edits and commands in a chat. Read only. Change nothing.

1. List the dev service's revisions that still have running instances, with their traffic, tags and minimum instances. Only the current one should. An older revision keeps taking chat work from the shared database, even with no traffic.
2. In the current revision's log, count `Conversation processing failed` by `reason` and `finishReason` since the deployment. `unexpected_tool_call` should be gone.
3. In the same log, count `Chat box started`, `Chat box did not start` and `Chat command finished`, the last by `failure`. For each different way a box did not start, report one entry in full: `attempt`, `ms`, `availableMemoryMb`, `error` and every field of `steps`. Do the same for one `Chat box started` entry. Count `Chat box setup finished` and `Chat box setup failed` by `network`, and report `ms`, `step`, `exitCode` and `timedOut` for one of each. [What the fields mean](../cloud-run.md#isolated-shell-commands-with-cloud-run-sandboxes).
4. For each sandbox template, report whether it uses the service's own image and whether that image sets a start command.

Report counts, reasons and those answers only. Omit project identifiers, addresses, repository names and message contents.

### Prepare box network access for dev

Dependency installs in dev failed because boxes lost large packets on the way out, a [known Cloud Run issue](../cloud-run.md#packet-size). The comparison in the chat showed that the service reaches the package registry and the box does not. The network, the connector and the proxy are not the cause, so ask for no firewall change. The fix needs a new image, because the Dockerfile builds the library.

1. Hydrogen, [update the local snapshot](#update-the-local-snapshot). Keep the company's edits to the Dockerfile and confirm it still has the step that builds `/usr/local/lib/af-tcp-mss.so` from `deploy/sandbox/tcp-mss.c`. That step needs `gcc`, which an earlier step installs.
2. Report whether `AF_SANDBOX_ENV` still names the internal registry and the proxy variables. Keep them.
3. Report every place that sets `AF_VERIFY_TIMEOUT_SECONDS`. The default for each setup command is now 300 seconds.

After the operator deploys it and no older revision runs, start a new chat on a Node.js repository and ask for its tests. In the log entry `Chat box started`, the `packets` step must say `limited: true`, and `Chat box setup finished` must follow. If setup still fails, report the comparison from the chat.

Put no address, project identifier or registry name in the upstream repository.

## Optional dictation

People can dictate chat messages when the API has a transcription model. Prepare this for dev only, and only after the operator confirms that sending recordings of people's voices to Vertex AI is approved. It is off everywhere until the first setting below exists. Read [the setup and its checks](../cloud-run.md#dictation) first. Leave edits uncommitted for review. Do not push, deploy or apply.

1. [Update the local snapshot](#update-the-local-snapshot). Confirm it contains `AF_TRANSCRIPTION_MODEL` in [the runtime configuration](../../packages/core/src/config.ts). Stop and report if it does not.
2. Ask the operator whether `gemini-transcribe-live-1` is approved for the project and in which multi-region, `us` or `eu`. It is not offered in `global` or in single regions. Stop if either answer is missing.
3. On the dev API service, set these. Take `<FAST_MODEL>` from the models that are already approved there.

   ```dotenv
   AF_TRANSCRIPTION_MODEL=vertex:gemini-transcribe-live-1
   AF_TRANSCRIPTION_LOCATION=<us or eu>
   AF_TRANSCRIPTION_CLEANUP_MODEL=vertex:<FAST_MODEL>
   ```

4. Report whether the service can open a direct connection to `aiplatform.<us or eu>.rep.googleapis.com` on port 443. This connection ignores the outbound proxy settings. If all traffic must use the proxy, stop and report it.
5. Trace the path from the browser to the API. Report every load balancer, gateway or proxy on it, whether each one forwards WebSocket upgrades for `/v1/transcription` under the web base path, and any `Permissions-Policy` header that blocks the microphone.

The operator deploys it and dictates one sentence in a new chat. Text must appear while they talk. If it fails, report the API log line that starts with `Dictation failed`. To turn dictation off, remove `AF_TRANSCRIPTION_MODEL`.

## Optional Jira plugin

Include migrations through `0040_environment_rust_go` in the deployment plan. Wire [the Terraform switch](../cloud-run.md#jira-plugin-mode) into the API service in the resources repository. Use `jira_plugin_mode = "demo"` only in an isolated test deployment. Connect the shared CODI board under **Settings → Plugins** and verify a confirmed comment on `CODI-101` through its issue link. Direct board commands can queue real tasks.

The default `jira_plugin_mode = "cloud"` disables the demo board. For Jira Cloud, follow [plugin setup](../agent-integrations.md#jira-cloud-plugin) with secret references and register the callback under the existing web base path. Check that ingress forwards the browser callback and the signed-in plugin routes. Without credentials, verify that **Settings → Plugins** shows setup is required.

## Configure and verify Codebase Analyst

Preserve personal GitLab sign-in and the existing Boxes base path (`/boxes`). Confirm the migration step includes `0037_analyst_sessions` in every deployment, including where Analyst is disabled. For each approved environment, inspect the effective company configuration and set these values on the Boxes API.

- **Orchestrator** — Trace `AGENT_UPSTREAM_URL` through the environment overrides to the conversational Codebase Analyst service. Use that service base for `AF_CODEBASE_ANALYST_URL`. The API appends `/chat/stream`.
- **Root UI** — Find the existing Okta issuer, public client ID and exact registered root redirect URI in the root UI configuration. Reuse them as `AF_CODEBASE_ANALYST_OIDC_ISSUER`, `AF_CODEBASE_ANALYST_OIDC_CLIENT_ID` and `AF_CODEBASE_ANALYST_ROOT_REDIRECT_URI`. Preserve the registered trailing slash. Confirm both apps share an HTTPS origin and the client supports PKCE and Okta web messaging. Keep the existing callback registration and primary login settings unchanged.
- **Secret manager** — Reference a stable `AF_CODEBASE_ANALYST_SECRET_KEY` unless the API already has an explicitly configured `AF_SECRET_KEY`. Keep secret values and tokens out of files and reports.

If a required setting or approval is missing, leave Analyst disabled in that environment and report the gap. Check ingress for authenticated GET and POST requests under `/v1/me/codebase-analyst`. Compare the upstream token audience, `Authorization` and `X-ID-Token` headers, request body, repository permissions and streaming event format with the [API contract and examples](../cloud-run.md#codebase-analyst).

Use local tests or approved test fixtures to verify the following. Report any checks that still require a live environment.

1. With an active root session, opening Boxes connects silently after GitLab sign-in. No popup or Connect action appears.
2. If silent sign-in fails, **Account → Connect Codebase Analyst** opens the manual popup. Success hides the action. Denial leaves GitLab signed in.
3. Ask which services call a known API in both a chat with **No project** and one in a project with repositories. Confirm Analyst appears in chat activity and the working repository and edit permissions stay unchanged.

Report the upstream revision, configuration keys changed, any private dependency that remains unresolved and whether an older API replica could still schedule automatic tasks during rollout. Keep private values out of the report.

## Identify the source

Use the company checkout (`<GITLAB_FOLDER>`), the upstream copy (`<UPSTREAM_FOLDER>`) and any relevant company repository such as `<RESOURCES_FOLDER>`. Existing locations and the upstream URL may be recorded in `codi-boxes-values.md` next to the checkout. Leave that file unchanged.

Before the update, confirm the company checkout is clean, on `igor-dev`, with no Git operation in progress and the expected GitLab origin. Stop if any check fails. From the company checkout run

```sh
git pull --ff-only origin igor-dev
```

A branch already ahead of origin may contain a previous local snapshot. Keep those commits. Stop on divergence or any failure. Clone upstream into a new, unused directory outside the company checkout. Leave existing copies intact.

```sh
git clone --depth 1 --branch main --single-branch <UPSTREAM_REPO_URL> <UPSTREAM_FOLDER>
```

Record the full upstream SHA with `git -C <UPSTREAM_FOLDER> rev-parse HEAD` and read this guide from that copy. If required source is unavailable or the relevant upstream change has not reached `main`, stop and report the limitation with the reason.

## Update the local snapshot

The company repository records imports as local commits named `Upstream snapshot: agent-factory <SOURCE_COMMIT>`. The commit contains a copy of the upstream files and retains company CI. Its Git hash is local to the company repository.

From `<GITLAB_FOLDER>`, locate the most recent snapshot on the company branch and compare its recorded source revision with the fresh upstream SHA.

```sh
git log igor-dev --no-merges --grep="^Upstream snapshot:" -1 --format="%H %s"
```

Use the full company commit hash from the first command for `<LAST_SNAPSHOT>`. If the baseline is missing or ambiguous, stop and report the blocker. If the recorded source revision matches the upstream SHA or its unambiguous short form, skip only the import and continue with [configuration reconciliation](#reconcile-the-application-and-gcp-resources).

Otherwise, create a new local snapshot in a disposable Git worktree outside both checkouts. Use the last snapshot as its parent so Git can merge company edits separately.

1. Run `git worktree add --detach <NEW_WORKTREE> <LAST_SNAPSHOT>` from the company repository. In that new worktree only, replace the tracked tree with the contents of `git -C <UPSTREAM_FOLDER> archive HEAD`. Preserve the baseline company `.gitlab-ci.yml` and exclude upstream CI replacements. Stop on any extraction error.
2. Stage the snapshot in the disposable worktree. Verify it matches the archive except for company CI and contains no local files or credentials. Commit with the subject `Upstream snapshot: agent-factory <SOURCE_COMMIT>` using the full upstream SHA. Use an empty commit if the revision changed but its imported files are identical. Record the resulting local commit as `<NEW_SNAPSHOT>`.
3. In the disposable worktree, detach at `igor-dev` and run `git merge --no-edit <NEW_SNAPSHOT>`. On conflict, abort the merge and report the affected components. Never overwrite company edits. Verify company CI, branding, certificates, mirrors and authentication remain intact.
4. Record the disposable worktree’s HEAD as `<MERGE_RESULT>`. From the original clean company checkout, fast-forward `igor-dev` to the verified merge result with `git merge --ff-only <MERGE_RESULT>`. Verify the latest snapshot subject on `igor-dev` records the expected upstream SHA. Remove the clean disposable worktree with `git worktree remove <NEW_WORKTREE>`.
