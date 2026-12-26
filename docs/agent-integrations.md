# Starting chats from other systems

A chat can start outside the web app, through MCP or the HTTP API. Both use the same catalog, account, limits and queue as the web app, and the chat belongs to the account that sent the request. Work starts in the background.

Starting a chat can run commands and install packages. A prompt that asks for a push or a pull request also starts that, wherever the operator left `AF_CHAT_AUTO_PUBLISH` on. Leave such a request out of the prompt when a person should review the draft first.

## Another agent, through MCP

[The MCP server](../apps/mcp-server/README.md) has four tools for listing repositories and chats and for starting one. To build an agent on it:

1. Connect each person with their own token, kept in the host's secret store and out of prompts. With one shared token, every chat belongs to the same person.
2. Before a start, call `list_repos` and have the person confirm the exact repository and the change. For a GitLab project outside the catalog, show its full path and pass the returned `gitlab:group/project`.
3. Create a UUID, keep it with that confirmation, and send it as `request_id`. Use the same one when a call has to be repeated: it returns the chat that already exists.
4. Read the status with `get_task`. The answer and the changes are in the web app at `<web-base>/c/<id>`.

A chat's details in the web app show **MCP** when the client started it with `via: "mcp"`. Any client can send that, so treat it as a label only.

## HTTP

Use a full API token (`af_...`), not the `afm_` token from **Connect an agent**, which works for MCP only. With local auth, leave the header out. The [contract](../packages/core/src/api-contract.ts) defines every field, and [the API page](workspace-api.md) explains chats, events and drafts.

```sh
curl -fsS "$AF_API_URL/v1/catalog" -H "Authorization: Bearer $AF_API_TOKEN"

# One UUID per intended start. Keep it for any retry.
request_id=$(node -p 'crypto.randomUUID()')
curl -fsS "$AF_API_URL/v1/tasks" \
  -H "Authorization: Bearer $AF_API_TOKEN" -H 'Content-Type: application/json' \
  -d "{\"repo\":\"PAY/ledger\",\"prompt\":\"PAY-42 Add tests for negative amounts\",\"requestId\":\"$request_id\"}"
```

- **Starting.** A new chat returns 201. The same UUID with the same request returns 200 and the existing chat, and with another request 409. A repository you may not use returns 400, and a full limit on active chats 429. A lost response is no reason for a new UUID. Deleting a chat deletes its retry record.
- **Following.** `GET /v1/tasks/:id` returns the current state. [The shared client](../packages/client/src/follow.ts) follows the event stream across disconnects.
- **Listing.** `GET /v1/tasks` returns your own chats, newest first. Pass `nextCursor` back as `cursor`, URL-encoded and with the same filters, until it is null.
- **Finding GitLab projects.** `GET /v1/catalog?discover=gitlab&scope=member&search=ledger` returns projects outside the catalog in `gitlab`, each with a `repo` to submit or a reason why it is `blocked`. `scope=all` includes every project you can see. The service checks the project again when you submit it, and saves it to your workspace.

## Jira Cloud plugin

The [chat plugin](workspace-chat.md#use-jira-in-chat) reads and changes Jira Cloud as the person who connected it. `AF_JIRA_PLUGIN_MODE=cloud` selects it and is the default on a deployment. For Terraform, see [Jira plugin mode](cloud-run.md#jira-plugin-mode).

1. Register an [Atlassian OAuth 2.0 (3LO) app](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/). Enable the Jira API with the [classic scopes](https://developer.atlassian.com/cloud/jira/platform/scopes-for-oauth-2-3LO-and-forge-apps/) `read:jira-user`, `read:jira-work` and `write:jira-work`. The API also asks for `offline_access`, to renew a sign-in. Make the app available to the people who will use it.
2. Set `AF_JIRA_CLIENT_ID`, `AF_JIRA_CLIENT_SECRET` and `AF_JIRA_REDIRECT_URI` on the API. The redirect is the exact registered callback with the browser's origin and any path prefix, such as `https://app.example.com/boxes/v1/plugins/jira/callback`. For local development it can be `http://localhost:5173/v1/plugins/jira/callback`. Keep its query parameters out of proxy logs.
3. Set `AF_JIRA_SITE`, such as `https://example.atlassian.net`, when an account can reach more than one site. Without it, connecting requires exactly one.
4. Keep `AF_SECRET_KEY` stable across API instances. It encrypts the sign-ins. Allow the API to reach `auth.atlassian.com` and `api.atlassian.com`, and restart it.

To check the setup, connect a test account, search for an issue you can read, and have the chat propose a comment. Nothing is written until you confirm it. Without credentials, **Settings → Plugins** shows **Setup required**.

## Jira demo

`AF_JIRA_PLUGIN_MODE=demo` connects the plugin to a sample board at `/jira` instead, without contacting Atlassian. The local profile does this by default when there are no Jira Cloud credentials. Everyone with access shares the board, its names, texts and comments, so keep secrets and private project names out of it. `AF_JIRA_DEMO=false` hides the board and cannot be combined with demo mode.

**In a chat.** Connect in **Settings → Plugins** and ask `@Jira Which issues are assigned to me?` or `@Jira Create a Task in CODI called “Check the help page”`. New issues land in the backlog. Search understands simple JQL: `AND`, `currentUser()`, issue keys, status, assignee, type, priority, labels and text.

**On the board.** Open `/jira`, or choose **Go to Jira** in the command palette. Each person has a board profile with one assigned issue. Create, edit, drag and assign issues as in Jira.

A comment on the board can start **a real chat**. Assign an issue to yourself and comment `@Codi-Integration implement this in PAY/ledger`, with a writable repository from your catalog. **Choose repository** inserts one, and also finds GitLab projects you have not saved. The repository can stand in the ticket's description instead, as `Repo: PAY/ledger`. `@Codi-Integration help` only answers. Other comments and moving cards start nothing.

- Only the issue's assignee can start a chat. The API reads the saved comment and issue again and applies that person's catalog and limits.
- The bot replies with a link to the chat, and the card shows its status and merge request to the person who started it. Each command starts a new chat. Follow up in the chat itself.
- For GitLab repositories, the person needs personal GitLab sign-in, HTTPS transport, and a deployment without a shared `GITLAB_TOKEN`.
