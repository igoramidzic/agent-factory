# Update the company deployment for New chat

Hydrogen, update the local company snapshot as described below, then edit the company deployment configuration. Keep all changes local for review. Do not push, deploy, run migrations or change live resources. Never connect the two remotes or import upstream Git history into GitLab.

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
6. For deployments with an approved [Codebase Analyst](../cloud-run.md#codebase-analyst) connection, preserve personal GitLab sign-in. Check the migration step includes `0037_analyst_sessions` for all deployments. Set the API's `AF_CODEBASE_ANALYST_URL` from the environment-specific upstream service base, `AF_CODEBASE_ANALYST_OIDC_ISSUER` and `AF_CODEBASE_ANALYST_OIDC_CLIENT_ID` from the approved SPA registration, and a stable `AF_CODEBASE_ANALYST_SECRET_KEY` reference unless an explicit `AF_SECRET_KEY` already exists. Leave primary login settings unchanged. Keep the integration disabled where registration or approval is missing.
7. For a shared HTTPS origin with an existing approved Okta SPA, reuse its issuer and client ID and set `AF_CODEBASE_ANALYST_ROOT_REDIRECT_URI` to its exact registered root URL per deployment. Preserve the web base path. Verify that opening Boxes with an active root session connects silently without a popup. With silent sign-in blocked, check that Account offers Connect Codebase Analyst and the popup can finish the connection. A denied request must leave the GitLab session intact. For a dedicated Boxes registration instead, omit this setting and check the exact public base callback with trailing slash.
8. Check ingress for the authenticated GET and POST routes under `/v1/me/codebase-analyst`. Compare the approved upstream's token requirements, repository access controls and SSE event format with the linked contract. Report any missing configuration, unsupported event shapes or external registration requirements without including private values.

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
