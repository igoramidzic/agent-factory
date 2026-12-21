# Update the company deployment for New chat

Hydrogen, follow this guide from upstream `main` for the complete handoff. First [identify the source](#identify-the-source) and [update the local snapshot](#update-the-local-snapshot). For dev editing or shell commands, go straight from the snapshot to [Restore GitLab editing in dev](#restore-gitlab-editing-in-dev) and stop after that section. For a full update, configure the workspace and verify Codebase Analyst, even if the snapshot was already current. Keep the snapshot commits local and leave deployment edits uncommitted for review. Do not push, deploy, run migrations or change live resources. Never connect the two remotes or import upstream Git history into GitLab.

## Configure the workspace

1. Find the effective API settings across versioned service definitions, inherited templates and environment overlays. Remove `AF_CONVERSATIONS_ENABLED` and any downstream condition that uses it to disable chat routes or the conversation processor. The API always starts chat. There is no replacement switch.
2. Use the following values for the cloud deployment. Change only missing or conflicting overrides. Keep the existing GitLab URL, sign-in, project restrictions, model routing, certificates, proxy settings and secret references.

   ```dotenv
   AF_PROFILE=cloud
   AF_GITLAB_ENABLED=true
   AF_GITHUB_ENABLED=false
   ```

3. Check that the API has the approved chat model configuration and repository read access. Preserve the private repository adapter in any custom API entry point. It enables saved environments. The web client needs `workspaceEnvironments: true` in `GET /v1/catalog`. Do not hardcode this response. No GitLab Reviews, execution, editing or publication switch is needed for the picker.
4. For existing one-shot Cloud Run jobs in dev, follow [Restore GitLab editing in dev](#restore-gitlab-editing-in-dev). A process worker running beside the API must keep draft mode, editing, execution and publication off. Leave other authorized isolated runners unchanged.
5. Check versioned deployment references for a matching web, API and worker release and a migration step covering all [migrations](../../packages/db/migrations) before startup. Remove downstream calls to `/v1/suggestions` and its subroutes. Retire any separate automatic MR task scheduler. Preserve existing task history, explicit Reviews and CLI/MCP submissions.

## Restore GitLab editing in dev

Hydrogen, first [identify the source](#identify-the-source) and [update the local snapshot](#update-the-local-snapshot) if you haven't already. Confirm the snapshot contains `AF_GITLAB_DRAFTS_ONLY` in [the runtime configuration](../../packages/core/src/config.ts). Older releases require command execution for editing. Prepare a **dev-only configuration diff for review** in the resources repository. Leave it uncommitted. Do not push, deploy, apply Terraform, change live resources or open a test MR.

### Trace the existing service and job

Find the Boxes service and runner job definitions, their image references, shared environment maps and dev overrides. Check `codi_boxes.tf`, `environments/dev/vars.tfvars` and the runner release pipeline where present. Verify the effective values below after inheritance. Keep the web, API, dispatcher and runner on the same source revision.

| Component          | Required settings                                                                             | Preserve                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| API and dispatcher | `AF_WORKER_MODE=dispatch`, `AF_RUNNER=cloud-run-job`                                          | Existing `AF_RUNNER_CLOUD_RUN_JOB` and invocation identity                                                |
| Existing job       | `AF_START_ROLES=runner` sets `AF_WORKER_MODE=once` in [the launcher](../../scripts/start.mjs) | Authenticated storage connection, including `AF_STORE_URL` when used, and GitLab API and HTTPS Git access |

When the job uses `AF_STORE_URL`, verify that it includes the service path prefix, the service has `AF_RUNNER_API=true` and the configured runner identity is accepted. For direct database access, verify both components use the same database and schema. Keep the normal migration step.

Reuse the existing job, network, certificates, secrets and database. No new infrastructure or feature-specific migration is needed. Each job exits after one claim. Legacy background tasks can still run repository code with the worker identity. Preserve their trust restrictions. If the service runs tasks itself, personal sign-in is missing or the job cannot reach GitLab or storage, leave the feature off and report the gap.

### Prepare the dev settings

Change only missing or conflicting settings on **both the service and the job**. Keep the same approved HTTPS `AF_SCM_GITLAB_URL`, project restrictions and secret references. Scope overrides to dev so other environments keep their current values.

```dotenv
AF_PROFILE=cloud
AF_AUTH_PROVIDER=token
AF_GITLAB_ENABLED=true
AF_GITLAB_SIGNIN=true
AF_GITHUB_ENABLED=false
AF_SANDBOX_PROVIDER=process
AF_GITLAB_DRAFTS_ONLY=true
AF_CONVERSATION_EDITS=true
AF_CONVERSATION_EXECUTION=false
AF_CONVERSATION_PUBLICATION=false
```

Prepare the MR change as a separate second step. Verify the signed-in user can write to the chosen project, `AF_SCM_GIT_AUTHOR_NAME` and `AF_SCM_GIT_AUTHOR_EMAIL` are configured, and `AF_SCM_GITLAB_GIT_URL_TEMPLATE` is unset. Check how write mode affects legacy tasks. If write access is approved, use `AF_SCM_GITLAB_MODE=read-write` and `AF_CONVERSATION_PUBLICATION=true` on both components. Otherwise leave publication off and report the missing prerequisite. Do not expand permissions or add a shared GitLab token.

Run `git diff --check` and, for Terraform changes, `terraform fmt -check` on the changed files and `terraform validate` in the initialized module where available. Report the upstream SHA, changed files, effective flags for each component, any blocked checks and the following rollout steps. Omit secret values. Leave live checks to the authorized operator.

### Enable shell commands in dev

Keep the editing configuration above as the fallback. Verify the upstream snapshot supports `gitlab:readable` in [the command policy](../../packages/core/src/ports/execution.ts). **Apply the same overrides to the dev API/dispatcher and existing one-shot runner job.** The job uses the requester's personal GitLab token to check the pinned commit before it runs a command. No per-project list or new infrastructure is needed.

```dotenv
AF_DEPLOYMENT_ENV=dev
AF_DEV_PROCESS_COMMAND_REPOS=gitlab:readable
AF_SIGNUP=allowlist
AF_GITLAB_DRAFTS_ONLY=false
AF_CONVERSATION_EXECUTION=true
AF_CONVERSATION_EDITS=true
```

**Trust boundary.** This includes read-only, public and internal GitLab repositories on the configured instance, even when the user cannot push. A command, setup script or dependency can use the job's filesystem, network and service identity, including access through the metadata server. Review who can sign in and what the job can reach. Keep production data and credentials out of reach. Use only trusted code. For a narrower rollout, replace `gitlab:readable` with comma-separated exact project paths such as `team/app,team/api`. That mode still excludes read-only repositories. Leave commands off if the job's access cannot be shared safely.

1. Derive `AF_DEPLOYMENT_ENV` from the deployment environment. Set `AF_DEV_PROCESS_COMMAND_REPOS` in the dev overlay only. Check that all non-dev maps omit it. Keep personal GitLab sign-in and the default HTTPS Git remote. Leave `GITLAB_TOKEN` and `AF_RUNNER_TOKEN` unset on both sides.
2. Use the existing service's `AF_RUNNER_API=true` and the job's HTTPS `AF_STORE_URL` with the service path prefix. Check the runner's identity against the service's `AF_RUNNER_SERVICE_ACCOUNT` or its configured default. Keep database access and service secrets on the API. If the job uses the database directly, prepare the switch to the authenticated API as part of the dev diff. Do not create another job or grant additional access.
3. The job needs [Cloud Run's job variables](https://docs.cloud.google.com/run/docs/container-contract#env-vars), workload identity and its existing tools. Never supply synthetic job variables. Remove database configuration, static credentials and sandbox file or environment overrides from the proposed job settings. If a proxy, certificate or model dependency needs a conflicting setting, report it before rollout. Follow [the dev job checklist](../cloud-run.md#temporary-dev-shell-commands).
4. Keep publication under the separate approval above. Provide the diff, validation results and operator steps for review. Leave deployment to the operator.

**Production requirement.** Never promote the dev exception. Keep shell access off until an approved isolated provider is available. For Cloud Run, remove `AF_DEV_PROCESS_COMMAND_REPOS` and follow the [sandbox template pilot](../saved-environments.md#cloud-run-jobs-pilot), including isolation and dependency checks. Recheck Google's launch stage and company approval. If the pilot cannot be approved, keep editing and authorized MRs with GitLab CI.

### Operator rollout and rollback

1. Pause intake and drain pending work and warm reservations. Roll out matching images with draft mode, edits, execution and publication disabled. Enable the private edit settings above on the job first, then the service. Resume intake.
2. In dev, check the signed-in `GET /v1/catalog` response for `editingAvailable: true` and no `executionAvailable` field. Start a new saved-environment chat with one writable GitLab project. Ask for a small README edit, then a second edit. **Changes** should retain both edits with `chat.edit: true` and `chat.execute: false`. Verify a command request runs nothing and GitLab has no new branch.
3. For dev commands, pause and drain again. Deploy the dev overrides to the job then the service and resume. Verify `executionAvailable: true`, `devProcessCommands: true` and `devReadableGitLab: true` in the catalog. Select a trusted project in chat and request `node --version` and a check that reads the edited README. Verify output, exit status, one job per command and an unchanged draft.
   - Select a read-only project in a new chat. Expect `chat.execute: true`, `chat.edit: false` and no MR action. Shell writes disappear when the job exits. Only the edit tool can save changes on writable projects.
   - Verify a user without repository read access cannot run a command. An **Offline only** environment must show `chat.execute: false`.
   - To revert just shell access, drain work and remove `AF_DEV_PROCESS_COMMAND_REPOS` on both components while restoring `AF_GITLAB_DRAFTS_ONLY=true` and `AF_CONVERSATION_EXECUTION=false`.
4. After the edit check and write approval, enable publication on the job first, then the service. Check `publicationAvailable: true` and `draft.publishable: true`. Review the diff and target first. Select **Create MR** only for an authorized change. Expect one branch and one ready MR linked in Changes without a second confirmation. Check GitLab CI separately.
5. To roll back completely, first revert shell access if enabled. Pause intake, reconcile any uncertain GitLab writes and drain work. Disable publication on the service first, then the job. Turn off edits and draft mode together on both, keep execution disabled and resume intake. Existing drafts remain in the database. See [GitLab draft jobs](../cloud-run.md#gitlab-draft-jobs).

## Optional Jira plugin

Include migrations through `0039_plugin_actions` in the deployment plan. Wire [the Terraform switch](../cloud-run.md#jira-plugin-mode) into the API service in the resources repository. Use `jira_plugin_mode = "demo"` only in an isolated test deployment. Connect the shared CODI board under **Settings → Plugins** and verify a confirmed comment on `CODI-101` through its issue link. Direct board commands can queue real tasks.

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

Use the full company commit hash from the first command for `<LAST_SNAPSHOT>`. If the baseline is missing or ambiguous, stop and report the blocker. If the recorded source revision matches the upstream SHA or its unambiguous short form, skip the import.

Otherwise, create a new local snapshot in a disposable Git worktree outside both checkouts. Use the last snapshot as its parent so Git can merge company edits separately.

1. Run `git worktree add --detach <NEW_WORKTREE> <LAST_SNAPSHOT>` from the company repository. In that new worktree only, replace the tracked tree with the contents of `git -C <UPSTREAM_FOLDER> archive HEAD`. Preserve the baseline company `.gitlab-ci.yml` and exclude upstream CI replacements. Stop on any extraction error.
2. Stage the snapshot in the disposable worktree. Verify it matches the archive except for company CI and contains no local files or credentials. Commit with the subject `Upstream snapshot: agent-factory <SOURCE_COMMIT>` using the full upstream SHA. Use an empty commit if the revision changed but its imported files are identical. Record the resulting local commit as `<NEW_SNAPSHOT>`.
3. In the disposable worktree, detach at `igor-dev` and run `git merge --no-edit <NEW_SNAPSHOT>`. On conflict, abort the merge and report the affected components. Never overwrite company edits. Verify company CI, branding, certificates, mirrors and authentication remain intact.
4. Record the disposable worktree’s HEAD as `<MERGE_RESULT>`. From the original clean company checkout, fast-forward `igor-dev` to the verified merge result with `git merge --ff-only <MERGE_RESULT>`. Verify the latest snapshot subject on `igor-dev` records the expected upstream SHA. Remove the clean disposable worktree with `git worktree remove <NEW_WORKTREE>`.
