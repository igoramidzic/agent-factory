# Chat API

For people who build a client. The web app, the CLI and the macOS app all use this API. The [contract](../packages/core/src/api-contract.ts) defines every request, response and event, so this page says what they mean and when a call is refused.

In TypeScript, use `@af/client`, or `@af/client/browser` in a page. It checks what comes back and exports the types. `createClient` has a method for each route, except that signing in and out, usage and the Codebase Analyst connection are in `createAccountClient`. For other languages, [the HTTP examples](agent-integrations.md#http) show the first calls. Reviews have [a page of their own](gitlab-reviews.md#for-client-authors).

```ts
import { createClient } from "@af/client";

const client = createClient({ baseUrl, token });
const chat = await client.createConversation({
  requestId: crypto.randomUUID(), // keep it to repeat this request
  tla: "API",
  repo: "ledger",
  prompt: "Where is authentication handled?",
});
for await (const { type, payload } of client.streamEvents(chat.id)) {
  if (type === "task.completed") console.log(payload.summary);
  // The stream stays open for the next turn.
  if (["task.completed", "task.failed", "task.cancelled"].includes(type)) break;
}
await client.sendMessage(chat.id, {
  requestId: crypto.randomUUID(),
  text: "Add a test for an expired token.",
});
```

## Rules for every call

- **Address.** Routes are under `/v1` and take `Authorization: Bearer <token>`. With local auth there is no token.
- **Privacy.** People reach only their own chats, projects, memories and skills. Someone else's answer 404 like a missing one, also to admins. The one exception is a [shared copy](#share-documents-and-reopen-files).
- **Repeating a request.** Send a new UUID as `requestId` and keep it. The same ID with the same body returns the first result. With another body it is a 409.
- **Features.** `GET /catalog` says what this deployment offers, such as `editingAvailable`, `executionAvailable`, `publicationAvailable`, `projects`, `projectSuggestions`, `subagents`, `imageModels`, `taskModels` and `transcription`. A chat's detail has its own `chat.edit` and `chat.execute`. An absent field means no.
- **Versions.** Ignore fields, events and tools you do not know. Text in answers, titles, tool summaries and command output is written by models and strangers: show it as plain text or sanitized Markdown.

Errors are `{ "error": { "code", "message" } }`. The message is written for people.

| Status  | Meaning                                                                                                                    |
| ------- | -------------------------------------------------------------------------------------------------------------------------- |
| 400     | The body is invalid, has an unknown field, or names a model or repository that is not offered                              |
| 401     | The token is missing, expired or revoked                                                                                   |
| 403     | No access to the repository, or its provider is turned off                                                                 |
| 404     | Not there, not yours, or not offered by this deployment                                                                    |
| 409     | Not now: the chat is busy, something changed since you read it, or the request ID was used for another body. Read it again |
| 422     | An attachment cannot be used, a GitLab project has no branch yet, or a job log has no safe excerpt                         |
| 429     | Too many chats in progress (`too_many_tasks`), or too many requests                                                        |
| 502/503 | The code host or a plugin does not answer or is not set up                                                                 |

## Routes

All of them are the caller's own, newest first unless it says otherwise.

| Route under `/v1`                                        | Client method                                 | Use                                                                                    |
| -------------------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------- |
| **Chats**                                                |                                               |                                                                                        |
| POST `/conversations`                                    | `createConversation`                          | [Start a chat](#start-a-chat)                                                          |
| POST `/tasks`                                            | `createTask`                                  | The same for simple callers: a prompt and a repository                                 |
| GET `/tasks`                                             | `listTasks`                                   | The list. `status`, `search`, `archived`, `limit`, `cursor`, `includeActive`           |
| GET `/chat-search`                                       | `searchChats`                                 | Your chats with a text in the title, a message or an answer, best matches first        |
| GET `/tasks/stream`                                      | `streamTaskUpdates`                           | Live updates of the list. Read the list again on each `sync`                           |
| GET, DELETE `/tasks/:id`                                 | `getTask`, `deleteTask`                       | One chat. Delete removes all of its history. 409 while it works                        |
| POST `/tasks/:id/messages`                               | `sendMessage`                                 | [Send, steer or queue](#messages)                                                      |
| POST `/tasks/:id/messages/queue`                         | `actOnQueuedMessage`                          | Edit, remove or send a queued message now                                              |
| GET `/tasks/:id/messages/:seq/files`                     | `messageFiles`                                | The files sent with a message                                                          |
| POST `/tasks/:id/cancel`                                 | `cancel`                                      | Stop the turn, the command or the publication                                          |
| POST `/tasks/:id/archive`                                | `setArchived`                                 | Put it away or bring it back. A new message also brings it back                        |
| POST `/tasks/:id/title`                                  | `renameTask`                                  | Rename it                                                                              |
| GET `/tasks/:id/events`                                  | `listEvents`                                  | [Events](#events), oldest first, after a sequence number                               |
| GET `/tasks/:id/events/stream`                           | `streamEvents`                                | The same as server-sent events                                                         |
| GET `/tasks/:id/source`                                  | `taskSource`                                  | The lines behind a citation of an answer or a diagram                                  |
| GET, POST `/tasks/:id/side-chats`                        | `sideChats`, `askSideChat`                    | [Side chats](#side-chats)                                                              |
| GET `/tasks/:id/documents`                               | `documents`                                   | [Documents](#share-documents-and-reopen-files), oldest first                           |
| GET `/tasks/:id/documents/:documentId`                   | `document`                                    | One document, at a version or the latest                                               |
| GET `/artifacts`, `/artifacts/:id`                       | `artifacts`, `artifact`                       | Documents of all your chats, latest first. `kind`, `search`, `limit`, `cursor`         |
| GET, PUT, DELETE `/tasks/:id/share`                      | `chatShare`, `shareChat`, `stopSharingChat`   | [Sharing](#share-documents-and-reopen-files)                                           |
| GET, PUT `/tasks/:id/feedback`                           | `chatFeedback`, `saveFeedback`                | [Feedback](#feedback)                                                                  |
| GET `/shared-chats/:token`                               | `sharedChat`                                  | A shared copy, for anyone signed in                                                    |
| GET `/tasks/:id/plugin-actions`                          | `pluginActions`                               | [Proposals](#proposals) in this chat                                                   |
| GET `/tasks/:id/skill-drafts`                            | `skillDrafts`                                 | Skills the agent drafted in this chat                                                  |
| POST `/chat-uploads`, DELETE `/chat-uploads/:id`         | `uploadChatFile`, `discardChatUpload`         | [Files](#files) before they are sent                                                   |
| **Changes**                                              |                                               |                                                                                        |
| GET `/tasks/:id/changes`                                 | `taskChanges`, `taskChangesSummary`           | [The draft](#drafts)                                                                   |
| POST `/tasks/:id/draft`                                  | `draftAction`                                 | Resume, drop, undo, restore or discard                                                 |
| POST `/tasks/:id/publication`                            | `publication`                                 | [Publish](#publish)                                                                    |
| GET `/tasks/:id/requests`, `/tasks/:id/requests/:number` | `taskRequests`, `taskRequest`                 | [Pull and merge requests](#pull-and-merge-requests) of the repository                  |
| GET `/chat-requests`                                     | `chatRequests`                                | The requests your chats opened or pushed to, with their state on the host              |
| **Repositories and projects**                            |                                               |                                                                                        |
| GET `/catalog`                                           | `catalog`                                     | Repositories and what is offered. `discover=gitlab` looks beyond the catalog           |
| GET `/repository-files`                                  | `repositoryFiles`                             | File names, to complete an `@` mention                                                 |
| GET `/repository-branches`                               | `repositoryBranches`                          | [Branches](#repositories) to start from, the default first                             |
| PUT `/conversations/:id/repositories`                    | `setChatRepositories`                         | [Give a chat its repositories](#repositories)                                          |
| GET, POST `/projects`, DELETE `/projects/:id`            | `projects`, `saveProject`, `deleteProject`    | [Projects](#projects), by name                                                         |
| GET `/projects/:id/suggestions`                          | `projectSuggestions`                          | [Suggestions](#project-suggestions)                                                    |
| DELETE `/projects/:id/suggestions/:suggestion`           | `dismissSuggestion`                           | Dismiss one                                                                            |
| POST `/projects/:id/suggestions/:suggestion/chat`        | `startSuggestion`                             | Start a chat about one                                                                 |
| GET `/github`, PUT `/github/repos`                       | `githubStatus`, `addGitHubRepo`               | Repositories of the local GitHub CLI's account                                         |
| GET `/gitlab`, PUT `/gitlab/repos`                       | `gitlabStatus`, `setGitLabRepo`               | GitLab projects you can reach, and adding one                                          |
| **You**                                                  |                                               |                                                                                        |
| GET `/me`                                                | `me`                                          | The account, and whether reviews, GitLab, the Jira demo and Codebase Analyst are there |
| GET `/me/token-usage`                                    | `tokenUsage`                                  | Tokens per day over 26 weeks, for a `timeZone`                                         |
| GET, POST, DELETE `/me/memories`                         | `memories`, `changeMemories`, `clearMemories` | [Memories](#memories-and-skills), oldest first                                         |
| PUT `/me/memories/settings`                              | `setMemoryEnabled`                            | Turn memory on or off                                                                  |
| POST `/me/memories/ask`                                  | `askMemory`                                   | Change memories in plain words                                                         |
| GET, POST `/me/skills`                                   | `skills`, `saveSkill`                         | [Skills](#memories-and-skills), by name                                                |
| GET, DELETE `/me/skills/:id`                             | `skill`, `deleteSkill`                        | One skill with its instructions                                                        |
| GET, POST `/me/codebase-analyst`                         | `analystConfig`, `connectAnalyst`             | Connect [Codebase Analyst](cloud-run.md#codebase-analyst)                              |
| GET `/plugins`, POST `/plugins/jira/connect`             | `plugins`, `connectPlugin`                    | [Plugins](#jira)                                                                       |
| POST `/plugins/gitlab/connect`                           | `connectGitLab`                               | Connect [a GitLab account](#gitlab)                                                    |
| GET `/plugins/jira/callback`                             |                                               | Where Atlassian returns to                                                             |
| DELETE `/plugins/jira`, `/plugins/gitlab`                | `disconnectPlugin`                            | Remove the grant                                                                       |
| GET, POST `/jira`                                        | `jiraBoard`, `changeJira`                     | The [demo board](agent-integrations.md#jira-demo)                                      |
| **Reviews**                                              |                                               |                                                                                        |
| `/reviews`, `/reviews/…`                                 |                                               | [Nine routes](gitlab-reviews.md#for-client-authors)                                    |
| **Other**                                                |                                               |                                                                                        |
| GET `/transcription`                                     | `dictate`                                     | A web socket for dictation. The contract describes its messages                        |
| POST `/auth/logout`                                      | `logout`                                      | Revokes the token of the request                                                       |
| GET, POST `/auth/oidc`, GET, POST `/auth/gitlab/oauth`   | `oidcLogin`, `gitlabOAuthLogin`, `…Config`    | Sign-in, without a token. GET answers 404 where it is off                              |
| POST `/auth/gitlab`                                      | `gitlabLogin`                                 | Sign-in with a personal access token                                                   |

`GET /health` has no prefix and no sign-in.

## Start a chat

Only `requestId` and `prompt` are required. Without a repository the chat [finds one when it needs it](workspace-chat.md#projects-and-repositories).

- **Repositories.** `tla` and `repo` name the one to start in, from the catalog. A GitLab project outside it is `repo: "gitlab:group/project"` without `tla`. `contextRepos` adds up to four more. `baseBranch`, on the chat and on each of `contextRepos`, is a branch or a full commit, the default branch when left out.
- **Project.** `projectId` puts the chat in a project, whose instructions then go with every message. It does not select repositories: send those of the project, or others.
- **Model.** `model` from `catalog.taskModels.available` and `effort` of `low`, `medium` or `high`.
- **Turn.** `turn.intent` is `ask` or `edit`. An `ask` turn cannot edit, run commands or push, whatever the message says. An `edit` turn can, and still changes files only when the user's own words ask for it. `turn.attachment` holds [files](#files). `autoSelect: true` with `ask`, where the catalog has `autoSelectAvailable`, lets the agent start work in a repository the message names.
- **Plan mode.** `turn.planning: true` keeps the chat from changing anything until a [plan](#plans) is accepted.

The call returns before anything is read. The first turn finds the commits, so a missing branch or lost access shows up as a failed turn. The full limit of active chats is a 429, which starts nothing.

## Messages

`sendMessage` takes `text`, up to 20,000 characters, and a `requestId`. What it does depends on the chat:

- **At rest**, it starts the next turn. So does a message after a failed or stopped one.
- **At work**, it steers: the agent reads it at its next step. `queue: true` keeps it for the next turn, together with other queued messages.
- **An old background task** (`historyOnly: true` in its detail) can only be read. It answers 409, and so does a [sub-agent's](#sub-agents) chat.

On a chat at rest, `turn` takes the same fields as at the start. Without it the chat may do what its last turn could. While the chat works, leave `turn` out or repeat the detail's `chat.intent` in it. Files have to wait then. `turn.model` and `turn.effort` apply from the step at which the agent reads the message, or with `queue: true` from the next turn, and stay until they change again. With several queued messages the last choice counts. A reply about images answers 409 to a model outside `imageModels`, unless the message is queued.

Always send `scopeVersion` from the detail. It refuses the message if the chat's repositories changed in the meantime, and leaving it out counts as 0.

### Files

Files go in `turn.attachment`: up to six, with 48,000 characters of text together. The [limits](../packages/core/src/chat.ts) and formats are checked again on arrival.

- `{ kind: "text", name, text }` is text that you extracted, for example from a PDF. `firstPagePng` can add a picture of its first page for people. The model gets only the text.
- `{ kind: "image", name, png }` is a PNG in base64 with sides of up to 1,600 pixels and 1,600,000 pixels in all, for a model in `imageModels`.

Upload each one while the user types, then send `{ kind: "uploads", ids }`. An upload belongs to the user, expires after an hour and is used up when the message is accepted. A person can hold 24. Or send the files along as `{ kind: "files", files }`, up to 5 MiB in all. The model sees them in that turn only. Events report `fileCount`, never names or contents.

## Repositories

`detail.chat.repositories` lists what the chat reads and changes, all alike. The first is the one the chat is recorded in, which `detail.repo` names and which is meant where a call names none. Publishing another one puts that first. Chats from before 29 December 2026 worked in one at a time, and their `work_in_repository` tool events tell where they went. `sha` is there for a project setup and for chats with exactly their project's repositories.

`detail.chat.branches` has an entry for each of them, in the same order. `name` is the branch, or null until the first turn has found the default one. `fixed: true` means that the chat has work there and stays on it. Where `catalog.branches` is set, `repositoryBranches({ tla, repo, search })` lists up to 50 branches at a time, and `more` says that a search finds others. To switch, send all the repositories to `setChatRepositories` in their order, with `baseBranch` on those that change. The chat has to be at rest. A fixed repository answers 409. Each switch is a `branch.switched` event with `repository`, `from` and `to`.

A chat without a repository can end an answer with one of these in `task.completed`:

- `workIn` names the repository that the agent would work in. Offer to attach it.
- `chooseRepository: true` means that it could not settle on one. Let the user search.
- Neither means that no repository is needed. Do not ask for one.

`setChatRepositories(id, { version, repositories, expected })` attaches it. `version` is the `scopeVersion` you read, and `expected` the provider, slug, commit and turn that you offered, so that a change in between is refused. The chat must be at rest. The first repository stays the chat's own, the others can be replaced. If the repository is not in the catalog yet, add it with `addGitHubRepo` or `setGitLabRepo` first. Attaching sends no message. To go on with what the user asked, which is in `continueRequest`, send a short go-ahead as an `edit` turn.

`repositoryFiles` returns file names for a mention: of a catalog repository, or of a chat's repository by its position, with the chat's saved draft applied. `truncated` means that some are missing.

## Events

`listEvents` and `streamEvents` return the same `{ seq, taskId, type, payload, createdAt }`, in order of `seq`. Gaps are normal. After a disconnect, continue after the last `seq` you applied, which a browser's `EventSource` sends by itself. Nothing that arrives is a reason to send a message again. `conversationEventSchema` narrows the types that chats add.

A turn looks like this:

1. `user.message` with the `text`. The first message is the chat's `prompt` instead. `steer` marks one that arrived during a turn. `from` means that [another agent](#sub-agents) wrote it. `previousModel` and `model` record a switch, and `previousEffort` and `effort` a change of thinking.
2. `task.status` with `status: "running"` and a `messageId` for the answer. The same ID again means that the turn starts over after an interruption: drop its unfinished text and tools.
3. `repo.resolved` with the commit the turn works from.
4. `agent.tool` with `phase: "started"` and `"finished"`. Pair them by `messageId` and `toolCallId`, because calls can overlap. An interrupted one has no end. `summary` is a short line for people. Reads and searches add `detail` with the `repository`, `path`, `query` and lines they were given, and a finished listing or search the start of the names and places it found as `output`. What a file says is left out, and so is anything that looks like a credential.
5. `execution` for [commands](#commands) and `draft` for [edits](#drafts).
6. `agent.checklist` with the steps of longer work, up to 12, as plain text. Each event has the whole list, so the latest replaces the ones before it. The first `done` steps are finished, and the next is in progress. Steps still open when the turn ends were not done.
7. `agent.message` with pieces of the answer to append as they are. With `note: true` it is what the agent said about its work between tool calls, and belongs beside the tools.
8. The end: `task.completed`, `task.failed` with an `error`, or `task.cancelled` with a `reason`.

`message.queued` adds to the queue, and `message.edited` and `message.removed` name a message there by `queuedSeq`. A `user.message` with `queuedSeq` is a queued one sent at once, and one with `queuedCount` holds all that waited. `task.log` with `kind: "agent.context"` says how full the model's context is.

**`task.completed`.** `summary` is the whole answer and replaces the streamed text. The rest is optional:

- `citations` are the files behind the answer, with lines and the commit. The text names them as `src/auth.ts:12-18`, or `TEAM/lib//src/auth.ts:12` in another repository that the agent found. In a chat with several repositories a citation of one of them has its `folder`, and the text says `folder/src/auth.ts:12`. Link only what is in `citations`, which the service checked against what the agent read. `taskSource(id, seq, index)` returns the lines and checks access again. One with `draftRevision` is unpublished: do not link it to the code host.
- `promptSuggestion` is a possible next message. Offer it in an empty box, for this turn only.
- `publicationOffer`, `proposalOffer`, `workIn` and `chooseRepository` are described with [publishing](#publish), [proposals](#proposals) and [repositories](#repositories).
- `connect: "gitlab"` asks the user to [connect GitLab](#gitlab).
- `plan` is described with [plans](#plans).
- `usage` counts tokens, and `timing` says where the time went, in milliseconds. `firstVisibleMs` and `totalMs` are the ones that people feel. `modelMs` has one entry per model call, and `repository` the reads.

Chats from before 26 December 2026 have a few more: `draft.confirmed`, whose `text` was the user's, and `skillDraft` and `pluginActionIds`, for which `skillDrafts` and `pluginActions` return the texts.

### Plans

In [plan mode](workspace-chat.md#plan-first) the agent has no tools that change something, whatever `turn.intent` is. `turn.planning` turns the mode on or off, and without it the mode stays as it was. The detail's `chat.planning` says whether it is on. On a chat at work, a message that switches it is queued for the next turn, also without `queue: true`.

A turn can then end with `task.completed.plan`: a `title` and a Markdown `text`. `summary` only says that there is one. The task has `planReady: true` while that plan waits for a decision, which is again a message:

- **Accept:** `turn: { "intent": "edit", "approvesPlan": <seq of that task.completed> }`. It turns plan mode off, and the user's words need not ask for changes again. A plan that no longer waits answers 409.
- **Revise or reject:** any other message, such as what should change. The mode stays on.

### Commands

Only the agent starts a command. Its `execution` events share an `executionId`:

`requested` → `queued` → `provisioning` → `checkout` → `setup` → `running` → `output` … → `completed`, `failed`, `cancelled` or `expired` → `released` → `continuing`

A workspace that is still there says `reused` instead of `checkout` and `setup`. `requested` has the command, directory and timeout. In a chat with several repositories, `folder` is the one whose `draftRevision` and `revision` the event has, and empty for a command in the folder that they share. Output comes in up to 32 pieces of 4,096 characters, and `result` holds up to 8,192 per stream, not in addition to them. A command that ran and failed is `completed` with its `exitCode`. `failed` means that it did not run properly, and `failure` says why. With `uncertain` it may have run, so never repeat it from an event.

`result.changes` counts the files now in the draft and names up to 20 that could not be saved. Where `catalog.unisolatedCommands` is set, commands share the service's identity and network: show [the warning](cloud-run.md#temporary-dev-shell-commands).

## Drafts

`taskChanges(id)` returns what the chat changed in the repository it is recorded in: `files` against the pinned commit, and `draft` once there is one. A last argument `{ tla, repo }` selects another of its repositories, for `draftAction` and `publication` too. `repositories` lists them all with their line counts when the chat has several, so read those with `files` above zero. Each has a draft, a history and checks of its own. A diff of `null` was too long to send.

- **`taskChangesSummary`** answers at once from what was saved, without diffs and without asking the code host. Its `headSha` repeats the base commit and its `checks` are empty. Get the full changes before you show a diff.
- **`draft.current`** is the saved revision, with a `digest` of its content, and `history` lists every saved revision, newest first. One with `historical: true` is from before a push and cannot be restored. `allChanges` includes what was already pushed.
- **`draft.partial`** is work that was interrupted. Nothing else can be edited until the user decides: `resume` keeps it, `drop` removes it.
- **`draft.headSha`** differs from `draft.base.sha` when the branch moved, and is null when it is gone. `branchIssue(draft)` says whether that keeps the draft from being published: always when the branch is gone, and when it moved only if it is the branch the chat pushes to itself. A new chat works on the newer commit.
- **`draft.checks`** are the last 32 commands. `current` means that one ran on exactly this draft, whether it passed or not.

`draftAction` also takes `undo`, `discard` and `restore` with a `target`. Each adds a revision, so nothing is lost before the chat is deleted. Send the `expectedRevision` and `expectedPartial` that the user saw, `null` included. In a sub-agent's chat they go back to the draft it started from at most.

`draft` events announce the work. Read the changes again after `saved`, `partial`, `restored`, `discarded`, `stale`, `conflict`, `failed` and at the end of a turn. The other phases are provisional.

## Publish

[A push needs the user's word](workspace-chat.md#publish-deliberately). A client offers it in one of two ways. In both cases `draft.publishable` must be true. With `draft.readOnly` the person cannot push to that repository, and the draft stays in the chat.

**Through the agent,** as the web app's buttons do. Send a message for the user with

```json
{
  "requestId": "…",
  "text": "Create the merge request.",
  "turn": { "intent": "edit", "publicationRevision": "<draft.current.id>", "createRequest": true }
}
```

The agent writes the texts, and the service pushes [in the middle of that turn](#a-push-within-a-turn). Leave `createRequest` out for plain Git and for a further commit on the same request. Offer the button under the latest answer when `task.completed` has a `publicationOffer` whose `revision` and `digest` are still the draft's. If [the branch is in the way](#drafts), the call answers 409 with the reason. No button is needed when the user's own message asked for the push, unless the deployment sets `AF_CHAT_AUTO_PUBLISH=false`.

**With the user's own texts,** through `publication`:

```json
{
  "action": "prepare",
  "requestId": "…",
  "revision": "<draft.current.id>",
  "branch": "work/ledger-rounding",
  "message": "Round ledger entries once",
  "request": { "title": "Round ledger entries once", "body": "Keep sub-cent precision." },
  "createRequest": true
}
```

`request` belongs to the first push to a code host only. Later ones use the same branch. With `createRequest` the push follows by itself. Without it, the result waits as `ready`: show the texts, account, repository, branch and `evidence.diff`, then send `confirm` with the `id` and `approval` you got. `evidence.chatChecks` are the commands that ran on this draft. They are no substitute for the host's checks.

`draft.publication` is the latest action and `draft.published` the last one that arrived. `publication` events carry the same phases: `preparing` → `ready` → `queued` → `pushing` → `pushed` → `creating` → `published`, or one of these:

| Phase       | What happened                                     | What can be done                                                                    |
| ----------- | ------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `blocked`   | Nothing was pushed. `issue` says why              | Fix the cause and publish again                                                     |
| `stopped`   | Stopped before a push                             | Publish again                                                                       |
| `missing`   | The branch was pushed, the request does not exist | `finish` with `id` and `approval` creates only the request. `reconcile` looks again |
| `uncertain` | Whether it arrived is not known                   | `reconcile` reads the host again and never writes                                   |

`finish` and `reconcile` show as `finishing` and `reconciling` while they run. While a publication runs, is `missing` or `uncertain`, the chat takes no message and cannot be deleted. Only a [push within a turn](#a-push-within-a-turn) lets messages for that turn through. `stop` ends a preparation, a preview or a push that has not begun. After a push the draft starts empty on the new commit. Deleting the chat leaves the branch and the request on the host.

### A push within a turn

The agent pushes as one step of the turn that asked for it, and goes on with the result: its one `task.completed` says what was pushed. Meanwhile the task is `queued`. The push shows as an `agent.tool` event of `offer_publication`, and its `publication` events carry `answer`, the `messageId` of the answer in the making. Show it as a step of the work and keep the message box open, since the agent reads new messages when it goes on. Place the link to the request below the finished answer. Cancelling the task stops the push too, unless it has already reached the host.

## Pull and merge requests

Where `detail.requestsProvider` is set, `taskRequests` lists the requests of the chat's repository, last updated first, 20 at a time. `state` is `open`, `merged`, `closed` or `all`, and `scope=chat` keeps those from the branch the chat pushed. `next` is the `cursor` of the following page. `taskRequest` adds the description, checks, approvals and the last 20 commits and comments of one.

They are read [with the same accounts as files](pi-sdk.md#repository-reads). Without a personal GitLab token the answer is 409 `gitlab_disconnected`, and 502 `requests_unavailable` when the host does not answer. Nothing is changed there.

## Proposals

Changes to Jira, replies to review comments and new skills wait for the user's word. The answer holds the whole text of what the agent proposes, and `task.completed.proposalOffer` has a `label` and a `message` for a button. Offer it under the latest answer only, and send that `message` like any other. The user can type the same. A button to turn it down sends a message too, such as “Don’t send the reply yet.”, so that the agent knows. Only putting the buttons away sends nothing.

In that turn the agent carries it out with its `carry_out` tool and says what came of it. The service allows that only when the user's own message asks for it, sends exactly the text that was shown, and never twice. After an interruption the agent says that it may have arrived. A proposal stays open until it is carried out or replaced.

A reply that speaks of a change can be proposed only once that change is on the request. The agent [pushes first](#a-push-within-a-turn) and ends the same answer with the reply.

`pluginActions` and `skillDrafts` list all proposals of a chat with their status.

### Jira

`connectPlugin("jira")` returns an address of Atlassian to open in the same browser, or `{ "demo": true }` where the [demo board](agent-integrations.md#jira-demo) is used. The callback leads back to the settings, where `plugins()` says which site is connected. Once connected, the agent uses Jira for any message that calls for it. `@Jira` in the text is optional.

## GitLab

Where people sign in some other way, `plugins()` lists `gitlab` with the `site`, whether it is `connected`, and the `account`. A connected account counts for the user's requests at once.

- **With `oauth`,** which comes with `configured: true`, send the user to `<url>/oauth/authorize` with its `clientId` and `scope`, your registered redirect address, a `state` and an S256 PKCE challenge. Then call `connectGitLab({ code, codeVerifier, redirectUri })`. [The web app's flow](../apps/web/src/lib/redirect-sign-in.ts) is an example.
- **Without it,** nobody can connect an account until the operator [registers an application](cloud-run.md#gitlab-as-a-plugin). Access tokens are not accepted.

An agent whose request needs GitLab ends its turn with `task.completed.connect`. Offer to connect it under the latest answer only. Once it is connected, send the request again: `continueRequest` has the user's own words, unless they were too long or not only theirs. Say no with a message too, such as “I don’t want to connect GitLab now.” Where the chat has a repository and the answer no `revision`, its own repositories could not be opened, so leave out the no. Read `plugins()` again before you show the button: the turn may have found out that GitLab refuses the account.

`GET /catalog?discover=gitlab` has `gitlab.connectable: true` while projects are missing because the account is.

## Sub-agents

Where `catalog.subagents` is set, a chat's agent can start [sub-agents](workspace-chat.md#sub-agents). No route does. Each one is a chat with `agent: { parentId, name, ordinal }`, the same repositories and a draft that starts as a copy of its parent's. `ordinal` never changes, so an icon can depend on it.

- `listTasks` returns them in `agents`, apart from `tasks`. The archive and search results are flat. A parent's detail lists its `agents`, and theirs names the `parent`.
- They can be read, stopped, archived and deleted like any chat. Archiving or deleting the parent includes them, and is a 409 while one works.
- They take messages from their parent only.

Messages between agents are `user.message` events with `from`, `{ kind: "parent" }` in the sub-agent's chat and `{ kind: "agent", name, ordinal }` in the parent's. Never show one as the user's words. `report` marks the answer at the end of a turn, and `note` something that needs no answer. Without either it is a question. In the parent's chat, `spawn_agent` and `message_agent` tool events carry the `agent`, and the parent's `combine_changes` shows as an ordinary edit.

## Side chats

Where the detail has `sideChatAvailable`, `askSideChat(id, { chatId, id, after, question })` asks beside the chat. `chatId` is a new UUID for a new side chat, `id` one for this question, and `after` the number of exchanges you have read. The answer comes with the call. An answer of kind `request` is a message for the main chat: show it, and send it with `sendMessage`, `sideChatId` and `requestId` set to the exchange's `id` once the user agrees.

## Memories and skills

- **Memories.** `changeMemories({ remember, forget })` applies all of it or nothing. `replaces` keeps the ID of the memory it changes. `askMemory` does the same from plain words, 20 times a minute, and stores nothing of the exchange. In a chat, `update_memory` events carry the IDs and never the texts.
- **Skills.** `saveSkill` creates one, or edits it with its `id` and `version`. A stale version, a taken name or a 31st skill is a 409. A message uses a skill when it starts with `/` and its name, from any client. When the agent picks one, a `use_skill` event names it.

A credential in either is refused with 400.

## Share documents and reopen files

- **Sharing.** `chatShare` shows whether a chat is shared and a `preview` of what would be. `shareChat(id, { through })` with the preview's `through` creates the link or moves it on, and `stopSharingChat` ends it for good. The [query](../packages/db/src/chat-shares.ts) names each field that is shared, so new kinds of events stay private.
- **Documents.** Only the agent writes them. The ending of `name` decides the format, see `documentKind`. Never add an `.html` or `.svg` document to a page of your own origin. A `.diagram` holds JSON without positions: read it with `parseDiagram` and lay it out yourself. The finished `agent.tool` event that saved it lists in `sources` the files it names that the agent has read. Read one with `taskSource`, giving the event's `seq` and the place in that list. A later version may list fewer, so for a file it leaves out, use the newest earlier event of the document that has it. `pending` counts the parts still to be written: such a version changes in place, so read it again after each tool event that names it. A version without `pending` never changes. `artifacts` lists the documents of all chats, also archived ones, and leaves out `pending`. Page with `cursor`, and read the text with `document(artifact.chat.id, artifact.id)`.

## Feedback

`saveFeedback(id, { seq, rating, reasons, details })` rates a response `good` or `bad`. `seq` is that of its `task.completed` event, or of the first `agent.message` of a response that was stopped. With `seq: null` it is about the chat so far, which can also be `fine`. It replaces what was said about the same thing before, and `rating: null` removes that. `chatFeedback(id)` returns all of a chat's feedback, to its owner only. Details that look like a credential are refused with 400.

## Projects

A project has a name, up to five repositories, a toolchain (`profile`) and instructions. `saveProject` replaces it as a whole, so a field you leave out goes back to its default. Send `id` and `version` to edit one. A stale version or a taken name is a 409. Deleting it keeps its chats.

Instructions reach every chat of the project with its next message. Repositories and toolchain count for new chats. If a chat starts with exactly the project's repositories, it uses the project's toolchain, and `detail.environment` shows that. If a name now leads to another repository than the one that was saved, the start is refused with 409.

### Project suggestions

`projectSuggestions(id)` returns what the user's own [open requests](projects.md#suggestions-from-your-open-requests) need, and when they were last looked at. Asking also keeps the service looking at them for seven days. It does so on its own schedule, so read again while the project is on screen.

`startSuggestion` starts a chat and returns at once. Its first turn reads the request on the host, and ends without a model when nothing is left to do. A `fix` works on the request's branch, and publishing adds a commit there. A `reply` only reads and [proposes](#proposals) a text. `detail.suggestion` has the reason and the comments and checks it is about.

### Project setup

`setupEnvironment: true` with the prompt `Set up this project` and catalog repositories starts a chat that reads them and proposes a toolchain and instructions. Its answer has the lines `Setup notes:` and `Recommended profile:`, which `project-setup.tsx` in the web app reads. It takes read-only questions, and has no commands, edits or files.

## Older clients

- `/environments` and `/chat-projects` are projects in the form that clients from before 25 December 2026 read. `environment: { id, version }` on a new chat launches one, only at that version. Projects and environments share their IDs.
- A few fields are sent only because older clients require them: `phase`, `result` and `reviewRounds` of a chat, and `checks`, `reviewer`, `review`, `findings` and `timing` in the evidence of a publication. Their values mean nothing for a chat.
- Tasks without `workflow: "conversation"` are background tasks from before chats. They can be read, archived and deleted.
