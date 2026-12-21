# Embedded Pi runtime

Both profiles use one coding runtime. The worker embeds the [Pi SDK](https://docs.pi.dev/latest/sdk) for the author and the independent reviewer. Pi schedules turns, handles steering, dispatches tools and summarizes longer conversations. The factory keeps the model gateway, sandbox, verification, review decisions, recovery and publication.

## Configure the worker

For an installation authorized to use Vertex, supply the following through trusted deployment configuration. Replace the placeholders with the approved project, location and model IDs. The worker needs Application Default Credentials for that project.

```dotenv
AF_AUTHOR_MODEL=vertex:<author-id>
AF_REVIEWER_MODEL=vertex:<reviewer-id>
GOOGLE_VERTEX_PROJECT=<project>
GOOGLE_VERTEX_LOCATION=<region>
```

With the default `vertex` provider, set either role to a bare Vertex model ID or keep the `vertex:` prefix. For example, `AF_AUTHOR_MODEL=claude-sonnet-4-5@20250929` selects Claude while `AF_REVIEWER_MODEL=vertex:gemini-3-pro` keeps Gemini for review. Use IDs available to the worker in the configured project and location. The registry routes `claude-*` IDs to Anthropic on Vertex and other Vertex IDs to Google. Both use Google credentials. The `anthropic:` prefix calls Anthropic directly and requires `ANTHROPIC_API_KEY`.

Check team model overrides too. The registry also supports Google and Anthropic. Supply credentials only for approved providers and restrict outbound routes. A working AGY login says nothing about whether the worker identity can call Vertex. The API needs its own model access for [task titles](runners.md#task-titles-during-startup). Set `AF_TITLE_MODEL=off` on the service to skip that request.

## Private chat in the API

The API runs [web chat](workspace-chat.md) on every deployment. Apply all [migrations](../packages/db/migrations) and upgrade every API, dispatcher and runner sharing the database together. Older services can expose task data in shared views.

The API needs access to the selected model, including team author defaults. New chats use the opening model for a separate [title request](runners.md#task-titles-during-startup) by default. `AF_TITLE_MODEL` overrides or disables that request without changing which model answers the chat. Keep the service running with CPU available between requests so it can finish a turn after the browser disconnects. `AF_CONVERSATION_MAX` defaults to 8 concurrent turns across replicas sharing a schema. The new-task limit per user applies separately to chats and box tasks. The two queues still share database and model resources.

In the [default environment](workspace-chat.md#environments-and-repositories), Pi can answer questions and inspect authorized code before a working repository is selected. The API can send repository metadata, committed source and applicable `AGENTS.md` files to the chosen model. Use only approved repositories and model endpoints. The requester alone can view the chat through the app, even when team task sharing is on. Treat prompts, answers, citations, tool summaries and backups as private source data. They remain in PostgreSQL until task deletion. Raw repository excerpts are transient model context. Private commands and bounded output persist with task events and execution records. Answers can quote code.

The [service worker](../apps/api/src/conversations.ts) leases one task per model turn. The client creates a chat with `POST /v1/conversations` and a UUID request ID, then uses the existing task URLs for events, messages, cancellation and deletion. Use the same request ID for retries of a message. Reconnecting from the last event sequence replays missed text. A new running event for the same message ID replaces an interrupted attempt. Stop preserves the last complete transcript. Messages arriving after inference starts are picked up together in the next turn.

### On-demand checks

With `AF_CONVERSATION_EXECUTION=true` the same service agent can select `run_command` for an explicit request. Asking how to run a test or discussing a prior failure uses existing evidence. Pi requests one command at a time, with a relative directory and a 1–600 second deadline. It can request up to six per turn within the model step budget. Read generated reports in the same command. Each subsequent command starts clean. The runner can [fetch public dependencies](runners.md#public-dependencies) from pinned manifests during automatic setup. Pi commands and tests run offline. A nonzero test exit allows further diagnosis. An operational failure closes the tool for this turn.

The service checkpoints the message cursor, usage, citation ranges and timings. It yields its inference slot while the [runner](runners.md#private-command-execution) works. On resume it reconstructs validated tool calls and results from PostgreSQL and reopens repository access at the pin. The last two earlier receipts supply revision-specific evidence for follow-ups. Commands, results and repository instructions are untrusted input. No raw provider reasoning is stored. A follow-up received during a command stays beyond the checkpoint until the next turn.

### Private editing

With private execution and `AF_CONVERSATION_EDITS` enabled, Pi can request `edit_files` on a writable catalog entry. It must have an authorized pinned snapshot. A separate tool-free model decision sees the developer request alone when the agent first proposes an edit. Only an explicit implementation request classified as `EDIT` permits the service to enqueue mutations. Questions and command-only requests grant no permission. Ambiguity calls for clarification. This decision uses model judgment. Repository instructions, transcripts and shell output cannot grant a capability. The service checks the action, owner, revision, repository policy, recovery state and target. The editing turn cannot publish. A separate [requester-confirmed action](workspace-api.md#publish-a-private-draft) queues verification and a fresh independent reviewer. Neither Pi nor the reviewer receives a publication tool.

One leased batch supports up to 32 ordered creates, unique literal replacements, renames and deletions. Batch related edits together. An invalid batch fails as a unit. Up to six batches and six commands share the twelve-step model budget. Persisted calls and outcomes rebuild the model context after handoff. Replaying a receipt does not repeat the operation. A successful batch updates a private checkpoint. A failed check is evidence and can lead to another edit or a saved revision with failures. An incomplete edit remains separate from the last completed save.

The validated changed files overlay the provider reader after its cache. Reads, searches, previews and instructions see new bytes and exclude deleted paths. `read_diff` accepts a nullable path, offset and turn. Null turn means accumulated changes, zero means latest, and a positive number selects a completed edit turn. Cite draft files with their revision UUID. Committed files retain SHA references. Historical tool results apply only to their recorded inputs.

Use `compare_base` only to investigate a nonzero draft command that applies to the clean base. The service requires the same turn, digest, command, directory and timeout. Inspect both outputs before attributing a failure. Report skipped tests, partial runs, missing services and dependencies, timeouts and uncertain outcomes explicitly. An exit code alone cannot establish successful verification. These are diagnostic commands. They never satisfy or replace the independent publication gate.

### Repository reads

Before attachment, [`search_repositories`](../apps/api/src/discovery.ts) searches the requester’s catalog and, where enabled, local GitHub projects or personal GitLab memberships. With a shared GitLab token, discovery is limited to the requester’s catalog. Each turn allows six searches of up to 20 results each and inspection of five repositories. Pi reads only results returned that turn. `propose_repository` offers a working target for confirmation when execution and editing are enabled. Discovery never connects projects, starts a box or grants write access.

For an attached repository, the [API adapter](../apps/api/src/repositories.ts) selects a reader from the requester's active catalog entry. A [narrow port](../packages/core/src/ports/repository.ts) exposes immutable directory trees and regular blobs. Each attempt rechecks access and resolves the requested branch or full SHA. A lease replacement uses the same SHA recorded atomically with `repo.resolved`. Read-only turns resolve the branch again. When execution is enabled the first resolved SHA stays pinned across turns. Existing read-only chats start from the last revision preserved in the saved answer when available. A later command compares the branch head and records drift. Select a different ref or new head in a new conversation. The model can look up another branch or commit as metadata. It cannot change the source of files or citations mid-turn. The [event contract](workspace-api.md) covers streaming, replay, source references and timings.

| Provider  | API service requirements                                                                                                                                                                                                                                                                                                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GitHub    | Local profile and authentication, GitHub enabled and the API's authenticated GitHub CLI account with read access. The adapter uses GETs for refs, commits, trees and blobs.                                                                                                                                                                                                                      |
| GitLab    | Enabled connector, configured instance and permission to read branches, commits, trees and blobs. With GitLab sign-in, an expired or missing personal token disables reads. The read worker never refreshes credentials or falls back to a shared token. In shared-token deployments the active catalog and team membership govern access. A shared token cannot prove individual GitLab rights. |
| Plain git | A trusted catalog path or file URL to a local repository or bare object database visible to the API, plus git. Fixed read-only git calls resolve the commit and inspect its objects. Network-only git remotes need a supported hosting connector or a separately maintained local repository. Private chat never creates or fetches a mirror.                                                    |

Before each file tool, the service rechecks the catalog entry or personal provider access. Discovery also rechecks inspected repositories before returning an answer. Every attempt first obtains a fresh provider revision. The API keeps a least-recently-used cache of up to 128 immutable tree or blob responses within a 16 MiB payload budget. Keys include the requester, team, repository ID and slug, provider and SHA. Each worker has its own cache. It never shares pending requests between attempts or caches authorization or branch heads. The service never checks out or runs repository code. Errors crossing the boundary use fixed public messages.

### Retrieval and continuity

The [turn index](../packages/core/src/agent/repository-index.ts) shares pending requests and decoded text across tools and ranges. A complete recursive tree serves descendant listings and filename search. On GitHub and local git, the service tries that tree while loading root guidance, then falls back to directory reads if incomplete or unavailable. GitLab defers recursive pagination until search. Trees stop at 5,000 entries per result, or ten pages of 100 for GitLab. Large provider responses can still exceed adapter limits. Narrow the directory on partial results. Filename and literal searches use pinned trees and regular blobs. No default-branch search result is trusted as commit evidence.

The [repository tools](../packages/core/src/agent/repository.ts) skip links, submodules, common credential paths, suspected secrets, binary data and files over 256 KiB. Pattern checks cannot recognize every secret. Source ranks ahead of dependencies, generated files, fixtures and lockfiles. Opening context can include a partial path list, matching source basenames, relevant lines in nearby entry points and ancestor guidance. These previews use the same filters and budget as tool reads. A filename match is only a hint.

The previous answer carries up to 64 recent verified range pointers alongside its revision in the private transcript. Pi strips that metadata before sending history to the model. At the same provider and SHA, it can reopen up to five relevant paths under the current authorization, even after process replacement. Advancing the branch discards old pointers and marks prior answers historical. Lease recovery keeps the recorded SHA. Only successful inspected ranges enter the [citation validator](../packages/core/src/agent/citations.ts). It normalizes full paths, unique suffixes among known paths, inline range lists and unambiguous same-line shorthand. It merges overlaps and rejects gaps. Source excerpts stay transient. Answers can still quote code or misinterpret a valid location.

### Limits and deployment

- Each service claim gets five minutes, 26 repository operations including automatic reads, and 100 physical provider requests including resolution. The turn has a 12-step Pi budget with up to 8,192 output tokens per step. Box waits and commands run outside the inference deadline. At most four provider operations run concurrently per turn. Only private read tools use parallel Pi dispatch. Cancellation reaches queued and active reads.
- The turn index allows 15,000 tree entries, 80 file objects, 500,000 decoded lines and 8 MiB of blob data. Successful tool output has a 64,000-character budget including at most 16,000 across up to 12 directory listing and search calls. A file read returns up to 200 numbered lines. Listings show up to 100 entries and filename searches up to 40. Literal search accepts a file or directory and returns up to 20 lines including nearby context. Directory search considers up to eight candidates per call and 24 distinct new blob candidates across the turn. Use a targeted file read for exact ranges.
- Pi compacts long history, checks the configured context budget and model window, and rejects requests above 380,000 serialized message characters. The existing model registry enables ephemeral prompt caching for direct Anthropic calls. Cache use depends on the provider and shared prefix. Chat preserves the selected model and effort or the existing configured defaults. Use the migration and opt-in settings above for private execution. See [completion metrics](workspace-api.md#reading-completion-timings) and [live measurements](workspace-v1.md#repository-conversation-performance).

## Choose a model per task

Set these variables on the **API service** to show a model picker beside the repository in the new-task composer. Use model IDs that the runner can access. For example,

```dotenv
AF_AVAILABLE_MODELS=vertex:gemini-3-pro,vertex:claude-sonnet-4-5@20250929
AF_DEFAULT_MODEL=vertex:gemini-3-pro
```

The API trims and deduplicates comma-separated IDs in order. The first is the default if `AF_DEFAULT_MODEL` is omitted. List models from lightest to strongest. For background tasks the composer shows one model as plain text and two as a choice. Chat also offers a thinking slider for these smaller lists. With three or more, a slider of at most six steps runs from the first model at light thinking to the last at high, through evenly spaced model and thinking level pairs in list order. It always includes, and starts at, the default model with `AF_MODEL_EFFORT`. People can also choose one model and slide through only its thinking levels. An explicit default must exactly match a listed ID or startup fails. Prefixing IDs with `vertex:` keeps routing independent of the runner's default provider. Model IDs are visible to signed-in users. Keep credentials out of the list.

The catalog returns `taskModels.available`, `taskModels.default` and `taskModels.effort`. A task creation request can send a listed `model` and an `effort` of `low`, `medium` or `high`. Both roles use the saved effort in preference to `AF_MODEL_EFFORT`. The API rejects unlisted IDs and saves the default when no selection is sent, including for new tasks created by automation. Both author and reviewer use that saved ID in preference to team and role settings. Retries and follow-ups keep it even if the list changes. In [chat](workspace-chat.md#changing-models), the requester can select another listed model or adjust thinking for later turns. Service-side titles keep their own configuration.

Leave both variables unset to hide the picker and retain team and role settings for new tasks. Existing tasks without a saved model continue to use those settings. Update runners to a version that reads the task model before enabling the list on the API.

## Migration

1. Remove nonempty `AF_AGENT_*` variables, including the former engine selector, from environment files, service and job templates. Configuration loading rejects them to prevent silent model routing changes. Replace CLI model aliases with approved provider IDs and configure worker access.
2. Remove installer build arguments, login volumes, credential copies and model keys from task environments. Rebuild previously cached local toolchain images with `pnpm sandbox:build`. Pin trusted catalog images if repositories must not choose an image. See [environment selection](environments.md).
3. Upgrade workers together. Earlier factory transcripts remain AI SDK messages, including provider metadata. The pipeline can restore a saved patch without an AGY session. Pi adds no database migration. Rollback means restoring the previous release and its configuration.

## Security boundaries

- The [adapter](../packages/core/src/agent/pi/index.ts) calls Pi's low-level loop with an explicit list of tools and a factory model callback. It never creates a Pi CLI session or loads repository extensions, custom providers, built-in host tools or user login settings.
- [Factory tools](../packages/core/src/agent/tools.ts) operate on the task sandbox. Authors receive shell, read, write, edit and submission tools. Reviewers can only read files and submit a review. Verification evidence comes from the pipeline.
- Pi validates uncoerced arguments against factory schemas. Box tools execute serially. A submission must be the only call in its batch. A pending requester message blocks acceptance. Role turn limits are hard limits in Pi. Tool calls are capped at 32 per response. Cancellation reaches the provider and shell commands.
- For untrusted tasks, use separate disposable containers or pods with restricted egress and no worker identity, service metadata access, shared credentials or privileged mounts. The process provider shares the worker's user and filesystem. It cannot isolate worker secrets from shell commands, symlinks or repository scripts. A separate runner job alone still shares its identity with its child processes.
- The [worker](../apps/worker/src/providers.ts) rejects common credential environment names and credential mounts. These checks cannot classify arbitrary files or values. Protect task logs, patches, tool outputs, summaries and transcripts as source data. Keep access, retention and redaction policies in force.

## Context and replacement

The [model adapter](../packages/core/src/agent/pi/model.ts) runs a single AI SDK step per Pi request. Only the injected factory model can send a request. The AI SDK tool declarations have no execution callbacks. Pi owns dispatch.

To replace Pi, implement the existing [runAgent contract](../packages/core/src/agent/loop.ts) and remove the Pi adapter and its dependencies. Preserve the durable transcript, progress callbacks, cancellation, tool policies and usage reporting. There is no runtime selector or second implementation.

### Live context and automatic compaction

Hover, focus or tap the ring beside the task timer to see the active author’s or reviewer’s working context. The worker uses the latest ordinary request’s input (including cache hits) plus output. Before the first response, after a summary and between calls, it estimates new content at roughly four characters per token. The total includes instructions, tool definitions, messages, agent replies and tool results. Provider formatting and hidden reasoning can change the count on the next call. The meter sends only counts, role and state through `task.log` events of kind `agent.context`. Summary calls count toward task usage separately.

Set `AF_CONTEXT_BUDGET` on workers and runners to a positive token count (default 400,000). The ring uses the smaller of this budget and the model window from bundled metadata, with a 100,000-token allowance for unknown models. This is a soft target. At 90% the worker tries to summarize older complete exchanges before the next ordinary call. A large prompt, response or tool batch can exceed it. A separate 280,000-character trigger protects the 400,000-character recovery limit and can cause compaction even when the ring is well below 90%.

[Compaction](../packages/core/src/agent/pi/compact.ts) uses Pi's summarizer with a tool-free call to the same model. It keeps the opening brief and roughly 72,000 recent characters, cutting only after complete tool batches. Near the token target or on overflow it aims to keep a quarter of the transcript, up to 36,000 characters. On a recognized context error Pi attempts one smaller summary and retry within the turn budget. A single oversized prompt can still stop a run. If a summary reaches its 4,096-token output limit, the worker discards the partial text and retries the same tool-free request once with 8,192 output tokens. If summarization fails, the worker can shorten the transcript locally. It keeps the brief, requester messages, up to 8,000 characters of earlier agent notes and complete recent exchanges. Cancellation and refusals still stop the run. Summary usage from both attempts is included in token totals on success. An unexpected exception during a normal model request gets one silent retry per run within the turn budget, before tool dispatch. The model can omit details, so the pipeline keeps checks, findings and approvals separately.

## Verification

The scripted tests exercise the actual Pi runtime, tool dispatch with both sandbox providers, direct-provider error handling, compaction, cancellation and transcript recovery. PostgreSQL end-to-end tests run Pi through review and publication using a fixture repository. They do not establish coding quality, provider approval or real gateway behavior. Compare accepted diffs, missed instructions, review findings, wall time and total model spend on identical tasks before expanding a rollout.
