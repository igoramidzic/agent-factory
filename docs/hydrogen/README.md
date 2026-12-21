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

3. Check that the API has the approved chat model configuration and repository read access. Preserve the private repository adapter in any custom API entry point. It enables saved environments. The web client needs `workspaceEnvironments: true` in `GET /v1/catalog`. Do not hardcode this response. No GitLab Reviews switch is needed for the picker.
4. Follow [Run chats in the service](#run-chats-in-the-service) for editing, shell commands and merge requests. Retire separate worker, dispatcher and job roles after draining active tasks. CLI, MCP and Jira submissions now start chats. Old task history remains accessible.
5. Check that web and API releases match and the rollout plan applies all [migrations](../../packages/db/migrations) before startup. Remove downstream calls to `/v1/suggestions` and its subroutes. Retire any separate automatic MR task scheduler. Preserve explicit Reviews.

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

| Ability        | Decided by           | Note                                                                                                                                                                     |
| -------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Read and edit  | Repository access    | A writable project supports private drafts without a shell. Read-only projects allow inspection.                                                                         |
| Merge requests | `AF_SCM_GITLAB_MODE` | Unset means `read-write`. With write mode and no `AF_SCM_GITLAB_GIT_URL_TEMPLATE`, a chat can open an MR as the signed-in user. There is no separate publication switch. |
| Shell commands | `AF_CHAT_SHELL`      | Unset means off with the `process` provider and on with `cloud-run`.                                                                                                     |
| Web pages      | `AF_CHAT_WEB`        | Defaults to on. Not offered while the service sends requests through a Node environment proxy: the destination address cannot be pinned.                                 |

**Review write access per environment.** The old publication switch is gone. Where GitLab writes are not approved, propose `AF_SCM_GITLAB_MODE=read-only`. Confirm any impact on Reviews. Preserve personal sign-in and existing project restrictions.

**Review outbound access per environment.** If direct outbound requests are unavailable or disallowed, set `AF_CHAT_WEB=false`. Keep the approved proxy settings in place. Shell network access must be restricted separately.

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
5. Report which approved registry can hold a workspace image and how images are built and promoted there. Check whether the company build can produce an image from `deploy/sandbox/Containerfile` with the company certificates.

### When the company module lacks the sandbox fields

Do this when step 1 found a company module that exposes no `launch_stage`, `sandbox_launcher` or sandbox templates. It is read-only. Change no file in `<RESOURCES_FOLDER>`. A push to that repository can apply to dev, so push nothing.

1. Skip the provider schema command when `terraform` is unavailable. The `google-beta` provider lists `sandbox_launcher` on the service container from 7.43.0 and sandbox templates on the service from 7.45.0. Report the pinned version against those. The first Terraform plan in the pipeline confirms it.
2. Read the module's source at the pinned tag. List every resource it creates, with its type and name, and every input the dev service passes. Include service accounts, IAM bindings, secrets access and connectors.
3. Report whether the module offers any pass-through, such as a free-form annotations or template override input. Sandboxes need container and template fields, so annotations alone do not help.
4. Do not replace the module with a direct resource where one root configuration serves several environments. The module's address would change in every environment, and a plan could destroy and recreate their services.

Report the module's resource list and pass-through findings. Then continue with the section below.

### Use a trimmed local copy of the module

Use this when another team owns the shared module. The address `module.<name>` stays unchanged, so no state moves and no other environment changes. Edit `<RESOURCES_FOLDER>` and leave the edits uncommitted. A push can apply to dev, so push nothing.

1. Keep a copy of the module at the pinned tag in a folder in `<RESOURCES_FOLDER>`, such as `modules/cloud_run_service`. If an earlier run copied the whole module, trim that copy instead of copying again.
2. Keep only the Terraform files the module needs to run: its `.tf` files, and any file they read with `file()` or `templatefile()`. Remove everything else the copy brought along, such as tests, CI and merge request templates, lint and pre-commit settings, changelog, contributor guides and agent instructions. Before removing them, read the copied `CODEOWNERS` and the original `source` line, and report the module's repository and owners.
3. Add a short `README.md` to the folder. State the repository and tag it was copied from, the four inputs added and that it returns to the shared module once that module offers them.
4. Add four optional inputs to the copy. Each default must reproduce today's behavior exactly.

   | Input               | Default | Effect when set                                                            |
   | ------------------- | ------- | -------------------------------------------------------------------------- |
   | `launch_stage`      | `null`  | Sets `launch_stage` on the service                                         |
   | `sandbox_launcher`  | `false` | Sets `sandbox_launcher` on the service's container                         |
   | `sandbox_templates` | `[]`    | A list of `{ name, image }`. Adds one sandbox template per entry           |
   | `cpu_idle`          | `true`  | Skip this input if the module already has one. `false` keeps CPU allocated |

   Use `dynamic` blocks or `null` values so that the defaults add nothing to the resource. Change nothing else in the copied files.

5. Point the service's `module` block at the local folder. For dev only, using the repository's existing per-environment pattern, set `launch_stage = "BETA"`, `sandbox_launcher = true`, `sandbox_templates = [{ name = "workspace", image = "<WORKSPACE_IMAGE>" }]` and `cpu_idle = false`. Every other environment keeps the defaults.
6. Apply the environment settings from [Prepare the dev change](#prepare-the-dev-change), step 3. Skip its step 2.
7. Check formatting with the tools available. Inspect the full diff and run `git diff --check`.
8. Write the added inputs as a patch against the shared module, in a file outside both checkouts, with a short request the operator can send to its owners.
9. Split the uncommitted edits into the three patches below, saved outside both checkouts. Leave the edits themselves in place. Build and check the patches in a disposable worktree of `<RESOURCES_FOLDER>` at the revision last applied to dev. If you cannot tell which revision that is, use the remote branch that deploys dev and say so.

   | Patch                 | Contains                                                                                                                      |
   | --------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
   | `1-module-copy.patch` | The trimmed module folder and the changed `source` line. No environment passes any of the added inputs                        |
   | `2-dev-sandbox.patch` | The dev values from steps 5 and 6. Applies on top of the first patch                                                          |
   | `3-other-edits.patch` | Every other uncommitted edit, such as earlier environment setting changes. Skip it if there are none. Explain each edit in it |

10. Read the pipeline definitions of both repositories, including the shared templates they use where you can open them. Change nothing. Answer these.
    - In `<RESOURCES_FOLDER>`, which event runs a plan and which runs an apply, for each environment? Does a push to a branch apply to dev without a manual step? Is there a way to get a plan alone, such as a merge request pipeline?
    - Which command deploys a new application image to the service? A command that changes only the image should keep the sandbox settings. One that replaces the whole service definition, such as `gcloud run services replace`, removes them unless its file has them too.
    - Does the application release now running in dev contain `packages/sandbox-cloud-run`? Snapshots that were never pushed are not in it.

Report the files kept and removed, the diff of each kept file against the pinned tag, the full service definition diff, the contents of each patch, the module's owners, the answers from step 10 and anything you could not check. In the table of values per environment, compare against the revision last applied there and mark each value as unchanged or changed. Include `AF_SIGNUP`, `AF_SCM_GITLAB_MODE` and `AF_SANDBOX_ENV`.

**CPU allocation.** If the dev service has CPU throttling on (`cpu_idle = true`), report it as a separate finding. Chat work continues after a response ends and needs CPU always allocated, with or without sandboxes.

**Network.** If the service sends all traffic through a VPC connector and an outbound proxy, a sandbox with network on reaches the same internal ranges. Keep `AF_SANDBOX_CLOUD_RUN_EGRESS` unset in the proposal. If it is approved later, sandboxes need the proxy settings by name in `AF_SANDBOX_ENV` (`HTTP_PROXY,HTTPS_PROXY,NO_PROXY`) and the company certificates in the workspace image.

### Prepare the dev change

Continue only when steps 1 to 5 found no blocker.

1. Propose the build of the workspace image from `deploy/sandbox/Containerfile` in the approved registry. Record the pending image reference as `<WORKSPACE_IMAGE>`. Keep the registry address out of upstream files.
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

### Apply in two steps

For the operator. Get a plan without an apply first. If a push applies to dev by itself, do not push until there is a way to see the plan.

1. Apply `1-module-copy.patch` alone. The plan must show no changes in every environment, dev included. Any change means the copy differs from the shared module or the environment had already drifted. Stop and find out which.
2. Before the second patch, build and push the workspace image and replace `<WORKSPACE_IMAGE>`. Release an application version to dev that contains `packages/sandbox-cloud-run`. An older version does not accept `AF_SANDBOX_PROVIDER=cloud-run` and fails to start.
3. Apply `2-dev-sandbox.patch`. The plan must show one update in place, to the dev service, and nothing added, destroyed or replaced. Only the launch stage, sandbox launcher, sandbox template, CPU allocation and the settings in the patch may change. Every other environment shows no changes.
4. A plan cannot prove that Google accepts the Preview fields or can pull the workspace image. The apply shows that. Afterwards run one more plan and expect no changes. If it wants to undo the launch stage or execution environment, report it before the next apply.

Review `3-other-edits.patch` as a change of its own.

### Operator checks in dev

The operator applies the change and runs the checks under [Verify on the deployment](../cloud-run.md#verify-on-the-deployment). Report each result. Three decide what happens next.

- If the metadata request prints a service account with network on, keep `AF_SANDBOX_CLOUD_RUN_EGRESS` unset in every environment and report it.
- If commands fail because dependency downloads need the network, report which hosts they need. Do not enable network without approval of what the service can reach.
- If the service runs out of memory, report the workspace count and repository involved.

To roll back, restore the previous dev settings and remove the launcher and template from the service definition.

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
3. Ask which services call a known API in both **Default environment** and a saved environment with repositories selected. Confirm Analyst appears in chat activity and the working repository and edit permissions stay unchanged.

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
