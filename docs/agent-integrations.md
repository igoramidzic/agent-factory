# Starting tasks from other systems

## Available today

Use [hosted MCP](../apps/mcp-server/README.md) for a conversational agent. Use the [HTTP contract](../packages/core/src/api-contract.ts) for an application that needs events or follow-ups. Both run through the same catalog, requester identity, quota and queue as the web app. The service starts work asynchronously. The API processes each submission as a private conversation.

The task list and details show **MCP** for tasks submitted through either MCP server and **Automatic** for historical merge request automation. Manual starts, including clicking a suggestion, have no badge. The original `startSource` survives retries and follow-ups. Earlier tasks keep their recorded source. The MCP tools set `via: "mcp"` on creation. This is display metadata that a REST client can also supply. Never rely on it for access control or audit evidence.

### A conversational agent

1. Bind each person's connection to their own factory account. Store the credential in the host's secret store outside the prompt and tool arguments. A shared factory token would make all callers the same task owner.
2. Offer `list_tasks` and `get_task` for questions about work. For a new task, call `list_repos` and ask the human to confirm the exact repository and change. For [GitLab discovery](../apps/mcp-server/README.md#finding-gitlab-projects), show the full namespace and use the returned `gitlab:group/project` selector. Confirm a nondefault base branch explicitly.
3. On approval, save a fresh UUID against the conversation turn before sending `submit_task`. For example, send `{"repo":"PAY/ledger","prompt":"PAY-42 Add tests for negative amounts","request_id":"b534885f-c09e-4cec-8e48-30407892d44b"}`. Retain the returned task ID with the turn. Reuse the UUID on transport retries.
4. Return the task ID and check status with `get_task`. Route questions to the human in the factory at `<web-base>/c/<id>`. Show the MR or branch when available. Only reveal task details in a conversation authorized to see them.

Enforce approval in the host when required. Submitting a chat can run commands, install packages and save a private draft. Use the web app to review a draft and authorize publication.

### Direct REST calls

For an application with a full factory API token, set `AF_API_URL` to the service base including its path prefix, and inject `AF_API_TOKEN` through the application's secret store. The `afm_` credential issued by **Connect an agent** is restricted to MCP. With local auth omit the authorization header.

```sh
curl -fsS "$AF_API_URL/v1/catalog" -H "Authorization: Bearer $AF_API_TOKEN"
curl -fsS "$AF_API_URL/v1/tasks?limit=20" -H "Authorization: Bearer $AF_API_TOKEN"

# Generate once per intentional start. Retain this value for any retry.
request_id=$(node -p 'crypto.randomUUID()')
curl -fsS "$AF_API_URL/v1/tasks" \
  -H "Authorization: Bearer $AF_API_TOKEN" -H 'Content-Type: application/json' \
  -d "{\"repo\":\"PAY/ledger\",\"prompt\":\"PAY-42 Add tests for negative amounts\",\"requestId\":\"$request_id\"}"
```

- A new submission returns 201. Replaying a UUID with the same resolved repository, trimmed prompt and matching chat options returns 200 with the current task. A different payload for that user's UUID returns 409. A missing UUID creates a fresh task. Deleting a task deletes its retry record. This mechanism does not replace a durable webhook ledger.
- Invalid or unauthorized repository choices return 400. A full active-task quota returns 429. Never retry with a new UUID merely because a response was lost.
- `GET /v1/tasks` defaults to the caller's tasks. Pass the URL-encoded `nextCursor` back as `cursor` with the same filters until null. The timestamp-only `before` remains available for older clients. Use one pagination method per request.
- Use `GET /v1/tasks/:id` for a snapshot. The [shared client](../packages/client/src/follow.ts) follows the event stream across disconnects.

For GitLab discovery use `GET /v1/catalog?discover=gitlab&scope=member&search=ledger`. The saved catalog stays in `tlas`. Additional projects appear in `gitlab` with a `repo` selector or a `blocked` reason. Use `scope=all` to include other visible projects. Follow `nextCursor` with `cursor` and the same filters. Pass the chosen selector in `POST /v1/tasks` without a separate `tla`. The service validates the project with GitLab and reuses existing catalog rules. It saves a new selection before queue admission, so a quota rejection can leave it connected.

## Jira Cloud plugin

The [chat plugin](workspace-chat.md#use-jira-in-chat) acts on behalf of the connected person in Jira Cloud. Set `AF_JIRA_PLUGIN_MODE=cloud` on the API for real accounts. See [Terraform configuration](cloud-run.md#jira-plugin-mode) for deployment settings and [Jira demo](#jira-demo) to try the same flow on a shared test board.

1. Apply migrations through [0039](../packages/db/migrations/0039_plugin_actions.sql) and deploy matching API and web versions.
2. Register an [Atlassian OAuth 2.0 authorization code app](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/). Enable the Jira API with [classic scopes](https://developer.atlassian.com/cloud/jira/platform/scopes-for-oauth-2-3LO-and-forge-apps/) `read:jira-user`, `read:jira-work` and `write:jira-work`. The API also requests `offline_access` for rotating refresh tokens. Make the app available to the intended users.
3. Set `AF_JIRA_CLIENT_ID`, `AF_JIRA_CLIENT_SECRET` and `AF_JIRA_REDIRECT_URI` on the API. Use the exact registered callback, including the browser origin and any path prefix, for example `https://app.example.com/boxes/v1/plugins/jira/callback`. Local development can use `http://localhost:5173/v1/plugins/jira/callback` when opening the web app on that origin. Route the callback to the API and exclude its query parameters from proxy logs.
4. If an account has access to multiple eligible sites, set `AF_JIRA_SITE` to the intended HTTPS origin, such as `https://example.atlassian.net`. Without a pin, authorization requires exactly one eligible site.
5. Supply the secret through your deployment's secret manager. Keep a stable `AF_SECRET_KEY` across API instances to encrypt grants outside the database's trust boundary. The default stores the encryption key in the same database. Keep an existing key unchanged. Allow API egress to `auth.atlassian.com` and `api.atlassian.com`. Restart the API after configuration changes.

Check [the API flow](workspace-api.md#plugins) with a test account. Search for an issue you can read and preview a comment. Dismiss it to check the approval boundary without changing the issue. Without OAuth credentials in Cloud mode, the directory stays visible and shows **Setup required**.

## Jira demo

Set `AF_JIRA_PLUGIN_MODE=demo` on the API and restart it. This enables the shared CODI board at `/jira` and connects the [Jira plugin](workspace-chat.md#use-jira-in-chat) to its data without contacting Atlassian. Apply migrations through `0039_plugin_actions` first. Without an explicit mode the local profile selects the demo when the board is enabled and there are no Cloud credentials. The cloud profile defaults to Jira Cloud. The standalone `AF_JIRA_DEMO` flag controls board visibility. Remove an explicit `AF_JIRA_DEMO=false` before choosing demo mode.

Connect in **Settings → Plugins** and ask `@Jira Which issues are assigned to me?` or `@Jira Create a Task in CODI called “Check the help page”.` Confirm writes in chat. New issues start in **New** in the backlog. Follow the returned link to check the result. Demo searches support simple JQL with `AND`, `currentUser()`, issue keys, status, assignee, type, priority, labels and text. The demo has no sprints or issue update timestamps. Plugin comments never trigger the board’s Codi bot. Commands entered directly on the board can start real repository work.

Open `/jira` from the factory navigation. Migration 0018 creates the demo data and maps each existing and new factory user to a board profile with one assigned issue. Sample teammates have no login. Everyone with access shares the project, names, issue text and comments. Keep secrets and private project names out of the demo.

1. Open the backlog to create a New issue, or use **Create** on the board for a Ready issue. Assign it to yourself. Open the issue and click its title or description to edit it. Enter saves the title. Use **Save** or Ctrl/⌘ + Enter for the description. Escape cancels the edit. The status menu works with a keyboard, and cards can be dragged between columns or reordered.
2. Try `@Codi-Integration help` for a reply without creating work. To **queue a real task**, comment `@Codi-Integration implement this in PAY/ledger`, substituting a writable repository from your catalog. You can also put `Repo: PAY/ledger` in the description and comment `@Codi-Integration implement this ticket`. A unique saved repository name, alias or slug works too. Use **Choose repository** to search GitLab even with an empty catalog. Selecting a new project inserts its full path as `Repo: gitlab:group/project`. Sending the command verifies your GitLab access and saves the project to your workspace. Only your command can request a new project. The ticket description can reference saved repositories. When Codi asks for clarification, repeat the command with a qualified repository name. Ordinary comments and board moves never start work.
3. Follow the box from the bot reply. The board refreshes every ten seconds and shows the current task status and merge request link to people who can see that task. Each new command is a separate start. Use the task page for follow-ups or answering questions.

The authenticated commenter must be the assignee. The API re-reads the saved comment and issue, resolves the author's factory account and catalog, and applies queue limits. A Jira start opens a private chat. Publication requires a separate requester action. For GitLab, configure personal sign-in and HTTPS transport on the API and leave the shared `GITLAB_TOKEN` unset.

The API simulates separate webhook and service credentials in memory. It delivers a comment ID through Fastify's in-process HTTP transport, exchanges fake client credentials, and reads the saved event through the demo service. A comment retry with the same nonce reuses the event. Queue admission and the bot receipt commit together. No real Jira traffic or secrets are involved. A live connector still needs site-specific transport, event verification, identity mapping, and durable external delivery and write-back retries.

## Proposed Jira pilot

**Start with an explicit “Start Codi Box” action on an assigned issue in one project.** Keep the assignee in place. Once the pilot is reliable, a transition to In Progress plus a deliberate opt-in can start the same workflow. Avoid triggering on ordinary edits or every new issue. This proposal requires an intake service and Jira configuration.

| Step         | Proposed behavior                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Initiate     | Restrict the [manual Automation trigger](https://support.atlassian.com/cloud-automation/docs/jira-automation-triggers/) to the pilot group. Require a repository choice from an approved list. Bind the site and project to the integration configuration.                                                                                                                                                    |
| Authenticate | For [Automation web requests](https://support.atlassian.com/cloud-automation/docs/jira-automation-actions/), use HTTPS, a hidden rotatable credential and trusted rule editors. For signed [Jira Cloud webhooks](https://developer.atlassian.com/cloud/jira/platform/webhooks/), verify the signature over the original bytes before parsing. Validate the event type and reject untrusted sources.           |
| Authorize    | Re-read the issue. Map the tenant and initiating [account ID](https://support.atlassian.com/cloud-automation/docs/jira-smart-values-users/) to a verified factory identity. Require the initiator to be the assignee in the pilot. Reject missing mappings, stale transitions, restricted issues with a wider factory audience and unauthorized repositories. Recheck the owner's writable catalog and quota. |
| Deduplicate  | Record the site, immutable issue ID and intentional start attempt. Assign one factory UUID to that attempt and reuse it on delivery retries. Reconcile the issue-to-task mapping transactionally. The Cloud webhook identifier can also identify redeliveries. Keep the record through task deletion.                                                                                                         |
| Execute      | Treat the issue key, approved description and acceptance criteria as untrusted input. Restrict the base and repository before enabling starts. Use isolated workspaces with no publisher credentials. Review the saved draft separately before publication.                                                                                                                                                   |
| Write back   | After queueing, post a task link and optionally transition the issue. Later add the MR link. Retry failed updates separately and ignore the integration's own events. Leave completion and reassignment to humans.                                                                                                                                                                                            |

For ticket creation from chat, first confirm the issue type and project-specific required fields. On Cloud, [create the issue](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/), save the returned issue ID and key, then use the same start action. Discover allowed transitions for that issue and submit the chosen transition ID. Avoid hard-coding a workflow status name. Use [delegated OAuth](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/) for human permissions or a narrowly permissioned [service identity](https://support.atlassian.com/user-management/docs/create-oauth-2-0-credential-for-service-accounts) for integration-owned updates where supported.

Open decisions include Cloud versus [Data Center](https://confluence.atlassian.com/adminjiraserver/managing-webhooks-938846912.html), which system owns issue-to-repository mapping, the workflow transition, issue visibility and who can authorize reruns. Verify the edition's authentication and delivery rules before choosing a receiver. The public task API always takes ownership from authentication. A connector must never accept an arbitrary requester ID in its payload.

## Okta and GitLab

**The existing sign-in path supports Okta and a shared GitLab identity.** A company-owned [OAuth application](https://docs.gitlab.com/integration/oauth_provider/) still uses the current user's GitLab authorization in this flow. For bot-authored merge requests and comments, use a dedicated [GitLab service account](https://docs.gitlab.com/user/profile/service_accounts/) with membership in approved groups or projects. A group access token is another option within one group. Start with [Developer](https://docs.gitlab.com/user/permissions/) access, an expiring [`api` token](https://docs.gitlab.com/user/profile/personal_access_tokens/#use-git-over-https), protected target branches and human approvals. Verify branch rules and token rotation with one team before widening access.

- Configure an [Okta SPA with authorization code and PKCE](https://developer.okta.com/docs/guides/implement-grant-type/authcodepkce/main/). Register the public web base URL including the path prefix and trailing slash. Set `AF_AUTH_PROVIDER=token`, `AF_OIDC_ISSUER`, `AF_OIDC_CLIENT_ID` and an explicit `AF_OIDC_ALLOWED_GROUPS` backed by an [ID-token groups claim](https://developer.okta.com/docs/guides/customize-tokens-groups-claim/main/). Disable `AF_GITLAB_SIGNIN` and unset `AF_GITLAB_OAUTH_CLIENT_ID`. Supply the service token as `GITLAB_TOKEN` to the trusted publishing process. See the [configuration example](../.env.example).
- **Limit repository selection before widening the token's access.** When the [API](../apps/api/src/main.ts) has the shared token and OIDC enabled, the [GitLab directory](../apps/api/src/gitlab.ts) allows users to discover and add projects the shared token can see. Okta group admission alone does not enforce repository membership. For a pilot use a narrowly scoped account. For broader rollout restrict both discovery and project addition server-side, audit existing workspaces, enforce explicit catalog membership and recheck the target at publication.
- Review [sandbox isolation](pi-sdk.md#security-boundaries). A process sandbox shares an OS identity with the API. Keep untrusted checkout scripts away from broad write credentials. Require additional target authorization for updates to existing MRs.
- [OIDC sign-in](../apps/api/src/oidc-signin.ts) currently links by email. Before migration reconcile existing GitLab and Okta identities, bind future logins to [issuer and subject](https://openid.net/specs/openid-connect-core-1_0.html#ClaimStability), and cover offboarding and session expiry. Turning off GitLab sign-in leaves existing factory tokens valid until revoked. The catalog's `scm.gitlab` mapping does not change Jira assignment or the identity publishing the MR.

The deployed Jira edition, network path, account mappings, service-account availability and branch protections remain deployment-specific. This design does not enable a Jira trigger or change the configured sign-in provider.
