# Migrating from workers and runners

The API now runs chat turns, commands, private edits and publication. `pnpm start` and the root container start one API process. The service can serve the compiled web app. Use [local setup](local.md) or [the deployment guide](cloud-run.md) for a new installation.

## Upgrade a running factory

1. Pause intake, finish or cancel outstanding background tasks and drain pending edits and commands. Reconcile uncertain pushes or request creations against the code host. Preserve PostgreSQL and the existing task history.
2. Stop the previous queue readers and scheduler. Retire separate worker, dispatcher and one-shot runner startup, job overrides, runner API credentials, grants and storage after verifying they have no other users. Remove `AF_START_ROLES` or set it to `api`. The service rejects the former worker and runner roles.
3. Apply all [migrations](../packages/db/migrations) and deploy matching versions of the API, web app and clients. The CLI, MCP, Jira demo and `POST /v1/tasks` submit private coding conversations. Keep the previous deployment and its configuration together for rollback.
4. Start from the [current configuration example](../.env.example). Remove settings listed in [the retired settings list](../packages/core/src/config.ts). The service refuses obsolete conversation execution, editing, publication, dependency, GitLab draft and separate review feature flags. Remove any `cloud-run` sandbox provider setting.
5. Give the API model access, Git and repository access. Set `AF_SCM_GIT_MODE` and `AF_SCM_GITLAB_MODE` explicitly to `read-only` where pushes are unapproved. Review the effect of `AF_GITLAB_REVIEWS` on personal CI excerpts, discussion actions and fixes.
6. Set `AF_CHAT_SHELL=false` where commands are unapproved. The `docker` provider enables networked commands by default. `process` defaults to no commands and permits them [only in trusted development](cloud-run.md#temporary-dev-shell-commands). Saved dependency settings no longer control networking. Control public page requests separately with `AF_CHAT_WEB`.
7. Test a question and a private edit on a disposable project. Check the catalog capabilities and rendered draft. If commands are enabled, verify a second command reuses the checkout and a new checkout restores the saved edit. Test publication only on an authorized fixture. Verify the remote branch and CI results separately.

For rollback, pause intake again and reconcile outstanding writes. Restore the previous compatible services and settings together. Verify compatibility with saved conversations before allowing older clients or queue readers to process current data.

## Task titles during startup

The API saves a title from the prompt and ticket as soon as it queues a new request. In parallel, it asks for a shorter title using the opening chat model. This adds one tool-free request with up to the first 4,000 characters of the opening prompt and a ten-second timeout. The request excludes attachments, repository contents and replies. The live task feed updates the list and detail page.

For general and repository chats, the title can arrive after the first answer. It replaces only the original placeholder, before a follow-up or archive. Environment setup, preparation and linked multi-repository edits keep their fixed labels.

Set `AF_TITLE_MODEL` on the **service** to a fast approved model, for example `vertex:<model>`. Configure its provider there too. Vertex uses `GOOGLE_VERTEX_PROJECT`, `GOOGLE_VERTEX_LOCATION` and the service identity.

Set `AF_TITLE_MODEL=off` to skip the model request. Older local configurations may already contain this setting. Remove it and restart the API to use the default. If generation is off, unavailable or fails, the prompt title stays in place.

## How chat work runs

[Conversation inference](../apps/api/src/conversations.ts) and [chat work](../apps/api/src/chat-work.ts) use distinct PostgreSQL claims in the service. Queue notifications reduce latency. A turn yields its model slot while awaiting an edit or command. A lease protects each claim. After interruption the service can resume from persisted receipts. An uncertain command may already have run, so inspect its effects before retrying.

`AF_CONVERSATION_MAX` limits concurrent model turns. `AF_CHAT_WORKSPACES` limits active chat work and the service's retained checkouts. `AF_USER_MAX_ACTIVE_TASKS` bounds per-user work. Size the service for installed dependencies and build output as well as active commands. See [workspace lifetime](saved-environments.md#what-stays-alive).

## Publishing private drafts

The service prepares a commit from a validated saved draft, checks host identity and expected branch heads, and records chat checks for that revision. A preview does not launch a test suite or reviewer. Check the repository's CI after pushing. The requester can authorize GitHub or GitLab creation directly. Plain Git requires preview and confirmation.

If a write outcome is unknown, use the [publication recovery flow](workspace-api.md#publish-a-private-draft) to inspect the remote before any further write. Preserve the original request IDs and approval and check the account, branch and expected commit.
