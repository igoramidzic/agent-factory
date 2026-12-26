# Chat API

Use `@af/client/browser`. Check `(await client.catalog()).conversationsAvailable === true`. Only the requester can read a conversation. A conversation is a task with `workflow === "conversation"`. New clients should use `POST /v1/conversations`. Existing clients can submit `POST /v1/tasks` with a writable repository. Both create chats. The strict task schema rejects `pr` and `maxReviewRounds`.

When task detail contains `historyOnly: true`, show the saved history and invite the requester to start a new chat. Sending follow-ups or replying to old background tasks returns 409.

```ts
type CreateConversationRequest = {
  requestId: string; // UUID, reuse only for retries of this request
  repo?: string; // required unless catalog.chatWorkspace is true
  contextRepos?: { tla: string; repo: string }[]; // up to four more repositories to read and change
  editRepos?: { tla: string; repo: string }[]; // extra targets, each with its own linked chat
  projectId?: string; // requester-owned folder
  environment?: { id: string; version: number }; // requester-owned launch template
  setupEnvironment?: true; // read-only advice for a new selection
  prepareEnvironment?: true; // fixed first-turn toolchain check
  tla?: string;
  baseBranch?: string; // branch or full commit SHA, defaults to the repository default
  prompt: string;
  turn?: ChatTurn; // when catalog.chatModes is true
  model?: string;
  effort?: "low" | "medium" | "high";
};

const chat = await client.createConversation({
  requestId: crypto.randomUUID(),
  tla: "API",
  repo: "ledger",
  prompt: "Where is authentication handled in this repository?",
  turn: { intent: "ask" },
});
// After the initial task.completed event
await client.sendMessage(chat.id, {
  requestId: crypto.randomUUID(),
  text: "Walk me through the request lifecycle.",
  turn: { intent: "ask" },
});
```

Creation uses `POST /v1/conversations`. Follow-ups use `POST /v1/tasks/:id/messages`. Both return `TaskDetailDto`. Wait for the first answer before sending a separate follow-up. Concurrent unread messages can be grouped. The opening prompt lives on the task. Later prompts appear in `user.message` events.

### Plugins

Use the signed-in browser client. `client.plugins()` lists connection status from `GET /v1/plugins`, including the selected site when connected. `client.connectPlugin("jira")` starts consent with `POST /v1/plugins/jira/connect`. In demo mode the Jira status includes `demo: true`. Connect returns `{ "demo": true }` immediately. Refresh status and stay in Settings. Demo proposals identify the site as `demo` and link to `/jira?issue=<id>` under the web app’s base path. The deployment controls the provider. A connected account and pending approvals apply only to their original provider.

In Cloud mode, navigate to the returned Atlassian URL in the same browser. The API binds a short-lived, single-use state to the initiating account and an HTTP-only cookie. The provider returns to `GET /v1/plugins/jira/callback`, which redirects to plugin settings. Refresh status from the API. `client.disconnectPlugin("jira")` removes the personal grant with `DELETE /v1/plugins/jira`. See [configuration](agent-integrations.md#jira-cloud-plugin).

Include `@Jira` in the chat prompt or follow-up text to request access for that turn. The agent can read and propose changes.

A proposal is part of the answer. `task.completed.summary` ends with all of its text, and `task.completed.proposalOffer` is `{ label, message }`: what a button says, and the message it sends. Offer the button under the latest answer only, and send `message` with the normal `client.sendMessage` call. Typing the same words, or others that ask for it, does the same.

In that turn the agent carries the proposal out with its `carry_out` tool and says what came of it. The service allows this only when the requester’s own message asks for it. It sends the text exactly as it was shown, with the original grant, and at most once. If a send is interrupted, the agent says that it may or may not have arrived. It never sends it again by itself. A proposal stays open in later turns until it is carried out or replaced. `client.pluginActions(taskId)` reads all of a chat’s proposals and their status from `GET /v1/tasks/:id/plugin-actions`. Apply migration [0052](../packages/db/migrations/0052_carried_out_proposals.sql) before upgrading the API.

Chats started from a [suggestion](#project-suggestions) propose replies to comments in the same way. A reply is posted from the requester's own account. The agent decides when to propose one. The service refuses a reply that tells of a change until that change is on the request, so the agent [pushes first](#offered-by-the-agent) and closes the same answer with the reply. Apply migration [0053](../packages/db/migrations/0053_push_within_a_turn.sql) before upgrading the API. It also moves replies that older chats showed after a push into the answer before it.

### Side chats

Apply migrations through [0031](../packages/db/migrations/0031_side_chat_models.sql) before upgrading the API. The requester's task detail advertises `sideChatAvailable` for conversations and background tasks outside Reviews. Only the requester can read the main chat and its side chats. Deleting the task deletes its side chats.

- `client.sideChats(taskId, chatId?)` reads `GET /v1/tasks/:id/side-chats`. It returns the main model, the model catalog when available, a list of chat titles and the turns for the specified chat or the most recent one. A fresh UUID selects an empty chat.
- `client.askSideChat(taskId, { chatId, id, after, question, model?, effort? })` posts to the same path. Supply a new turn UUID, the number of turns already read and up to 20,000 characters. Optional settings apply only to this side chat. Choose a model from `models.available`. Omitted settings inherit the previous side turn’s model and effort, falling back to the main task’s settings. Retry with the same IDs and body. Reload history on a 409. The API makes one tool-free model call with bounded task activity and side history. This never enqueues work or appends task events.
- For a `request` turn, preview `turn.text`. A requester may also choose to share the original question of an `answer` turn. Only after confirmation, use the normal `client.sendMessage` call with that exact text, `sideChatId: chatId` and `requestId: turn.id`. Preserve the main intent and scope rules. Queueing, attachments, approvals and new model settings are unavailable for this send. The resulting `user.message` includes `sideChatId` for reopening the discussion.

### Sub-agents

Apply migration [0042](../packages/db/migrations/0042_subagents.sql) before upgrading the API. `catalog.subagents` is the number of sub-agents one chat may have working at once. It is absent where `AF_CHAT_SUBAGENTS=0`. A chat's agent starts and messages sub-agents with its own tools. No route starts one.

A sub-agent is a chat of its own with the same requester, repositories and pinned revisions as the chat that started it. It has its own model, history and private draft. The draft starts as a copy of the parent's current one, a revision with action `inherited`. `client.taskChanges` shows no draft until the sub-agent changes something itself. After that `files` holds both, and `undo` and `discard` go back to the inherited revision at most. It carries `agent: { parentId, name, ordinal }` on its `TaskDto`. `name` is unique among its siblings and is also the chat's title. `ordinal` counts from zero in starting order and never changes, so clients can derive a stable icon from it.

- `client.listTasks()` leaves sub-agents out of `tasks` and returns them in `agents`: the unarchived sub-agents of every chat on the page, as ordinary rows. The archive lists them flat, each with its `agent` field. Live list updates carry sub-agent rows like any other. Route a row with `agent` under its parent.
- `client.getTask(parentId)` includes `agents: { taskId, name, ordinal, model?, effort?, title, status, archived? }[]` in starting order. `client.getTask(agentId)` includes `parent: { id, title }`. Both are for the requester only. Every other route treats a sub-agent as a chat: read its events, stop, archive or delete it by its own ID. It takes messages only from its parent's agent: sending or queueing a message to it returns 409, and it has no side chat.
- Archiving or restoring a parent does the same to its sub-agents, and deleting it deletes them. Each returns 409 while a sub-agent is still working. Stopping a parent leaves its sub-agents running.
- Sub-agents do not count toward `AF_USER_MAX_ACTIVE_TASKS`. A chat can start 24 in its lifetime.

Messages between agents are `user.message` events with a `from` field, so older clients still read the transcript. Check `from` before showing one as the requester's words.

```ts
type AgentOrigin =
  | { kind: "parent"; taskId: string } // in a sub-agent's chat: the chat that started it
  | { kind: "agent"; taskId: string; name: string; ordinal: number }; // in the parent's chat
type AgentMessage = {
  text: string;
  from: AgentOrigin;
  // A sub-agent's turn ended. `text` is its answer, or why there is none.
  report?: { outcome: "completed" | "failed" | "cancelled"; turn: number };
};
```

- In the parent's chat, `spawn_agent` and `message_agent` appear as `agent.tool` activity. The `finished` event carries `agent: { taskId, name, ordinal, model?, effort? }` once the sub-agent is known. A refused start has `isError` and no `agent`. Calls written in one step run one at a time in that order, so ordinals follow it.
- A sub-agent's `task.created` payload has `from: { kind: "parent", taskId }`: its `prompt` is the brief the parent wrote. Later messages from the parent are `user.message` events with the same `from`. Its own messages are `message_parent` activity there and `user.message` events without `report` in the parent: a question, or with `note: true` something it only passes on.
- When a sub-agent's turn ends, its answer reaches the parent as a `user.message` with `report`. The parent starts its next turn once every sub-agent has reported, or at once for a question or a note. It does not start one for the report of a turn the requester drove in the sub-agent's own chat, after 40 agent messages without one from the requester, or when its own last turn was stopped or failed. Those reports are read in its next turn.

Text with `from` never authorizes an edit, a publication, Jira or a repository selection. Only the requester's own messages do. A sub-agent may change files only when the requester's message in the parent chat asked for changes. That permission also covers the parent's `combine_changes` tool, which merges those sub-agents' saved drafts into the parent's draft. It appears as an ordinary private edit (`draft` and `execution` events), not as `agent.tool` activity.

### Memory

Apply migration [0044](../packages/db/migrations/0044_memories.sql) before upgrading the API. These routes read and change only the signed-in person's own memories.

- `client.memories()` reads `GET /v1/me/memories`: `{ enabled, memories: { id, text, taskId?, createdAt, updatedAt }[] }`, oldest first. `taskId` is the chat a memory was last saved from.
- `client.changeMemories({ remember?, forget? })` sends `POST /v1/me/memories`. `remember` is a list of `{ text, replaces? }` and `forget` a list of IDs. A memory that replaces another keeps its ID. All changes apply or none do. An unknown ID returns 404, a full list 409 and a credential 400.
- `client.setMemoryEnabled(enabled)` sends `PUT /v1/me/memories/settings`. While memory is off, chats neither read nor change the list.
- `client.clearMemories()` sends `DELETE /v1/me/memories`.
- `client.askMemory({ message, turns? })` sends `POST /v1/me/memories/ask`: one model request that carries out the message and answers with `{ reply, update?, enabled, memories }`. The service does not store the exchange. Each person can ask 20 times a minute.

In a chat, `agent.tool` events for `update_memory` carry `memory: { saved, forgotten }`: the IDs saved and how many were forgotten, never the texts.

### Skills

Apply migration [0047](../packages/db/migrations/0047_skills.sql) before upgrading the API. These routes read and change only the signed-in person's own skills. Someone else's skill answers `404`, like a missing one.

- `client.skills()` reads `GET /v1/me/skills`: `{ skills: { id, name, description, automatic, version, createdAt, updatedAt, uses, lastUsedAt }[] }`, by name. `uses` counts the turns that used the skill.
- `client.skill(id)` reads `GET /v1/me/skills/:id`, which adds `instructions`.
- `client.saveSkill({ name, description, instructions })` sends `POST /v1/me/skills` and creates one. With `id` and the `version` you read, it edits that skill. A stale version, a name you already use or a 31st skill answers `409`. A reserved name, hidden characters or a likely credential answers `400`. `automatic: false` keeps the agent from using it until a message names it. Left out, an edit keeps what is set and a new skill is automatic. Apply migration [0049](../packages/db/migrations/0049_automatic_skills.sql) first.
- `client.deleteSkill(id)` sends `DELETE /v1/me/skills/:id` and answers with the deleted skill.

A message that starts with `/` and the name of one of the requester's skills uses it, from any client. When the agent uses one by itself, an `agent.tool` event with the tool `use_skill` carries its name as `summary`. Events carry the message as it was typed, never the instructions.

`/create-skill` is built in. The agent then drafts skills with its own tools, one for each turn. Apply migration [0048](../packages/db/migrations/0048_skill_drafts.sql) first.

The answer holds the draft in full and offers to save it, like any other [proposal](#plugins). The agent saves it once the requester asks for that. A skill that cannot be saved, such as one whose name is taken by then, leaves its draft open.

`client.skillDrafts(taskId)` reads `GET /v1/tasks/:id/skill-drafts`: `{ id, name, description, instructions, status, revision }[]`, oldest first. `status` is `pending`, `saved`, `dismissed` or `replaced`, once a later turn drafted another. `revision` means that saving changes a skill the person has.

### Shared chats

Apply migration [0045](../packages/db/migrations/0045_chat_shares.sql) before upgrading the API. The first three routes are for the chat's requester, and answer 404 to anyone else. They answer 409 for a chat that cannot be shared: a review, an environment setup, a sub-agent's chat or an older task.

- `client.chatShare(taskId)` reads `GET /v1/tasks/:id/share`: `{ share: { token, sharedAt, outdated } | null, preview: { through, title, messages } | null }`. `preview` is null before the first turn ends.
- `client.shareChat(taskId, { through })` sends `PUT /v1/tasks/:id/share`. Pass `through` from the preview the person saw. It creates the link, or moves the existing one on.
- `client.stopSharingChat(taskId)` sends `DELETE /v1/tasks/:id/share`. The token never works again.
- `client.sharedChat(token)` reads `GET /v1/shared-chats/:token` for any signed-in person: `{ title, sharedBy, sharedAt, chatId?, messages }`. `chatId` is present only for the owner. An unknown or stopped token returns 404.

A message is `{ seq, at, role }` with `text` for `requester` and `assistant`, and no text for `stopped`. The [query](../packages/db/src/chat-shares.ts) names each field that is shared, so new event types stay private.

### Documents

Apply migration [0043](../packages/db/migrations/0043_documents.sql) before upgrading the API. A conversation's agent writes documents with its own tools. No route creates or changes one. Only the requester can read them, and deleting the task deletes them.

- `client.documents(taskId)` reads `GET /v1/tasks/:id/documents`: `{ id, name, title, version, pending?, characters, createdAt, updatedAt }[]`, oldest first, each at its latest version.
- `client.document(taskId, documentId, version?)` reads `GET /v1/tasks/:id/documents/:documentId`. It returns one version with its `content` and a list of all `versions`. Without `version` it returns the latest. A missing document or version returns 404.

`name` is unique in its chat regardless of case, and its extension sets the format. Use `documentKind(name)` to choose a view. Treat `content` as untrusted: never add an `.html` or `.svg` document to a page of your own origin.

A line of a Markdown document that holds only `<!-- pending: … -->` marks a part still to be written, and `pending` counts them. A version with any is filled in place, so its content can change while `version` stays the same. Read it again after every `agent.tool` event that names it. A version without any never changes.

`write_document`, `edit_document` and `read_document` appear as `agent.tool` activity. The `finished` event of a save carries `document`. The `started` event of a new Markdown document carries it too, because the document opens at its title while the call is still being written.

### Model and thinking changes

When `detail.chat.models` is present, follow-up turns accept an optional `turn.model` from its `available` list and an optional `turn.effort` of `low`, `medium` or `high`. The chat keeps each setting until it changes. Include a fresh request ID if you change the settings on a retry. An unlisted selection returns 400. Check `catalog.imageModels` or `detail.chat.imageModels` before attaching images to the selected model.

For a new chat or an idle follow-up, send `turn.attachment` as `{ kind: "files", files: [...] }`. Each entry is `{ kind: "text", name, text }` or `{ kind: "image", name, png }`. Use plain filenames, extracted text and reviewed, metadata-free RGB or RGBA PNGs encoded as base64 without a data URL prefix. The [shared limits](../packages/core/src/chat.ts) allow six files, 48,000 text characters and 2,000,000 base64 characters per image. Inline requests have a 5 MiB body limit. Use separate uploads for larger batches. Images fit within 1,600 pixels on each side and 1,600,000 pixels overall. The service checks these limits and rejects unsupported images, invalid filenames and hidden control characters. It does not scan user-supplied files or excerpts for credentials. Omit `autoSelect` and `approvedPlanId`. The original `source`, `excerpt` and `screenshot` forms still work. Events for an opening request or follow-up report `fileCount` without file names or bodies.

For PDFs, a text entry can include `firstPagePng` with a rendered first page using the same PNG format and a separate limit of 200,000 base64 characters per preview. The chat stores this image for display. The model receives only the filename and extracted text, so the preview works with text-only models.

With [migration 0042](../packages/db/migrations/0042_chat_uploads.sql), clients can upload each prepared file while the requester types. The web composer uses this flow for new chats and follow-ups.

1. Call `client.uploadChatFile(file, signal)` (`POST /v1/chat-uploads`) with one text or image entry. The response contains `id` and `expiresAt`. Each user can hold 24 pending uploads. They expire after one hour. The API clears expired rows at startup and every five minutes.
2. To cancel, abort the transfer or call `client.discardChatUpload(id)` (`DELETE /v1/chat-uploads/:id`). Deletion is idempotent and scoped to the uploader.
3. Send `turn.attachment` as `{ kind: "uploads", ids: [...] }` with up to six distinct IDs in display order. The server checks ownership, expiry, the combined text limit and model compatibility. A successful send consumes the uploads in the message transaction. A failed transaction leaves them available. For a lost response, retry the same request with the same request ID and upload IDs.

With [migration 0041](../packages/db/migrations/0041_chat_files.sql), the requester can reopen the normalized files through `client.messageFiles(taskId, seq)` using the `task.created` or `user.message` event sequence. `GET /v1/tasks/:id/messages/:seq/files` returns a private, uncached array in send order. Missing previews and inaccessible messages return 404. The previews are deleted with their chat and stay out of later model requests.

While a turn is active, send `queue: true` to select settings for the next turn. Steering cannot change either setting and returns 409 if a selection is supplied. The last explicit value of each setting in the remaining queue applies when the batch starts. The delivered `user.message` includes `previousModel` and `model` when the saved model changes. These fields stay out of the model transcript.

### Projects

A project holds what a person's chats on one subject share: a name, zero to five repositories, a toolchain and instructions. It is private to that person. Check `catalog.projects === true` before using these routes. Apply migration [0045](../packages/db/migrations/0045_projects.sql) before upgrading the API. It turns saved environments and chat folders into projects, and environments keep their IDs. An API from before the migration cannot serve chat folders after it, so replace every instance.

| Client method                                                                  | Route under `/v1`                | Result                                                                                           |
| ------------------------------------------------------------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------ |
| `projects()`                                                                   | GET `/projects`                  | The requester's `Project[]`, sorted by name.                                                     |
| `saveProject({ name, profile?, repositories?, instructions?, id?, version? })` | POST `/projects`                 | The project and its new version. Omit both ID and version to create. Include both to replace.    |
| `deleteProject(id, version)`                                                   | DELETE `/projects/:id?version=N` | The HTTP response is `{ ok: true }`. The client returns void. The chats stay, without a project. |

Only the name is required. A save replaces the whole project, so a field left out goes back to its default. Names are trimmed, unique per requester ignoring case, and limited to 80 characters. A stale version or a name already in use returns 409.

Send `projectId` when creating a conversation. `projectId` in the task detail says which project a chat belongs to.

- **Instructions**, up to 16,000 characters, go to the model with every message as the requester's own words. Existing chats get an edit with their next message. They never approve an edit, a command or publication. Repository setup chats do not get them.
- **Repositories** are for the client to offer. Send the ones to use as `repo`, `tla` and `contextRepos`. With exactly the project's own set, the chat keeps the project's toolchain and shows it in `detail.environment`. With others or none, it still belongs to the project. If the same names now lead to other repositories than the ones saved, the API returns 409. Changes to repositories or toolchain affect new chats only.

#### Project suggestions

Suggestions say what the requester's own open pull or merge requests in a project's repositories need. Check `catalog.projectSuggestions === true` first. It is absent where `AF_SUGGESTIONS_MINUTES=0`. Apply migrations [0046](../packages/db/migrations/0046_request_suggestions.sql) and [0051](../packages/db/migrations/0051_suggestion_sources.sql) before upgrading the API.

| Client method                                      | Route under `/v1`                         | Result                                                                                       |
| -------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------- |
| `projectSuggestions(projectId)`                    | GET `/projects/:id/suggestions`           | `{ suggestions, checkedAt, checking }`. `checkedAt` is null until every repository was read. |
| `dismissSuggestion(projectId, id)`                 | DELETE `/projects/:id/suggestions/:id`    | The HTTP response is `{ ok: true }`. The client returns void.                                |
| `startSuggestion(projectId, id, { requestId, … })` | POST `/projects/:id/suggestions/:id/chat` | The new chat's `TaskDetailDto`. Accepts `model` and `effort`. Reuse the request ID to retry. |

Reading the list also marks the repositories of all the requester's projects as in use for seven days. The service looks at those on its own timer, so this request never waits for the code host. Read again while the project is on screen.

A suggestion has an `action` of `fix` or `reply`, a `title`, a `reason` and the `request` it is about. All of them come from a model that read text written by others. Show them as plain text. Starting one returns the chat without asking the code host. Its first turn reads the request again, which the timeline shows as an `agent.tool` event for `open_request`. When the request was settled or closed meanwhile, the chat answers with that and calls no model. When the host does not respond, the turn fails, and the next message tries again. A `fix` chat may edit. Its draft starts at the request's head, and publishing it adds a commit to that request. A `reply` chat only reads. It can propose one reply per comment, as a [plugin action](#plugins) that waits for the requester.

The new chat's `prompt` says only what kind of work to do, in fixed words, because a prompt counts as the requester's own word. For a fix it also asks to push, unless the deployment sets `AF_CHAT_AUTO_PUBLISH=false`. For the requester, `TaskDetailDto.suggestion` holds the rest: the `reason`, and the comments and failed checks it is about in `sources`, as they were when the suggestion was found. Show it with the prompt, as plain text. The agent reads it as untrusted background.

#### Project setup

To have a model review a project's repositories first, start a private, read-only setup chat with the exact prompt below. Omit `environment`, `prepareEnvironment`, `baseBranch`, `editRepos` and `turn`. The model can inspect the selected revisions and answer follow-up questions. Setup cannot change repositories, execute commands, create drafts or save the project. Review any proposed instructions before saving them as agent guidance (1–16,000 trimmed characters).

```ts
const setup = await client.createConversation({
  requestId: crypto.randomUUID(),
  setupEnvironment: true,
  prompt: "Set up this project",
  projectId: project.id, // Omit it if there is no project yet.
  tla: "WEB",
  repo: "checkout",
  contextRepos: [{ tla: "API", repo: "payments" }],
});
const pins = setup.chat?.repositories; // Each item includes tla, repo, slug and the pinned sha.
```

The older prompt, `Set up this environment`, still works. Every chat with repositories shows the requester each pinned commit in `detail.chat.repositories[].sha`, the working repository first. An ordinary chat has them once its first turn has read the repositories. A project stores catalog names, and launching a chat resolves fresh pins, so compare them to the setup chat when the exact commit matters.

### Repository selection

When `catalog.chatWorkspace` is true, omit `environment`, `repo`, `tla`, `baseBranch` and `contextRepos` for a chat [without a working repository](workspace-chat.md#projects-and-repositories). It starts in Ask even with an empty catalog. Repository searches and file reads leave `detail.chat.repositories` empty. Legacy `POST /tasks` still requires a repository.

`setChatRepositories(id, { version, repositories, expected? })` calls PUT `/conversations/:id/repositories`. It saves one to five distinct catalog selections as ordered `{ tla, repo }` pairs and returns updated task detail. The browser and API both support attaching the first working repository between turns.

Use `detail.chat.repositories` for the ordered selection with slugs. Send the latest `detail.chat.scopeVersion` as `version` when changing repositories and as `scopeVersion` on messages. Version zero is implicit for unchanged chats. A stale update returns 409. Reload and confirm the selection before sending a new request. Reuse the original version and request ID to retry a submitted turn.

When the catalog or unscoped chat advertises `autoSelectAvailable`, send `turn: { intent: "ask", autoSelect: true }` to allow the model to choose a working repository for an explicit work request. Selection uses only the current message. The service verifies a unique writable result and pins its revision in the current turn, advancing the scope version and switching to Edit. Omit `autoSelect` for read-only questions. Publication still requires separate approval.

Manually attaching the first repository requires an idle conversation and pins its commit. Additional sources retain their selected commits until removed. Only the first repository can receive changes, including fixes initiated in Reviews. A scope change clears the current plan approval target (`detail.chat.planId`). Older clients and servers without the capability use the single-repository flow.

#### File suggestions

`client.repositoryFiles(query)` calls `GET /v1/repository-files` and returns `{ paths: string[], truncated: boolean }`. Pass `{ tla, repo }` for an accessible catalog repository's default branch. For an existing workspace, pass `{ taskId, version, source }` with the current scope version and zero-based position in `chat.repositories`. Position zero uses the working tree including the current saved draft. Other positions use their pinned revisions. A stale scope returns 409.

Wait for a search character after `@` before requesting files, then filter the paths locally. The provider can limit the tree, so a missing suggestion does not establish that the file is absent. The composer stores each file as `@` followed by its JSON-quoted path in the prompt text. Listing paths reads no file contents from the provider.

#### Confirming a suggested repository

The latest `task.completed` event can include `workIn` or citations with `discovery`. Once a working repository is attached, citations with `discovery` identify additional read-only sources. They leave the selection and `scopeVersion` unchanged. Offer writable targets from the current turn only when the chat has no working repository and the event has `workIn` or `chooseRepository`. `chooseRepository` means the request needs a repository and the agent could not settle on one, so let the requester search for it too. Without either field the request needs no repository. Do not ask for one. After confirmation, resolve its catalog `ref`. For an unsaved project, use `addGitHubRepo(slug)` or `setGitLabRepo(slug, true)` and refresh the catalog. Pass `expected: { provider, slug, sha, turn }` with the first attachment, using the suggested identity, inspected commit and completion turn. A changed target, commit or turn returns 409. Reload and review before retrying.

If the requester chooses **Work in … and continue**, check that the returned detail still allows `chat.edit` and matches the original turn. A present `continueRequest` means the chat already holds a change request to continue. Send a short go-ahead that names the repository as a separate Edit follow-up instead of repeating that text, with a fresh request ID and the new `chat.scopeVersion`. If steering or conflicting suggestions make the target ambiguous, the server omits the continuation. Attaching alone sends no message and grants no publication approval.

### Workspace routing

Read `catalog.workspaceRoutes` for supported placements. A conversation request may specify `"workspaceRoute": {"target": "managed", "strategy": "isolated"}`. Omit the field for older servers and for the same default on this release. Unknown targets, strategies and extra route fields are rejected. Sending a chat route to the legacy task endpoint is invalid. An implicit and explicit default with the same request ID refer to the same chat.

The owner's conversation detail includes the resolved route. Use the chat ID as the workspace ID. A linked chat gets its own workspace and draft. The server resolves permissions on each operation. Continue to check `executionAvailable`, `editingAvailable` and `publicationAvailable` separately. A route alone grants none of these capabilities. See [workspace identity and routing](projects.md#workspace-identity-and-routing).

### Saved environments

Saved environments are [projects](#projects) that have repositories, in the form older clients read. They share IDs and versions. New clients should use the project routes.

Check `catalog.workspaceEnvironments === true` before letting a [project](projects.md) hold repositories. Each requester can save a project type and one to five distinct catalog repositories, ordered with the default working repository first.

| Client method                                                                    | Route under `/v1`                    | Result                                                                                                   |
| -------------------------------------------------------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `environments()`                                                                 | GET `/environments`                  | The requester's `WorkspaceEnvironment[]`, sorted by name.                                                |
| `saveEnvironment({ name, profile, repositories, instructions?, id?, version? })` | POST `/environments`                 | The saved environment and its new version. Omit both ID and version to create. Include both to replace.  |
| `deleteEnvironment(id, version)`                                                 | DELETE `/environments/:id?version=N` | The HTTP response is `{ ok: true }`. The client returns void. Existing chats keep their launch settings. |

The older chat folder routes, `/chat-projects`, list, create, rename and delete projects by name alone.

Names are trimmed, unique per requester ignoring case, and limited to 80 characters. Valid profiles are `auto`, `node`, `dotnet`, `python`, `rust`, `go` and `universal`. The service validates access to each repository on save and again at launch. Use catalog names and TLA keys. The contract rejects custom images, clone URLs in place of unknown catalog entries, credentials and setup scripts.

Omit `dependencyAccess`. The legacy field can appear on older templates. It no longer controls downloads or command access. Network policy applies to the whole workspace. See [repository setup](environments.md).

```ts
const environment = await client.saveEnvironment({
  name: "Checkout",
  profile: "node",
  instructions: "Use the local checkout fixtures for tests.",
  repositories: [
    { tla: "WEB", repo: "checkout" },
    { tla: "API", repo: "payments" },
  ],
});
const [working, ...contextRepos] = environment.repositories;
const chat = await client.createConversation({
  requestId: crypto.randomUUID(),
  environment: { id: environment.id, version: environment.version },
  ...working,
  contextRepos,
  prompt: "Compare the checkout request with the payment handler.",
  turn: { intent: "ask" },
});
```

Send exactly the saved set at launch. Choose any one as the working repository by passing its `tla` and `repo` at the top level. The chat reads the other entries in `contextRepos`, and its agent can move the work to any of them that is writable. Each repository is pinned independently, at launch with `environment` and otherwise by the first turn. That turn fails when one of them cannot be read. Each has its own [draft and merge request](#publish-a-private-draft). Its own permissions apply.

A move swaps the working repository with the one it goes to. `detail.tla`, `detail.repo` and `detail.chat.repositories` then name the new order, and `scopeVersion` stays the same. In the timeline it is an `agent.tool` event for `work_in_repository`, whose `summary` is the repository. When the chat changed more than one, `TaskChanges.repositories` lists each with its line counts, the working one first.

The server saves a copy of the launch template in `detail.environment`, without the instructions, which every message reads from the project. Use `detail.chat.repositories` for the actual working order and any later chat-specific changes. Other template updates affect future launches. An inaccessible template returns 404. Inaccessible catalog entries return 403. A stale version, duplicate name, changed repository identity or unavailable checkout returns 409. Refresh the environment list and catalog, review the selection and save again if needed. Reuse the same request ID only to retry the original launch.

To check a toolchain without a model call, require `catalog.executionAvailable === true`. Show the [development warning](#commands-in-a-private-chat) for `catalog.unisolatedCommands`. Create the conversation as above with `prepareEnvironment: true`, `prompt: "Prepare this environment"` and no `turn`. Check `execution` output and the command exit code. Send normal follow-ups in that chat. A setup check never approves edits or publication.

#### One prompt across several repositories

One chat can change all of its repositories, one after the other. To have separate chats work on them at the same time instead, name them in `editRepos`.

With `catalog.editingAvailable` enabled, choose one to four additional working targets from `contextRepos` and send them in `editRepos`. Include the primary only at the top level. All selected targets must be writable. Omit `baseBranch` and attachments. Use `turn: { intent: "edit" }`, or use the preparation request above to check the selected toolchains without editing.

```ts
const primary = await client.createConversation({
  requestId: crypto.randomUUID(),
  environment: { id: environment.id, version: environment.version },
  ...working,
  contextRepos,
  editRepos: contextRepos,
  prompt: "Add a payment reference to the checkout form and the payment handler.",
  turn: { intent: "edit" },
});
for (const thread of primary.environmentThreads ?? []) {
  const detail = await client.getTask(thread.taskId);
  console.log(thread.tla, thread.repo, detail.status);
}
```

Creation queues all chats in a single transaction. If the whole group would exceed the requester's active chat limit, the API returns 429 and creates none. Retry with the original request ID and unchanged selection to retrieve the first chat. Each chat's detail includes requester-only `environmentThreads` in launch order with the primary first. Deleted chats disappear from these links.

Every target receives the original prompt, its own editable working tree and the same pinned source revisions for the other repositories. Drafts are independent. A thread cannot see changes pending in its siblings. Check compatibility across drafts before confirming [publication](#publish-a-private-draft) separately in each chat. Later messages, cancellation and publication apply only to the selected chat.

### Turns

Check `catalog.chatModes` before sending a [ChatTurn](../packages/core/src/chat.ts). The follow-up type is `SendMessageRequest = { text: string, requestId?: string, turn?: MessageTurn, scopeVersion?: number, queue?: boolean }`. Explicit turns require a request ID. Use `{ intent: "ask" | "plan" | "edit", attachment? }` or approve the latest plan with `{ intent: "edit", approvedPlanId }` on a follow-up. See [chat and context](workspace-chat.md) for restrictions and compatibility. Use a fresh UUID per follow-up and reuse it for retries. Both prompt and text accept 1–20,000 trimmed characters. A branch can contain letters, digits, underscore, dot, slash and hyphen. Use a simple branch name without a `refs/heads/` prefix, or a full lowercase 40- or 64-digit hexadecimal commit ID. Omit `baseBranch` for older servers. The current branch or ref and SHA are also available from `client.taskChanges(chat.id)` as `baseBranch` and `baseSha`. Both are nullable until resolution. Single-repository chats without a pin clear these fields on a new turn. Environment launches pin every selected revision. Execution also pins the working repository. Start a new chat to select another revision. Use the events for historical revisions.

## Events

Use `client.streamEvents(id, { after, signal })` for SSE or `client.listEvents(id, { after, limit })` for history. Both return the same events in increasing `seq` order. Resume after the last applied sequence. Gaps are normal across tasks. The full event envelope is `{ seq: number, taskId: string, type: TaskEventType, payload: Record<string, unknown>, createdAt: string }` with an ISO timestamp. List-row activity is a reduced projection. Use the task event feed for the transcript.

The following payloads apply only to conversations. Import the repository types and `conversationEventSchema` from `@af/core/api-contract` or `@af/client/browser`. Use `conversationEventSchema.safeParse(event)` to narrow the event kinds below. Ignore other events in this parser. Existing task lifecycle and cancellation events still apply.

```ts
type RepositoryRevision = {
  provider: "git" | "github" | "gitlab";
  ref: string;
  sha: string;
};
type DiscoveryRepository = {
  provider: "git" | "github" | "gitlab";
  slug: string;
  sha?: string;
  ref?: { tla: string; repo: string };
  readOnly?: boolean;
  description?: string;
};
type FileCitation = {
  repository?: string; // secondary or discovered source
  discovery?: DiscoveryRepository;
  draftRevision?: string;
  path: string;
  startLine: number;
  endLine: number;
  sha: string;
};
type RepositoryTool =
  | "spawn_agent"
  | "message_agent"
  | "message_parent"
  | "web_fetch"
  | "ask_codebase_analyst"
  | "jira_read"
  | "jira_propose"
  | "carry_out"
  | "search_repositories"
  | "propose_repository"
  | "resolve_revision"
  | "list_files"
  | "read_file"
  | "search_files"
  | "search_code"
  | "read_diff"
  | "read_instructions"
  | "write_document"
  | "edit_document"
  | "read_document";
type RepositoryToolActivity = {
  tool: RepositoryTool;
  toolCallId: string;
  summary: string;
  agent?: {
    taskId: string;
    name: string;
    ordinal: number;
    model?: string;
    effort?: "low" | "medium" | "high";
  };
  document?: { id: string; name: string; title: string; version: number; pending?: number };
} & (
  { phase: "started" } | { phase: "finished"; durationMs: number; isError: boolean; error?: string }
);
type ConversationTiming = {
  afterExecutionMs?: number;
  firstTokenMs: number | null;
  firstReadMs: number | null;
  firstAnswerMs: number | null;
  firstVisibleMs?: number | null;
  queueMs?: number;
  resolutionMs?: number;
  modelMs?: number[];
  totalMs?: number;
  repository?: {
    authorizationMs: number;
    providerMs: number[];
    cacheHits: number;
    cacheMisses: number;
    files: number;
    bytes: number;
    resultBytes: number;
    toolCalls: number;
    limited: boolean;
  };
};
type ConversationPayloads = {
  draft: DraftEvent;
  execution: ExecutionPayload;
  "repo.resolved": { messageId: string; revision: RepositoryRevision };
  "agent.tool": RepositoryToolActivity & { role: "author"; messageId: string };
  "agent.checklist": {
    role: "author";
    messageId: string;
    intro?: string;
    steps: string[]; // 1 to 12
    done: number; // finished steps, counted from the top
  };
  "agent.message": { role: "author"; messageId: string; text: string };
  "task.completed": {
    turn: number;
    messageId: string;
    summary: string;
    promptSuggestion?: string;
    workIn?: DiscoveryRepository;
    continueRequest?: string;
    chooseRepository?: true;
    usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number };
    revision?: RepositoryRevision;
    citations?: FileCitation[];
    timing?: ConversationTiming;
  };
};
```

- To edit a pending message, call `client.actOnQueuedMessage(id, { seq, action: "edit", text })` with the original `message.queued` sequence. Apply `message.edited` by replacing only the text of the row identified by `queuedSeq`. This preserves its position and model settings. Actions on messages that have already left the queue return 409.
- A `user.message` carries `text`, optional `requestId`, `steer` and [model settings](#model-and-thinking-changes). A queued or running chat can mark a message as steering. Terminal `task.failed` and `task.cancelled` payloads carry `{ error: string }` and `{ reason: string }`, respectively.
- `draft.confirmed` is no longer written. Chats from 25 December 2026 can have it. Show its `text` as the requester’s message.
- `task.status` with `{ status: "running", messageId: "answer-1" }` starts an attempt. Reset unfinished text, revision and tools for the same ID on a retry. Key answers by task and message ID, and tool pairs by message ID and tool call ID. Independent tool calls can overlap. Pair by ID even if finishes arrive out of order. Activity includes automatic revision, layout, guidance and source reads. An interrupted tool can have no finish event.
- `repo.resolved` records the selected ref and immutable commit for this turn. This is revision metadata only. Resolution alone requires no box. A branch may advance between turns. A retry after resolution reuses the recorded commit. A failed resolution emits a safe tool error. The agent can still explain limitations or discuss prior messages.
- `agent.checklist` carries the steps the agent set out to take in a turn. Each event holds the whole list, so the latest one for a `messageId` replaces those before it. Steps finish in order: the first `done` are finished, the next is in progress and the rest are open. The last step is usually finished right after the answer is written. Steps still open when the turn ends were not done. A turn without the event has no list, and a retry of the same turn goes on with the one it has. The text comes from a model, so show it as plain text.
- Append each `agent.message.text` verbatim, including whitespace. Replace provisional text with `task.completed.summary`. This is the authoritative final answer, without intermediate narration. On `task.failed` use `payload.error`. On cancellation or failure keep partial text distinct from a completed answer.
- When present, `task.completed.promptSuggestion` is a short follow-up generated with the answer. The agent is told to phrase it as a plain-language request, not a shell command. Show it as plain text in an empty composer for that turn only. Accepting it fills an editable draft. Sending still requires a separate user action.
- Use `client.taskSource(id, seq, index)` with the completion event sequence and citation index. The server rechecks access to the cited repository and commit, even after a different working repository is attached.
- Inline source references use `src/auth.ts:12-18` or `src/auth.ts:12`. Additional sources use `DEV/lib//src/auth.ts:12` and their own SHA. Paths are repository-relative, lines one-based and inclusive. Use only structured citations for source links. The final summary normalizes supported abbreviations. A verified range must be covered without gaps by inspected lines at that SHA. Overlapping citations can share one structured entry. Unsupported references may remain in prose. A verified location does not validate the claim. Treat every string as untrusted. Repository tool activity omits raw output, search terms and credentials. Private execution events carry bounded terminal text.
- Timing values are milliseconds from the start of the service attempt to the first streamed model output (including tool calls), first successful tree or file read, and first nonblank text in the final answer step. Null means unobserved. Queue and network delivery time are separate.

### Reading completion timings

Both shared client entry points re-export `ConversationTiming` and parse these additive fields. Older completions remain readable. Counters include automatic reads and accumulate across completed execution handoffs. Provider duration samples are capped at 100. Files can count again when a new claim reopens the repository. They carry no source text, queries, prompts or reasoning.

- `queueMs` measures time in the current queue stay up to the claim. Other milestones start at service execution. `resolutionMs` includes context loading, initial authorization and provider resolution. `firstReadMs` includes successful cached tree reads. `firstTokenMs` counts model activity, including tool input or reasoning deltas, without exposing those deltas.
- `firstVisibleMs` records the first persisted nonblank text delta, including provisional narration. `firstAnswerMs` records the first nonblank model text of the final step. Use the latter as a proxy for useful answer latency and review the actual answer. Neither measures browser rendering. `totalMs` ends after answer assembly, before the final transaction and network delivery.
- `modelMs` gives elapsed time per AI SDK step, including compaction, SDK retries and streaming backpressure. Its length counts logical model round trips, including any separate edit authorization and summary requests. Only Pi steps consume the turn’s step allowance. Use completion `usage` for input, output and cached tokens. Use `agent.tool.durationMs` for individual tool calls.
- `repository.authorizationMs` sums catalog checks. `providerMs` has one duration per underlying repository request or local git invocation, including pagination and resolution. Parallel times can overlap. `toolCalls` counts logical operations. `limited` flags a rejected operation due to a budget. A partial search alone does not indicate exhaustion.
- `cacheHits` includes local index lookups, shared in-flight reads within the attempt and process cache hits. `cacheMisses` counts loads of immutable objects. Compute the hit rate as hits divided by hits plus misses when nonzero. Ref and access checks are excluded. `files` counts distinct decoded paths, `bytes` counts blob bytes received by the turn index, and `resultBytes` counts successful UTF-8 tool output and layout hints.

## Commands in a private chat

Show a [shared process warning](cloud-run.md#temporary-dev-shell-commands) when `catalog.unisolatedCommands === true`. Use `chat.execute` and `chat.unisolatedCommands` on the task for the current chat. When `catalog.readOnlyChats === true`, the chat picker can select personal GitLab results with a default branch even without push access. Check `chat.edit` separately. Commands in process mode share the API identity and network.

Check `catalog.executionAvailable === true` before advertising checks. Older catalogs omit this optional boolean. Send a natural language message as usual. Only a service-side Pi call can enqueue a command. There is no public shell or artifact endpoint. Both client entry points export the execution types and `executionPayloadSchema`. CLI and MCP continue to consume the existing task and event envelopes. Clients that ignore unknown event types can still render the answer.

```ts
type ExecutionCommand = { command: string; cwd: string; timeoutSeconds: number };
type TestService = "postgres" | "redis";
type ExecutionResult = {
  services?: TestService[];
  exitCode: number | null;
  durationMs: number | null;
  setupFailure?: {
    reason: "metadata" | "package" | "timeout" | "failed" | "registry" | "service";
    services?: TestService[];
    dependency?: string;
  };
  stdout: string;
  stderr: string;
  truncated: boolean;
  failure?:
    | "restore"
    | "edit"
    | "checkout"
    | "setup"
    | "start"
    | "infrastructure"
    | "timeout"
    | "uncertain"
    | "access"
    | "cancelled"
    | "expired";
  actualSha?: string;
  warm: boolean;
  changes?: { saved: number; unsaved: string[]; incomplete?: true };
  timing: {
    provisionMs?: number;
    checkoutMs?: number;
    restoreMs?: number;
    editMs?: number;
    captureMs?: number;
    setupMs?: number;
    reuseMs?: number;
    firstOutputMs?: number;
    releaseMs?: number;
  };
};
type ExecutionPayload = {
  baseline?: boolean;
  draftRevision?: string;
  digest?: string;
  executionId: string;
  turn: number;
  messageId: string;
  toolCallId: string;
  revision: RepositoryRevision;
} & (
  | { phase: "requested"; operation: ExecutionCommand; headSha?: string; requestedMs: number }
  | { phase: "provisioning"; queueMs: number }
  | { phase: "queued" | "checkout" | "reused" | "released" | "continuing" }
  | {
      phase: "setup";
      progress?: {
        step: number;
        total: number;
        timeoutMs: number;
        registry?: "npm" | "python" | "dotnet";
      };
    }
  | { phase: "copying"; setupMs?: number; restoreMs?: number }
  | { phase: "services"; services: TestService[] }
  | { phase: "running"; actualSha: string }
  | { phase: "output"; stream: "stdout" | "stderr"; text: string }
  | { phase: "completed" | "failed" | "cancelled" | "expired"; result: ExecutionResult }
);
```

Older event streams may contain `copying`, `services` or registry setup progress. Preserve those for replay. Current chats reuse a checkout. `result.changes` reports the number of files in the saved draft and up to 20 unsaved paths. If `changes.incomplete` is set the command ran but changes could not be captured. Refresh Changes after an edit or command that updates the draft.

For example, these are three selected `execution` payloads from a single turn, with intermediate phases omitted.

```json
[
  {
    "executionId": "8114ec15-128a-492e-8512-9e09dd2f41c6",
    "turn": 2,
    "messageId": "answer-2",
    "toolCallId": "call_7",
    "revision": {
      "provider": "gitlab",
      "ref": "main",
      "sha": "fedcba9876543210fedcba9876543210fedcba98"
    },
    "phase": "requested",
    "headSha": "fedcba9876543210fedcba9876543210fedcba98",
    "operation": { "command": "pnpm test", "cwd": "apps/api", "timeoutSeconds": 90 },
    "requestedMs": 3208
  },
  {
    "executionId": "8114ec15-128a-492e-8512-9e09dd2f41c6",
    "turn": 2,
    "messageId": "answer-2",
    "toolCallId": "call_7",
    "revision": {
      "provider": "gitlab",
      "ref": "main",
      "sha": "fedcba9876543210fedcba9876543210fedcba98"
    },
    "phase": "output",
    "stream": "stderr",
    "text": "Expected 43, received 42\n"
  },
  {
    "executionId": "8114ec15-128a-492e-8512-9e09dd2f41c6",
    "turn": 2,
    "messageId": "answer-2",
    "toolCallId": "call_7",
    "revision": {
      "provider": "gitlab",
      "ref": "main",
      "sha": "fedcba9876543210fedcba9876543210fedcba98"
    },
    "phase": "completed",
    "result": {
      "actualSha": "fedcba9876543210fedcba9876543210fedcba98",
      "exitCode": 1,
      "stdout": "",
      "stderr": "Expected 43, received 42\n",
      "durationMs": 910,
      "truncated": false,
      "warm": true,
      "timing": { "reuseMs": 960, "firstOutputMs": 780, "releaseMs": 240 }
    }
  }
]
```

- Group by task and execution UUID. Apply each `seq` once and retain commands across `task.status` events for the same answer. A new workspace goes through `provisioning`, `checkout` and optional `setup`. A warm workspace uses `reused`. Setup gets `AF_VERIFY_TIMEOUT_SECONDS` per step within the 20-minute allocation. A nonzero setup exit adds context to the first command's stderr. The command timeout starts at `running`. Compare `headSha` to `revision.sha` before attributing results to the branch head.
- Render output as plain text. Each command streams up to 32 batches of 4,096 characters. Its result holds up to 8,192 characters per stream. Use it as a summary, never append it to the same output twice. A completed command with exit 1 is evidence for Pi. Only `task.completed` finishes the answer. `released` ends that operation. Its checkout may still be available. `continuing` marks the service resuming.
- `client.cancel(id)` sends `POST /v1/tasks/:id/cancel`. Stop queued work immediately or wait for the active command to stop. Resume by sending another message. An expired queue wait has no command result. For `uncertain`, the command may have run. Optional `result.oomKilled: true` means the kernel recorded a memory kill inside the command box. Use `memoryKillExplanation` for guidance. Exit 137 alone does not establish a memory kill. A null exit code conveys no observed exit. A null duration means no command time was observed. Treat legacy zero placeholders on failed preparation, lost or cancelled work as unknown. Captured output can be partial. Never retry on reconnect.
- `requestedMs` starts at the first service claim. Provisioning `queueMs` starts at the box handoff. Result timings measure preparation, first output since command start and cleanup independently. `afterExecutionMs` measures from the persisted result to the first nonblank final response text. `totalMs` includes box waits and continuation. Timings omit stages that were skipped.
- The API handles [claims and updates](../packages/core/src/ports/execution.ts) internally. Clients never receive leases or repository credentials.

## Private drafts

The shared [schemas](../packages/core/src/api-contract.ts) and both client entry points add the following types. `CatalogResponse.editingAvailable?: boolean` enables private editing independently of command execution. For [GitLab drafts](cloud-run.md#gitlab-drafts-and-publication), send `intent: "edit"` when a working repository is selected and editing is available, even if `executionAvailable` is absent. On later turns check `chat.edit` separately from `chat.execute`. Repository entries can include `readOnly?: boolean`. Only the server can grant editing. Use the usual conversation messages. There is no public file-write endpoint. A citation with `draftRevision` refers to unpublished lines at that UUID over `sha`. Never link those lines to a provider URL.

```ts
type FileDiff = {
  path: string;
  oldPath: string | null;
  status: "added" | "modified" | "deleted" | "renamed";
  binary: boolean;
  additions: number;
  deletions: number;
  diff: string | null;
};
type DraftRevision = {
  id: string;
  historical?: boolean;
  parent: string | null;
  turn: number;
  action: string;
  digest: string;
  createdAt: string;
  completedAt: string | null;
};
type Draft = {
  id: string;
  editable?: boolean;
  publishable?: boolean;
  publication?: Publication;
  published?: Publication;
  base: RepositoryRevision;
  headSha: string | null;
  current: DraftRevision | null;
  history: DraftRevision[];
  latest: FileDiff[];
  partial: { revision: DraftRevision; files: FileDiff[] } | null;
  checks: {
    id: string;
    baseline?: boolean;
    turn: number;
    sha: string;
    revision: string | null;
    digest: string | null;
    current: boolean;
    operation: ExecutionCommand;
    result: ExecutionResult;
  }[];
};
type TaskChanges = {
  baseBranch: string | null;
  baseSha: string | null;
  branch: string | null;
  files: FileDiff[];
  draft?: Draft;
};
type DraftAction = {
  requestId: string;
  expectedRevision: string | null;
  expectedPartial: string | null;
  action: "restore" | "undo" | "discard" | "resume" | "drop";
  target?: string;
};
type DraftEvent = {
  turn: number;
  messageId: string;
  revision: string | null;
  phase:
    | "requested"
    | "restoring"
    | "editing"
    | "capturing"
    | "checkpoint"
    | "saving"
    | "saved"
    | "partial"
    | "restored"
    | "discarded"
    | "stale"
    | "conflict"
    | "failed";
  executionId?: string;
  toolCallId?: string;
  files?: { path: string; action: string }[];
  headSha?: string | null;
  persistenceMs?: number;
};
```

### Inspect changes

`client.taskChanges(id)` calls `GET /v1/tasks/:id/changes`. It describes the working repository. Pass `{ tla, repo }` as the last argument of `taskChanges`, `draftAction` and `publication` (query parameters `tla` and `repo`) for another of the chat's repositories. One that the chat does not hold yields 404. The stable draft ID is the task ID. The private branch field stays null. Before the first captured change the optional draft can be absent. Top-level files compare the pin with the current save. Latest compares that revision with its parent. History lists completed revisions newest first. Ask the agent about a particular edit turn to retrieve its parent comparison with `read_diff`. Partial files compare an interrupted checkpoint with the last completed save, or with the pin if there is no save. A null hunk indicates an omitted large diff. Binary files are unsupported for edits. `client.taskChangesSummary(id)` adds `summary=true` for a quick answer from what was last saved: it checks access but asks the code host for nothing. Every hunk and `evidence.diff` is null, and `headSha` repeats the base commit. Read the full changes before showing a diff or asking for a confirmation.

Checks list the last 32 completed command receipts. A current result requires an exact base, revision UUID and digest match. The flag identifies the tested inputs even on failure. Inspect exit, failure, output, truncation and test counts. An explicit base comparison has `baseline: true`, null draft fields and `current: false`. Older results remain in the event history.

An illustrative first save with a syntax check returns

```json
{
  "baseSha": "a7f7dabaf336bda98d2166848af15d9168b10bcf",
  "baseBranch": "main",
  "branch": null,
  "files": [
    {
      "path": "note.md",
      "oldPath": null,
      "status": "added",
      "binary": false,
      "additions": 1,
      "deletions": 0,
      "diff": "@@ -1,0 +1,1 @@\n+Accepts strings only."
    }
  ],
  "draft": {
    "id": "84e4d578-8521-4fa2-b70a-632069234d87",
    "editable": true,
    "base": {
      "provider": "github",
      "ref": "main",
      "sha": "a7f7dabaf336bda98d2166848af15d9168b10bcf"
    },
    "headSha": "a7f7dabaf336bda98d2166848af15d9168b10bcf",
    "current": {
      "id": "f7dbafe0-27a5-42e9-a3fb-22beab27b861",
      "parent": null,
      "turn": 3,
      "action": "edit",
      "digest": "ff159eb42cc7c2c15769289c5abe8b0594a3682c4c425afd75d81eb677ab6eb4",
      "createdAt": "2026-12-19T09:22:00.120Z",
      "completedAt": "2026-12-19T09:22:08.205Z"
    },
    "history": [
      {
        "id": "f7dbafe0-27a5-42e9-a3fb-22beab27b861",
        "parent": null,
        "turn": 3,
        "action": "edit",
        "digest": "ff159eb42cc7c2c15769289c5abe8b0594a3682c4c425afd75d81eb677ab6eb4",
        "createdAt": "2026-12-19T09:22:00.120Z",
        "completedAt": "2026-12-19T09:22:08.205Z"
      }
    ],
    "partial": null,
    "latest": [
      {
        "path": "note.md",
        "oldPath": null,
        "status": "added",
        "binary": false,
        "additions": 1,
        "deletions": 0,
        "diff": "@@ -1,0 +1,1 @@\n+Accepts strings only."
      }
    ],
    "checks": [
      {
        "id": "1a888775-ce25-4b99-9ba3-9748608cf914",
        "turn": 3,
        "sha": "a7f7dabaf336bda98d2166848af15d9168b10bcf",
        "revision": "f7dbafe0-27a5-42e9-a3fb-22beab27b861",
        "digest": "ff159eb42cc7c2c15769289c5abe8b0594a3682c4c425afd75d81eb677ab6eb4",
        "current": true,
        "operation": {
          "command": "node --check index.js",
          "cwd": ".",
          "timeoutSeconds": 30
        },
        "result": {
          "exitCode": 0,
          "stdout": "",
          "stderr": "",
          "durationMs": 149,
          "truncated": false,
          "warm": false,
          "actualSha": "a7f7dabaf336bda98d2166848af15d9168b10bcf",
          "timing": {
            "restoreMs": 121,
            "checkoutMs": 515
          }
        }
      }
    ]
  }
}
```

### Recover or change the saved revision

`client.draftAction(id, body)` calls `POST /v1/tasks/:id/draft` and returns the authoritative `TaskChanges`. Confirm the specific action with the requester. Supply both observed UUIDs, including explicit nulls. For example, after an interruption following the save above, the requester can adopt the partial files with

```json
{
  "action": "resume",
  "requestId": "055e456a-bca8-47f1-aee5-2606973feaf6",
  "expectedRevision": "f7dbafe0-27a5-42e9-a3fb-22beab27b861",
  "expectedPartial": "d6d06ca2-30d2-4c55-83d1-46f0ec34037b"
}
```

- Resume appends a revision from the checkpoint. Drop removes only partial work. Resolve a pending partial before another edit. Neither action reruns the request.
- Restore requires `target` set to a completed UUID from this task. Omit it for every other action. Undo returns to the current revision's parent or the base. Discard returns to the base. Each appends a new revision and invalidates earlier checks. Deleting the chat removes its history.
- Retry the identical action with its original request UUID. It returns the latest view without another transition. A changed payload for the same UUID, stale expectations, a busy chat, read-only policy or an invalid transition yields 409. Refresh and review again. Other users receive 404. The owner must still have repository access. Failed authorization yields 403.
- Compare `headSha` with `base.sha`. A different value means the branch moved. Null means the head is unavailable. Edits require a matching head. Inspection or local history changes never repin the chat. Use a new chat to work on a newer head.

### Replay editing activity

Use the existing SSE cursor and `conversationEventSchema`. Pair a `draft` request with its `execution` by UUID. The latter reports waiting, preparation, output, release and continuation. Edits carry operation names and paths in draft events. An execution's optional revision and digest identify the input. The checkpoint identifies the captured output. For example, a saved payload for the preceding completed edit is

```json
{
  "phase": "saved",
  "turn": 3,
  "messageId": "answer-3",
  "revision": "f7dbafe0-27a5-42e9-a3fb-22beab27b861",
  "persistenceMs": 3
}
```

A checkpoint or saving event is provisional. Only saved, restored and discarded events reflect committed transitions. Refetch changes after these, a partial, failure, conflict or terminal turn. Invalidate old checks on stale. On reconnect apply each sequence once and refetch after a gap. Never resubmit an edit from a stream event. The shared client handles transport for web, CLI and MCP. Existing task consumers can ignore the new event and optional fields. No service credentials or file bodies travel in draft activity.

## Publish a private draft

Use `client.publication(id, body)` for `POST /v1/tasks/:id/publication`. The requester must still have repository access. The catalog can advertise `publicationAvailable: true`. Check `draft.publishable` on the current task too. All actions return the latest `TaskChanges`. A successful HTTP response can mean queued work. Read `draft.publication` for the latest action and `draft.published` for the last completed destination. Both are optional. Older clients can ignore them.

### Prepare and confirm

Wait for a completed, nonempty revision and resolve any partial edit. Use a new branch for the first publication. Set `request` only for the first hosted publication. This example prepares a preview. To create a ready PR or MR in one step, include `createRequest: true` with the request. After preparation the server queues the push directly. Omit the flag for preview and confirmation.

```json
{
  "action": "prepare",
  "requestId": "d5d36053-c5d7-4389-a13a-c13a3267e5ac",
  "revision": "f7dbafe0-27a5-42e9-a3fb-22beab27b861",
  "branch": "work/ledger-rounding",
  "message": "Round ledger entries once",
  "request": {
    "title": "Round ledger entries once",
    "body": "Keep sub-cent precision until the total is known."
  }
}
```

Message and title take 1–180 characters on one line. Body takes 1–8,000. The preview includes the action UUID in the commit trailer and request description. Use only public fields the developer wrote or chose from an [offer](#offered-by-the-agent). Preparing replaces an earlier idle preview. Changing the text or draft requires another preparation.

Wait for `preparing` to become `ready`, `blocked` or `stopped`. Show the actual public payload, actor, repository, source and target, expected heads, base, revision, digest, commit and [evidence](../packages/core/src/api-contract.ts). A null `sourceHead` requires a new branch. `evidence.diff` is the complete proposed patch. The Changes panel can have abbreviated hunks. Evidence includes author identity, provider account, tree, policy and separate preparation, verification and review times in milliseconds. Never infer consent from a message, a passed check or a stream event.

All new previews use `policy: "host-ci-v1"`. The server fills `evidence.chatChecks` from recent commands in this chat that match the base SHA, saved revision ID and digest. Each entry has `command`, `cwd`, `exitCode` and an optional `failure`. Command output stays in the chat. An empty list means no matching results. Failed or missing checks remain visible and allow confirmation. The repository’s CI configuration determines which checks run after the push. Never report these results as CI success.

Older receipts may include `evidence.checks`, reviewer and findings. Preserve these fields for display. A plain Git push prepared this way still requires explicit confirmation.

Only after explicit confirmation copy the current action ID and its server-issued approval UUID into a new request.

```json
{
  "action": "confirm",
  "requestId": "fc49f12d-4192-408c-bb6d-9d46d8139b46",
  "id": "bf399c08-1e4d-45f8-a441-44619569c9e4",
  "approval": "01ed4af2-6028-43a6-a597-a8904b3ef659"
}
```

The normal sequence is `queued → pushing → pushed → creating → published`. Plain git and follow-up commits skip creation. A follow-up uses the same source and original target. A linked open same-repository request receives the commit without changing its title, body, reviewers or draft status. In a chat started from a [suggestion](#project-suggestions), the first commit is already a follow-up to that request. The target branch may have moved since, because the request merges into it either way.

### Offered by the agent

When an editing turn ends at a point the agent judges ready to publish, or the requester asks to publish, the final `task.completed` payload can include `publicationOffer: { revision, digest, message, request: { title, body } }`. The server keeps it only when `revision` and `digest` match the draft that the turn leaves current. Show it as a publish action only for the latest turn, while `draft.current` still has that ID and digest and `draft.publishable` is true. Send `request` only for the first hosted publication. The web app labels the action Create PR, Create MR, Push branch or Commit to match.

The primary action sends a regular follow-up with `turn.intent` set to `edit` and `turn.publicationRevision` set to the saved revision ID. The server first asks the code host for the branch, and answers 409 with the reason when it has moved or is gone. The agent then writes the public text and pushes within that turn. The first push of a plain Git branch without a request still prepares a preview with `prepare_publication`. A changed draft, partial edit or queued turn prevents this handoff. Use the chat’s normal Stop action during the reply or checks. The requester can also choose **Edit details first** to submit exact text via `prepare`. For new hosted requests both paths set `createRequest: true` on the turn or prepare action. The Changes sidebar links to `draft.published.link`. A push asked for in the chat, with the button or in words, is the requester’s approval: a plain Git push or follow-up commit then has `confirmed: true` and goes from `preparing` to `queued` without a `ready` preview. Submitted via `prepare`, they still require confirmation.

Such a push runs in the middle of the turn that asked for it. The task goes back to `queued` until the push has ended. The turn then goes on with the result, so its one `task.completed` can say what was pushed and propose the replies that tell of it. The timeline shows the push as an `agent.tool` event for `offer_publication`. Its `publication` events carry `answer`, the `messageId` of the message that the turn is writing. While that turn runs, show the push as a step of its work and keep the message box open: messages reach the agent when it goes on. Place the link to the request below the finished message. A message that arrives before the push starts is read first. Stopping the turn stops its push too. A write that has already reached the host stays there.

### Recovery and replay

| Action      | Required fields besides `action` | Behavior                                                                                                                                                                |
| ----------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stop`      | `requestId`, `id`                | Cancel preparation, an idle preview or pending work. Before the write starts this prevents dispatch. After dispatch inspect the receipt for known or uncertain effects. |
| `reconcile` | `requestId`, `id`                | Read the host again from `uncertain` or `missing`. The `reconciling` job can recognize success or a missing creation step. It cannot send a write.                      |
| `finish`    | `requestId`, `id`, `approval`    | After a separate confirmation in `missing`, enter `finishing` and create only the missing request if still needed.                                                      |

`pushed` records a confirmed branch write. `attempted` tracks a request submission with no definitive rejection. After an ambiguous send, `reconcile` returns to `missing` and clears `attempted` only when the host answers and has no request for the branch. If the host cannot be read, or a request does not match, the result stays `uncertain`. Do not start another publication to get around this. New turns, changes to saved work and deletion are blocked while jobs run or the destination is reserved, including `missing` and `uncertain`. A stopped or blocked preflight preserves the draft. An idle preview does not lock editing. A later revision invalidates its confirmation even when the bytes match.

Retry the same body with its original request UUID. Reusing a key with changed inputs yields 409. A second confirmation of the same action and approval cannot queue another push, even with a different key. Invalid bodies yield 400. Another requester sees 404. Denied repository reads yield 403. An unavailable capability, busy task, branch reservation, invalid transition or stale input can yield 409. Worker failures appear in `phase` and `issue`. Refresh the task and changes after any lost response.

Consume requester-only `publication` events using the same ordered SSE cursor. Payloads include `id`, `actor`, `revision`, `phase`, `repository`, `branch`, `target`, `pushed` and optional `messageId`, `commit` and `link: { number, url }`. A push made within a turn also has `answer`. The envelope supplies the timestamp. The optional `operation` identifies a `pull-request`, `merge-request`, `push` or follow-up `commit`. During `preparing`, updates with `progress` describe `building`, `setup`, `check`, `review` or `rechecking` in `progress.step`. Setup and check updates identify the `base` or `draft` target. Each check includes its one-based index, total and optional kind (lint, typecheck or test). Progress carries no shell output and leaves the phase unchanged. Refetch task detail and changes after transitions and reconnects. A successful receipt advances the base to the new source commit and starts an empty revision with action `published`. Earlier revisions marked `historical` remain inspectable but cannot be restored across the base change. Deleting a resolved chat removes its private history and leaves public effects in place.

## Private GitLab reviews

Check `(await client.me()).reviewsAvailable === true`. [Enable Reviews](cloud-run.md#read-only-gitlab-reviews) separately. The signed-in requester needs a linked personal GitLab identity with a usable token. Every operation checks the immutable account ID against GitLab. Shared credentials and catalog access cannot authorize a review. Requests use the authenticated API under the web base path. Responses are private and must never enter persistent browser caches.

### Find and inspect

The [shared schemas](../packages/core/src/review-contract.ts) define the wire fields. Questions, diagnoses and explicit edit requests queue service turns. POST reads keep URLs and revision data out of access log paths. The reader uses GET against the configured GitLab installation with redirects disabled. [Human discussion actions](workspace-discussions.md) are the only review mutations sent to GitLab. The API records an intent before each write. [CI job and trace reads](workspace-ci.md) have separate switches.

| Client call                    | HTTP under `/v1`                     | Request and result                                                                                                                                                                                                                                                                                               |
| ------------------------------ | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reviews(role, page)`          | `GET /reviews?role=requested&page=1` | Choose `requested` or `authored`. Returns `{ items, next }`. Each open row has `project` (numeric ID), `iid`, `slug`, `title`, `author`, `draft` and `updated`. Deduplicate by project and IID within each role on this instance.                                                                                |
| `openReview(url)`              | `POST /reviews/open`                 | Send `{ url }` with the full canonical link, up to 1,500 characters. The configured origin and installation path must precede `group/subgroup/project/-/merge_requests/7`. Use the overview URL without query, fragment, extra tabs or encoded paths. Returns `{ project, iid }` after project and MR checks.    |
| `reviewDetail(key)`            | `POST /reviews/detail`               | Send `{ project, iid }` from the list or link. The response adds `url, created, source, target, state, head, reviewers, approvals, conflicts, mergeStatus, pipeline, fork, pin, discussions, chat` to the list row.                                                                                              |
| `reviewDiff(pin)`              | `POST /reviews/diff`                 | Send the complete pin below. Returns `{ partial, files }`. Each file has `oldPath, newPath, status, omitted, lines`. A line has `{ old, new, text }` with one-based numbers, null on an absent side and both null for a hunk header.                                                                             |
| `reviewDiscussions(pin, page)` | `POST /reviews/discussions`          | Send `{ pin, page }` using the next page from detail. Each page has `{ threads, next, partial }`. A thread has `{ id, unresolved, notes }`. A note has `id, author, created, body, placement, anchor`. Only `current` anchors can navigate to loaded lines. Preserve `outdated` and `unplaced` notes separately. |
| `askReview(body)`              | `POST /reviews/ask`                  | Send `{ pin, requestId, question }` with a fresh UUID and 1–4,000 trimmed characters. Returns `{ taskId, turn }`. Wait for the answer before asking again.                                                                                                                                                       |

For example, copy this shape from `detail.pin` for a question or diff. Compare every field on refresh. The three commits correspond to the [GitLab diff version](https://docs.gitlab.com/api/merge_requests/#retrieve-a-merge-request-diff-version).

```json
{
  "project": 81,
  "iid": 7,
  "version": 32,
  "base": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "start": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "head": "cccccccccccccccccccccccccccccccccccccccc",
  "source": "fix/rounding",
  "target": "main",
  "state": "opened"
}
```

Only open, same-project requests with matching MR and diff references can receive questions. A missing pin means the current diff is unavailable or the source is unsupported. A null conflict or reviewer field is unknown. Approvals are null when unavailable, otherwise `{ approved, remaining, by }`. Pipeline status is the reported status for the current SHA, `outdated` for a mismatch, `unknown` for a missing status or `unavailable` when absent. Treat checks in progress as pending. No local check substitutes for GitLab.

Lists and discussions request 25 items per page, starting at 1. Follow `next` until null. On refresh start again at page one. GitLab can reorder open requests between pages. A thread with `unresolved: null` is a comment. Counts cover only loaded, visible threads. System, internal and confidential notes are omitted. Each note is limited to 4,000 characters within a 64,000-character page budget. A provider response has a 6 MiB limit and a 15-second timeout. A diff includes up to 200 files, 64,000 patch characters per file, 256,000 total and 5,000 patch lines. Omission reasons include `binary`, `collapsed`, `too large`, `protected` and `unavailable`. Empty patches without a binary marker remain unavailable. Treat `partial` as incomplete evidence.

### Private replay and retries

The shareable application path is `/reviews/:project/:iid` under the configured prefix. Each visitor authorizes separately. The first question uses the requester's existing private publication receipt for this GitLab URL and IID when available. An unrelated MR uses a private conversation with `reviewOnly: { project, iid }` and no selected repository. Review questions always use the Reviews endpoint, including on a coding chat. Ordinary coding messages remain separate and cannot steer an active review. Review questions have no access to drafts, commands or publication tools. A separate edit can start from selected evidence.

A detail read returns `chat: null` or `{ taskId, published, busy, turns, fixes? }`. The last 50 review turns are ordered by the original task turn number. Each has `{ turn, pin, question, pending, answer }`. A null answer with `pending: false` indicates interruption or failure. A completed answer contains `{ text, stale, citations }`. Citations identify inspected hunks with `{ path, side: "old" | "new", line }` or discussions with `{ note }`. Treat an answer as historical whenever `stale` is true or its pin differs from the current pin. Refresh and ask again against the new pin.

Task SSE uses the existing status and terminal events. Completion contains a generic pointer. Only freshly authorized review detail returns the question and answer. After reconnect, replay by sequence and refetch detail. Never submit a question because an event arrived. The service verifies the pin again before inference and rechecks access on completion. The [tool-free Pi step](../packages/core/src/agent/pi/review.ts) sees up to 40,000 characters of numbered patch evidence and 8,000 of first-page note evidence plus up to three prior answers on the same pin. It has no access to the coding transcript. A detected secret, tool request or missing valid citation when references are supplied can prevent completion. Secret detection is best effort.

Retry the identical question with its original UUID while authorized on the same pin. A different body for that requester's UUID, concurrent work on that chat or a changed revision yields 409. Invalid input yields 400. Lost personal or project access yields 403. Disabled routes yield 404. Clear evidence immediately on denial. Oversized provider responses yield 413, rate or capacity limits 429 and provider failures 502. The web app refreshes on request, focus and reconnect, polls visible pages every 90 seconds and checks pending answers every three seconds. Rate limits delay retries for 90 seconds or longer, up to ten minutes. Hidden pages discard their data. Tabs on the same account can exchange invalidations without sending review content.

### Fix in chat

Offer `client.fixReview` only when `chat.fixes` is true on an open MR with a published link. Wait until `chat.busy` is false. Use the current pin, task and returned thread versions or pipeline and job IDs. The authenticated request to `POST /v1/reviews/fix` returns `{ taskId }`. Navigate to that existing chat and replay its events.

```ts
await client.fixReview({
  requestId: crypto.randomUUID(),
  taskId: chat.taskId,
  pin,
  selection: { kind: "discussions", threads: selected.map(({ id, version }) => ({ id, version })) },
  // For a job use { kind: "job", pipeline: pipelineId, job: jobId }.
});
```

Retry the same selection, pin and request ID on a lost acknowledgement. The [service](../apps/api/src/reviews.ts) checks personal identity, project, current pin and selected evidence. The [task lock](../packages/db/src/store.ts) validates the original requester, writable repository, last published commit, branch, target and MR. Changed selections and partial drafts block a new edit. The service stores references and a digest for the turn, checks again before and after inference and supplies the bounded selection as untrusted model context. Review evidence stays out of the request, event replay and persisted model inputs. Generated answers and edits can reflect that evidence. A completed edit uses [Changes](#inspect-changes) and the same explicit [publication gates](#publish-a-private-draft). No reply, resolution or pipeline restart is implicit.

## Repository requests

`GET /tasks/:id/requests` lists the pull requests (GitHub) or merge requests (GitLab) of the task's repository for the task's requester, most recently updated first. `state` is `open` (default), `merged`, `closed` or `all`. Each page holds up to 20 rows, the count behind every state and `next`, the host's cursor for the following page. Pass it back as `cursor`. The task detail names the host in `requestsProvider` when the list is available. The web panel uses it to offer a **Pull requests** or **Merge requests** tab beside the chat.

`scope` is `repository` (default) or `chat`. A chat's list holds only the requests opened from the branch the task published, and is empty without asking the host until there is one. Every answer names that branch in `chatBranch`, or `null`, so the repository's list can mark the chat's own rows. The web panel opens on the chat's list and keeps the repository's one click away.

`GET /tasks/:id/requests/:number` returns one request for reading in the panel: the row's fields plus its description, line and file counts, who approved it, the check runs or pipeline jobs of its latest commit, and up to 20 of its latest commits and comments. Descriptions and comments are cut at 20,000 characters. A GitLab instance that does not know the commit or job fields is asked again without them.

Reads follow the rules of [repository reads](pi-sdk.md#repository-reads): GitHub through the local machine's CLI session, GitLab with the caller's own token wherever people sign in with GitLab and the configured token otherwise. Repository access is checked on every page. Links outside the configured host are dropped. Both routes answer 404 for plain git and disabled hosts, 409 `gitlab_disconnected` without a personal token and 502 `requests_unavailable` when the host does not answer or does not have the request. They change nothing on the host.

## Example replay

```json
[
  {
    "seq": 101,
    "taskId": "c1",
    "type": "task.status",
    "createdAt": "2026-12-19T14:00:00.000Z",
    "payload": { "status": "running", "messageId": "answer-1" }
  },
  {
    "seq": 102,
    "taskId": "c1",
    "type": "repo.resolved",
    "createdAt": "2026-12-19T14:00:00.105Z",
    "payload": {
      "messageId": "answer-1",
      "revision": {
        "provider": "github",
        "ref": "main",
        "sha": "b4d287ac50ea98de435adc24b2a0b8d94efc71d1"
      }
    }
  },
  {
    "seq": 110,
    "taskId": "c1",
    "type": "agent.tool",
    "createdAt": "2026-12-19T14:00:01.100Z",
    "payload": {
      "role": "author",
      "messageId": "answer-1",
      "tool": "read_file",
      "toolCallId": "read-3",
      "phase": "started",
      "summary": "Read src/auth.ts"
    }
  },
  {
    "seq": 111,
    "taskId": "c1",
    "type": "agent.tool",
    "createdAt": "2026-12-19T14:00:01.182Z",
    "payload": {
      "role": "author",
      "messageId": "answer-1",
      "tool": "read_file",
      "toolCallId": "read-3",
      "phase": "finished",
      "summary": "Read src/auth.ts",
      "durationMs": 82,
      "isError": false
    }
  },
  {
    "seq": 112,
    "taskId": "c1",
    "type": "agent.message",
    "createdAt": "2026-12-19T14:00:01.550Z",
    "payload": { "role": "author", "messageId": "answer-1", "text": "The request hook " }
  },
  {
    "seq": 113,
    "taskId": "c1",
    "type": "agent.message",
    "createdAt": "2026-12-19T14:00:01.630Z",
    "payload": {
      "role": "author",
      "messageId": "answer-1",
      "text": "validates the bearer token in `src/auth.ts:12-18`."
    }
  },
  {
    "seq": 114,
    "taskId": "c1",
    "type": "task.completed",
    "createdAt": "2026-12-19T14:00:01.660Z",
    "payload": {
      "messageId": "answer-1",
      "turn": 1,
      "summary": "The request hook validates the bearer token in `src/auth.ts:12-18`.",
      "usage": { "inputTokens": 2487, "outputTokens": 108, "cachedInputTokens": 0 },
      "revision": {
        "provider": "github",
        "ref": "main",
        "sha": "b4d287ac50ea98de435adc24b2a0b8d94efc71d1"
      },
      "citations": [
        {
          "path": "src/auth.ts",
          "startLine": 12,
          "endLine": 18,
          "sha": "b4d287ac50ea98de435adc24b2a0b8d94efc71d1"
        }
      ],
      "timing": { "firstTokenMs": 810, "firstReadMs": 230, "firstAnswerMs": 1550 }
    }
  }
]
```

Example failed tool payload, recoverable within the same answer.

```json
{
  "role": "author",
  "messageId": "answer-2",
  "tool": "read_file",
  "toolCallId": "read-4",
  "phase": "finished",
  "summary": "Read src/old.ts",
  "durationMs": 3,
  "isError": true,
  "error": "File or directory not found at this revision."
}
```
