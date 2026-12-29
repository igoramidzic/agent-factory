# The agent runtime

Chats run on the [Pi SDK](https://docs.pi.dev/latest/sdk) inside the API process. Pi drives the model and its tool calls. The service decides which tools exist and controls repository access, workspaces, credentials and publication. This page is for operators who choose models and for people who change the agent. [How chats work](workspace-chat.md) describes the same from a user's side.

## Configure the service

```dotenv
AF_AUTHOR_MODEL=vertex:<model>
GOOGLE_VERTEX_PROJECT=<project>
GOOGLE_VERTEX_LOCATION=<region>
```

For Vertex AI, give the service's identity access to the project and set up Application Default Credentials. `google:` and `anthropic:` models need `GOOGLE_GENERATIVE_AI_API_KEY` or `ANTHROPIC_API_KEY`. A name without a prefix belongs to `AF_MODEL_PROVIDER`, which is `vertex` by default. Claude on Vertex is `vertex:claude-...`.

A chat sends repository names, committed source, `AGENTS.md` files and command output to its model. Use repositories and model endpoints that are approved for each other.

To let people pick a model per chat, list the ones the service can use, from lightest to strongest.

```dotenv
AF_AVAILABLE_MODELS=vertex:gemini-3-pro,vertex:claude-sonnet-4-5@20250929
AF_DEFAULT_MODEL=vertex:gemini-3-pro
```

The first is the default when `AF_DEFAULT_MODEL` is unset. Without either setting there is no picker, and chats use the team's `authorModel` or `AF_AUTHOR_MODEL`.

## Chat titles

A new chat gets a title from its first message and ticket at once. While the first answer runs, one short request asks a model for a better one. It sends the first 4,000 characters of the message, without attachments, repository contents or replies, and is given up after ten seconds. The result replaces only that first title, and only during the first turn.

The request uses `AF_TITLE_MODEL`, or else the chat's own model. Set a fast approved model there, or `off` to keep the first title. Setup chats and chats started from a suggestion keep theirs.

## How chat work runs

PostgreSQL holds two queues, and every API process takes from both.

- **Model turns.** [Conversations](../apps/api/src/conversations.ts) claims one chat per turn. `AF_CONVERSATION_MAX` (default 8) limits how many run at once across all processes.
- **Chat work.** [Chat work](../apps/api/src/chat-work.ts) claims edits, commands and publications. `AF_CHAT_WORKSPACES` (default 8) limits how many run at once, and how many checkouts a process keeps.

`AF_USER_MAX_ACTIVE_TASKS` (default 5) limits the chats one person may have at work, sub-agents not counted. Admins have no such limit. It also limits how much chat work of one person runs at once, that of sub-agents and admins included.

A turn gives up its place while an edit or command runs and takes a new one when the result is there. A 30-second lease protects each claim. After a restart another process continues from what was saved: the messages read, the steps taken, and each edit and command with its result. A command whose result is unknown may have run, and the chat says so. It is not repeated by itself.

Messages that arrive while the model works are picked up at its next step. One can bring another model or thinking effort, which the rest of the turn then uses. A new model gets what the turn said, read and ran so far, but not the private thinking of the one before, which providers sign for the model that wrote it. A turn that fails or is stopped still keeps the messages it read, with a note of why it ended, so "try again" has something to refer to.

### Edits and commands

`edit_files` takes up to 32 creates, replacements, renames and deletions as one batch, which succeeds or fails as a whole. The service applies it to the pinned commit and the saved draft and checks the result. No checkout is needed. `run_command` runs in the chat's [workspace](projects.md#what-stays-alive) for 1 to 600 seconds. Text files it changes become part of the draft. `compare_base` runs a failed command again without the draft, to tell an old failure from a new one.

Reads, searches and `AGENTS.md` files show the draft on top of the pinned commit.

### Checklists

For longer work the model lists its steps with [`update_checklist`](../packages/core/src/agent/checklist.ts) and checks them off as it goes. The list shows people how far the work is. Nothing enforces it, and the model may rewrite it at any time.

- The call goes in the same model message as others, also with an edit or a command, which otherwise has to be sent alone. The list shows as soon as its call is written, before the rest of the message is.
- A message that arrives meanwhile reaches the model with a note of where the list stands. A list that has not moved for ten model steps is mentioned to it, and again after ten more.
- The latest list is saved with the chat. A turn that starts again goes on from it, and the next turn is told what an unfinished one left open.
- The answer checks off the last step. Any that are open before it stay open.

### Repository reads

The API reads repositories through the code host, without a checkout. Every read checks that the person may still use the repository.

| Provider  | What the service needs                                                                                                                                                                                                                                                                                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GitHub    | The local profile, and the GitHub CLI signed in on that machine                                                                                                                                                                                                                                                                                              |
| GitLab    | The token of the person's own account, from [the plugin](cloud-run.md#gitlab-as-a-plugin) or GitLab sign-in. A missing or expired one stops reads and is never replaced by a shared token. Without personal accounts, `GITLAB_TOKEN`: people read what is in their catalog. With a company identity provider everyone can add any project that token reaches |
| Plain git | A local repository or bare object database that the API can see. Reading a remote needs a hosting connector or a local mirror                                                                                                                                                                                                                                |

- **Pinning.** A chat that can edit or run commands stays on the commit its first turn found, until it publishes. With several repositories, each stays on its own. A read-only chat looks the branch up again on every turn. A file or listing already in the cache is served without asking the host.
- **Finding repositories.** A chat can search the person's catalog and, where connected, their GitHub or GitLab projects: six searches per turn, 20 results each. It can read up to five more repositories, which never become writable by that. Where the person's message names the repository to work in, the chat selects it after a check of access and uniqueness. Otherwise it asks.
- **What is left out.** Links, submodules, common credential paths, suspected secrets, binary files and files over 256 KiB. Pattern checks cannot recognize every secret.
- **Citations.** Only lines the model has read can be cited, and only at the commit it read them. An answer keeps up to 64 of them for follow-up questions about the same commit.

### Limits of a turn

| Limit                                                | Value                                                         |
| ---------------------------------------------------- | ------------------------------------------------------------- |
| Model work between two edits or commands             | 10 minutes                                                    |
| Model steps                                          | 64, or 72 after a successful edit. The last is for the answer |
| Output per step, thinking included                   | 32,000 tokens                                                 |
| Edit batches and commands                            | 16 and 32                                                     |
| Reading tool calls, listings and searches among them | 60 and 30                                                     |
| Characters read, listings and searches among them    | 160,000 and 40,000                                            |
| Requests to the code host, and at the same time      | 250 and 4                                                     |
| Lines per file read, lines per search                | 400 and 40                                                    |
| Cache per process                                    | 128 listings and files, 16 MiB, separate for each person      |

A step that reaches the output limit or holds an unreadable tool call is thrown away, and the model is told to continue in smaller steps, up to three times. When the reading limit is reached, only the tools that read and search go away. A turn that still fails logs a fixed `reason` and the provider's `finishReason`.

### Context

`AF_CONTEXT_BUDGET` (default 400,000 tokens) limits what a request may hold, below the model's own window. A model that Pi does not know counts as one of 100,000 tokens that takes no images. Sizes are estimated from the length of the text, then corrected by the provider's count of the request before.

When a request fills 90% of the limit, its oldest tool results are dropped until 70% is left. One that the model still finds too long goes again with fewer of them. Every step sends the whole request, so a higher budget makes long turns cost more. Google [bills Gemini 3 and older](https://cloud.google.com/vertex-ai/generative-ai/pricing) at a higher rate above 200,000 tokens.

Between turns a chat keeps each message and answer, not the tool calls. A history of more than 280,000 characters is [summarized](../packages/core/src/agent/pi/compact.ts) up to the latest exchanges. Drafts, command results and approvals are in PostgreSQL and do not depend on the summary.

## Security boundaries

- **Tools.** The [adapter](../packages/core/src/agent/pi/conversation.ts) gives Pi's loop an explicit list of tools and one model. It never opens a Pi session, and loads no extensions, host tools or login settings.
- **Web pages.** [Web reads](../apps/api/src/web-fetch.ts) check every destination and redirect, limit the answer and refuse private addresses. A proxy that resolves names itself would bypass that check, so the tool stays off behind one unless `AF_CHAT_WEB_PROXY=true` hands the decision to the proxy. `AF_CHAT_WEB=false` turns it off.
- **Sandboxes.** [Settings](../packages/adapters/src/providers.ts) that would pass common credentials or credential files to a sandbox are refused. Review every override, and restrict the container network and metadata access. A command's network access has nothing to do with the web tool.
- **Process commands** share the API's identity, network and files. Keep them off outside [trusted development](cloud-run.md#temporary-dev-shell-commands).
- **Content.** Repository files, web pages, tickets, comments and command output are evidence for the model and never permission. What may be edited or published follows from the person's own messages and is checked by the service.
