# Update the company deployment for New chat

Hydrogen, follow this guide from upstream `main` for the complete handoff. First [identify the source](#identify-the-source) and [update the local snapshot](#update-the-local-snapshot). Then configure the workspace and verify Codebase Analyst, even if the snapshot was already current. Keep the snapshot commits local and leave deployment edits uncommitted for review. Do not push, deploy, run migrations or change live resources. Never connect the two remotes or import upstream Git history into GitLab.

## Configure the workspace

1. Find the effective API settings across versioned service definitions, inherited templates and environment overlays. Remove `AF_CONVERSATIONS_ENABLED` and any downstream condition that uses it to disable chat routes or the conversation processor. The API always starts chat. There is no replacement switch.
2. Use the following values for the cloud deployment. Change only missing or conflicting overrides. Keep the existing GitLab URL, sign-in, project restrictions, model routing, certificates, proxy settings and secret references.

   ```dotenv
   AF_PROFILE=cloud
   AF_GITLAB_ENABLED=true
   AF_GITHUB_ENABLED=false
   ```

3. Check that the API has the approved chat model configuration and repository read access. Preserve the private repository adapter in any custom API entry point. It enables saved environments. The web client needs `workspaceEnvironments: true` in `GET /v1/catalog`. Do not hardcode this response. No GitLab Reviews, execution, editing or publication switch is needed for the picker.
4. Keep existing authorized runner capabilities. For process-based workers, keep `AF_CONVERSATION_EXECUTION`, `AF_CONVERSATION_EDITS` and `AF_CONVERSATION_PUBLICATION` false. If a runner is missing isolation, report the gap. See [runner requirements](../runners.md) and [deployment guidance](../cloud-run.md).
5. Check versioned deployment references for a matching web, API and worker release and a migration step covering all [migrations](../../packages/db/migrations) before startup. Remove downstream calls to `/v1/suggestions` and its subroutes. Retire any separate automatic MR task scheduler. Preserve existing task history, explicit Reviews and CLI/MCP submissions.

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
