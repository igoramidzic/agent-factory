# Embedded Pi runtime

Both profiles run the [Pi SDK](https://docs.pi.dev/latest/sdk) in the API process. Pi drives chat turns and tool calls. The service controls repository access, workspaces, model credentials and publication.

## Configure the service

For Vertex, grant the service identity access to the approved project and location. Configure Application Default Credentials and replace the following placeholders.

```dotenv
AF_AUTHOR_MODEL=vertex:<author-id>
GOOGLE_VERTEX_PROJECT=<project>
GOOGLE_VERTEX_LOCATION=<region>
```

With the default `vertex` provider, use a bare Vertex model ID or an explicit `vertex:` prefix. The registry also supports `google:` and `anthropic:` models. Supply the matching provider keys only to the service. Configure authorized outbound routes and certificate trusts.

## Private chat in the API

The API runs [chat](workspace-chat.md) on every deployment. Apply all [migrations](../packages/db/migrations) and [upgrade queue readers](runners.md) together. Older services may expose private chat data in shared views.

The API needs access to the selected model, including team author defaults. New chats use the opening model for a separate [title request](runners.md#task-titles-during-startup) by default. `AF_TITLE_MODEL` overrides or disables that request without changing which model answers the chat. Keep the service running with CPU available between requests so it can finish a turn after the browser disconnects. `AF_CONVERSATION_MAX` defaults to 8 concurrent turns across replicas sharing a schema. The new-task limit per user applies separately to chats and box tasks. The two queues still share database and model resources.

In a chat [without a project](workspace-chat.md#projects-and-repositories), Pi can answer questions and inspect authorized code before a working repository is selected. The API can send repository metadata, committed source and applicable `AGENTS.md` files to the chosen model. Use only approved repositories and model endpoints. The requester alone can view the chat through the app, including on shared deployments. Treat prompts, answers, citations, tool summaries and backups as private source data. They remain in PostgreSQL until task deletion. Raw repository excerpts are transient model context. Private commands and bounded output persist with task events and execution records. Answers can quote code.

The [conversation processor](../apps/api/src/conversations.ts) leases one task per model turn. The client creates a chat with `POST /v1/conversations` and a UUID request ID, then uses the existing task URLs for events, messages, cancellation and deletion. Use the same request ID for retries of a message. Reconnecting from the last event sequence replays missed text. A new running event for the same message ID replaces an interrupted attempt. A turn that fails, is stopped or is given up still saves the requester’s messages to the model’s history, with a note of why it ended. That write shares a transaction with marking the messages as read, so a later “try again” still has the request. Messages arriving after inference starts are picked up together in the next turn.

### On-demand checks

When [commands are enabled](runners.md#upgrade-a-running-factory), Pi can request `run_command` with a relative directory and a 1–600 second deadline. [Workspace setup](environments.md) runs once per checkout. Later commands can reuse tools, caches and generated reports. Text changes in eligible writable chats are captured in the private draft. Read the saved and unsaved change details before claiming an edit survived.

The service checkpoints the message cursor, Pi step count, usage, citation ranges and timings. It yields its inference slot while the [service](runners.md#how-chat-work-runs) handles the command. On resume it reconstructs validated tool calls and results from PostgreSQL and reopens repository access at the pin. The last two earlier receipts supply revision-specific evidence for follow-ups. Commands, results and repository instructions are untrusted input. No raw provider reasoning is stored. A follow-up received during a command stays beyond the checkpoint until the next turn.

### Private editing

Pi can request `edit_files` for an authorized, pinned, writable repository. [The service](../apps/api/src/chat-work.ts) replays the proposed changes against the provider snapshot and checks the resulting digest. Editing works without a shell. On publication the service collects matching checks already run in this chat. A requester action authorizes the push. See [preview and confirmation](workspace-api.md#publish-a-private-draft).

One leased batch supports up to 32 ordered creates, unique literal replacements, renames and deletions. Batch related edits together. An invalid batch fails as a unit. A turn allows up to 16 batches and 32 commands. After the first successful edit the turn gets eight additional steps to inspect changes, run checks and report results. Later edits and commands share that allowance. While the same service process resumes the turn, the model keeps what it read and said before the handoff, so it does not read the same files again. That memory is never stored: after a restart, or on another replica, persisted calls and outcomes rebuild the model context instead. When a long turn nears the model's context limit, its oldest tool results are dropped first. In turns that can edit or run commands, a sentence the model writes before a group of tool calls is recorded as a note and shown beside that work. The system prompt asks for focused checks while iterating and at most one whole-repository check at the end. Replaying a receipt does not repeat the operation. A successful batch updates a private checkpoint. A failed check is evidence and can lead to another edit or a saved revision with failures. An incomplete edit remains separate from the last completed save.

The validated changed files overlay the provider reader after its cache. Reads, searches, previews and instructions see new bytes and exclude deleted paths. `read_diff` accepts a nullable path, offset and turn. Null turn means accumulated changes, zero means latest, and a positive number selects a completed edit turn. Cite draft files with their revision UUID. Committed files retain SHA references. Historical tool results apply only to their recorded inputs.

Use `compare_base` only to investigate a nonzero draft command that applies to the clean base. The service requires the same turn, digest, command, directory and timeout. Inspect both outputs before attributing a failure. Report skipped tests, partial runs, missing services and dependencies, timeouts and uncertain outcomes explicitly. An exit code alone cannot establish successful verification. These are diagnostic commands. Check the CI result separately after publishing.

### Repository reads

In general and repository chats, [`search_repositories`](../apps/api/src/discovery.ts) searches the requester’s catalog and, where enabled, local GitHub projects or personal GitLab memberships (named searches include other projects visible to that user). With a shared GitLab token, discovery is limited to the requester’s catalog. Each turn allows six searches of up to 20 results each and inspection of up to five additional repositories. Only keys returned that turn work for discovery reads. With a working repository, Pi uses `other_*` tools for these read-only results. The primary and context tools keep their selected revisions and share the same turn budget. Setup, review fixes and publication previews exclude discovery. Without a working repository, `propose_repository` offers a target for confirmation when execution and editing are enabled. Browsing never connects projects, starts a box or grants write access. With `autoSelect` enabled on an unscoped request, a separate model call sees only the current message and may call `select_repository`. The service accepts an exact name or a path with shortened groups, checks uniqueness, verifies access and pins the selected revision before starting private work. If that finds nothing, `propose_repository` attaches its target through the same checks and restarts the turn there on the same lease. Steering, a Jira mention or a failed check leaves the target as an offer to confirm.

For an attached repository, the [API adapter](../apps/api/src/repositories.ts) selects a reader from the requester's active catalog entry. A [narrow port](../packages/core/src/ports/repository.ts) exposes immutable directory trees and regular blobs. Each attempt rechecks catalog access and sign-in, then resolves the requested branch. A pinned commit is used as is: the code host is contacted only when a file or listing is not cached, and its answer is what enforces access there. The revision and `AGENTS.md` reads that open a turn are recorded as activity only when they fail. A lease replacement uses the same SHA recorded atomically with `repo.resolved`. Read-only turns resolve the branch again. When execution is enabled the first resolved SHA stays pinned across turns. Existing read-only chats start from the last revision preserved in the saved answer when available. A later command compares the branch head and records drift. Select a different ref or new head in a new conversation. The model can look up another branch or commit as metadata. It cannot change the source of files or citations mid-turn. The [event contract](workspace-api.md) covers streaming, replay, source references and timings.

| Provider  | API service requirements                                                                                                                                                                                                                                                                                                                                                                 |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub    | Local profile and authentication, GitHub enabled and the API's authenticated GitHub CLI account with read access. The adapter uses GETs for refs, commits, trees and blobs.                                                                                                                                                                                                              |
| GitLab    | Enabled connector, configured instance and permission to read branches, commits, trees and blobs. With GitLab sign-in, an expired or missing personal token disables reads. The API never refreshes credentials or falls back to a shared token. In shared-token deployments the active catalog and team membership govern access. A shared token cannot prove individual GitLab rights. |
| Plain git | A trusted catalog path or file URL to a local repository or bare object database visible to the API, plus git. Fixed read-only git calls resolve the commit and inspect its objects. Network-only git remotes need a supported hosting connector or a separately maintained local repository. Reading source does not update the local repository.                                       |

Before each file tool, the service rechecks the catalog entry or personal provider access. Discovery also rechecks inspected repositories before returning an answer. Every attempt first obtains a fresh provider revision. The API keeps a least-recently-used cache of up to 128 immutable tree or blob responses within a 16 MiB payload budget. Keys include the requester, team, repository ID and slug, provider and SHA. Each API process has its own cache. It never shares pending requests between attempts or caches authorization or branch heads. Source reads require no checkout or shell commands. Errors crossing the boundary use fixed public messages.

### Checklists

For longer work the model keeps a [checklist](../packages/core/src/agent/checklist.ts) with one tool, `update_checklist`. It is a progress display, not a plan the service enforces: the model writes the steps, moves through them and rewrites them when the work changes.

- **Cost.** The tool goes in the same model message as other calls, including `run_command` and `edit_files`, which otherwise have to be sent alone. The list is shown as soon as its call is written, before the rest of the message is.
- **Steering.** A message that arrives while a list is open reaches the model with a note of where the list stands and a request to change it if the work changed.
- **Reminders.** A list that has not moved for ten model steps is mentioned once, and again after ten more.
- **Continuity.** The latest list is stored with the task. A turn that starts again goes on from it, and the next turn is told what an unfinished one left open.
- **The end of a turn.** The step in progress is checked off with the answer only when it is the last one. Any others stay open.

### Retrieval and continuity

The [turn index](../packages/core/src/agent/repository-index.ts) shares pending requests and decoded text across tools and ranges. A complete recursive tree serves descendant listings and filename search. On GitHub and local git, the service tries that tree while loading root guidance, then falls back to directory reads if incomplete or unavailable. GitLab defers recursive pagination until search. Trees stop at 5,000 entries per result, or ten pages of 100 for GitLab. Large provider responses can still exceed adapter limits. Narrow the directory on partial results. Filename and literal searches use pinned trees and regular blobs. No default-branch search result is trusted as commit evidence.

The [repository tools](../packages/core/src/agent/repository.ts) skip links, submodules, common credential paths, suspected secrets, binary data and files over 256 KiB. Pattern checks cannot recognize every secret. Source ranks ahead of dependencies, generated files, fixtures and lockfiles. Opening context can include a partial path list, matching source basenames, relevant lines in nearby entry points and ancestor guidance. These previews use the same filters and budget as tool reads. A filename match is only a hint.

The previous answer carries up to 64 recent verified range pointers alongside its revision in the private transcript. Pi strips that metadata before sending history to the model. At the same provider and SHA, it can reopen up to five relevant paths under the current authorization, even after process replacement. Advancing the branch discards old pointers and marks prior answers historical. Lease recovery keeps the recorded SHA. Only successful inspected ranges enter the [citation validator](../packages/core/src/agent/citations.ts). It normalizes full paths, unique suffixes among known paths, inline range lists and unambiguous same-line shorthand. It merges overlaps and rejects gaps. Source excerpts stay transient. Answers can still quote code or misinterpret a valid location.

### Limits and deployment

- Each service claim gets ten minutes, 60 repository operations including automatic reads, and 250 physical provider requests including resolution. The turn allows 64 Pi steps, or 72 after a successful edit, with up to 32,000 output tokens per step, thinking included. A step that reaches that limit or contains an unreadable tool call is discarded whole. The model is told so and continues in smaller steps, up to three times per claim. A turn that still fails logs a fixed `reason` and the provider’s `finishReason`, and the requester sees a message for that cause. Reaching a reading limit removes only the tools that read and search. Edits, commands and publication stay available until the final step, which is reserved for the answer or plan. A tool call in a step without tools is also discarded, and the model is asked to answer in words. Intent checks and history summaries count toward usage and timings separately from Pi steps. Box waits and commands run outside the inference deadline. At most four provider operations run concurrently per turn. Only private read tools use parallel Pi dispatch. Cancellation reaches queued and active reads.
- The turn index allows 15,000 tree entries, 160 file objects, 500,000 decoded lines and 8 MiB of blob data. Successful tool output has a 160,000-character budget per claim including at most 40,000 across up to 30 directory listing and search calls. A file read returns up to 400 numbered lines. Listings show up to 100 entries, or up to 400 files below a directory when asked for all of them, and filename searches up to 40. Literal search accepts a file or directory and returns up to 40 lines including nearby context. Directory search considers up to 16 candidates per call and 48 distinct new blob candidates across the turn. Use a targeted file read for exact ranges.
- Pi compacts long history, checks the configured context budget and model window, and rejects requests above 380,000 serialized message characters. The existing model registry enables ephemeral prompt caching for direct Anthropic calls. Cache use depends on the provider and shared prefix. Chat preserves the selected model and effort or the existing configured defaults. Check the current shell policy before requesting commands. See [completion metrics](workspace-api.md#reading-completion-timings) and [live measurements](workspace-v1.md#repository-conversation-performance).

## Choose a model per task

Set these values on the API to show a model picker. Use model IDs the service identity can access.

```dotenv
AF_AVAILABLE_MODELS=vertex:gemini-3-pro,vertex:claude-sonnet-4-5@20250929
AF_DEFAULT_MODEL=vertex:gemini-3-pro
```

The API trims and deduplicates comma-separated IDs in order. The first is the default when `AF_DEFAULT_MODEL` is omitted. List models from lightest to strongest. The catalog returns `taskModels.available`, `taskModels.default` and `taskModels.effort`. Submit a listed `model` and a supported `effort`, or omit them for deployment defaults. Leave both environment variables unset to hide the picker.

## Migration

Remove nonempty `AF_AGENT_*` settings and [retired worker settings](runners.md#upgrade-a-running-factory). Supply the service identity with provider credentials and rebuild custom images without model logins or keys.

## Security boundaries

- The [adapter](../packages/core/src/agent/pi/index.ts) calls Pi's low-level loop with an explicit list of tools and a factory model callback. It never creates a Pi CLI session or loads repository extensions, custom providers, built-in host tools or user login settings.
- [Public web reads](../apps/api/src/web-fetch.ts) check HTTP and HTTPS destinations and redirects, cap responses, reject private addresses and refuse environment proxies that would resolve the host again. `AF_CHAT_WEB_PROXY=true` allows such a proxy and relies on it to refuse internal destinations. `AF_CHAT_WEB=false` hides the tool. External content and tool output are untrusted evidence.
- The [adapter](../packages/adapters/src/providers.ts) rejects common credential environment names and credential mounts. Inspect every override. Restrict container networking, service metadata access and mounts. Shell network access is independent of the web tool.
- Process commands share the API identity, network and filesystem. Keep them disabled outside [trusted development](cloud-run.md#temporary-dev-shell-commands).

## Context and replacement

The [model adapter](../packages/core/src/agent/pi/model.ts) runs a single AI SDK step per Pi request. Only the injected factory model can send a request. The AI SDK tool declarations have no execution callbacks. Pi owns dispatch.

A replacement runtime must retain the [conversation contract](../packages/core/src/agent/loop.ts), including cancellation, streamed answers, tool authorization and receipt replay.

### Live context and automatic compaction

`AF_CONTEXT_BUDGET` sets a soft token budget. [Compaction](../packages/core/src/agent/pi/compact.ts) summarizes older exchanges with a tool-free model call. Important state such as the saved draft, command receipts and publication approval remains in PostgreSQL.

## Verification

See [the testing guide](testing.md) for scripted Pi conversations, checkout restoration, approval and provider recovery tests.
