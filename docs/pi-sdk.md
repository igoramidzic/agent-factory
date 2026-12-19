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

Private chat is opt-in. Apply [migration 0022](../packages/db/migrations/0022_conversations.sql) and upgrade every API, dispatcher and runner sharing the database before setting `AF_CONVERSATIONS_ENABLED=true` on the API. Older services can expose task data in shared views. Keep the updated readers in place when turning the flag off. Turning it off stops new chat submissions and processing. Pending turns wait until it is enabled again.

The API needs access to the selected model, including team author defaults. `AF_TITLE_MODEL` does not control chat. Keep the service running with CPU available between requests so it can finish a turn after the browser disconnects. `AF_CONVERSATION_MAX` defaults to 8 concurrent turns across replicas sharing a schema. The new-task limit per user applies separately to chats and box tasks. The two queues still share database and model resources.

Select **Private chat** in the composer, choose a repository and send a question. The API can send selected committed source and applicable `AGENTS.md` files to the chosen model. Use only approved repositories and model endpoints. The requester alone can view the chat through the app, even when team task sharing is on. Treat prompts, answers, citations, tool summaries and backups as private source data. They remain in PostgreSQL until task deletion. Raw file excerpts and tool calls are transient model context. Answers can quote code.

The [service worker](../apps/api/src/conversations.ts) leases one task per model turn. The client creates a chat with `POST /v1/conversations` and a UUID request ID, then uses the existing task URLs for events, messages, cancellation and deletion. Use the same request ID for retries of a message. Reconnecting from the last event sequence replays missed text. A new running event for the same message ID replaces an interrupted attempt. Stop preserves the last complete transcript. Messages arriving after inference starts are picked up together in the next turn.

### Repository reads

The [API adapter](../apps/api/src/repositories.ts) selects a reader from the requester's active catalog entry. A [narrow port](../packages/core/src/ports/repository.ts) exposes immutable directory trees and regular blobs. Each attempt rechecks access and resolves the requested branch or full SHA. A lease replacement uses the same SHA recorded atomically with `repo.resolved`. A new turn resolves the branch again. The model can look up another branch or commit as metadata. It cannot change the source of files or citations mid-turn. The [event contract](workspace-api.md) covers streaming, replay, source references and timings.

| Provider  | API service requirements                                                                                                                                                                                                                                                                                                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GitHub    | Local profile and authentication, GitHub enabled and the API's authenticated GitHub CLI account with read access. The adapter uses GETs for refs, commits, trees and blobs.                                                                                                                                                                                                                      |
| GitLab    | Enabled connector, configured instance and permission to read branches, commits, trees and blobs. With GitLab sign-in, an expired or missing personal token disables reads. The read worker never refreshes credentials or falls back to a shared token. In shared-token deployments the active catalog and team membership govern access. A shared token cannot prove individual GitLab rights. |
| Plain git | A trusted catalog path or file URL to a local repository or bare object database visible to the API, plus git. Fixed read-only git calls resolve the commit and inspect its objects. Network-only git remotes need a supported hosting connector or a separately maintained local repository. Private chat never creates or fetches a mirror.                                                    |

Before each tool the service checks the requester, team, active repository and any personal credential again. Each API process caches up to 128 tree or blob responses within a 16 MiB budget, partitioned by requester, team, repository, provider and SHA. Branch heads and access decisions are never cached. No model-selected shell, setup, checkout, edits, tests, publication or box handoff are available. A failed read produces a fixed public message. The model can continue from the transcript and explain when execution would require a box.

The [tools](../packages/core/src/agent/repository.ts) skip links, submodules, common credential paths, suspected secrets, binary data and files larger than 256 KiB. Pattern checks cannot recognize every secret. A file read returns up to 200 numbered lines. Listing returns up to 100 entries and filename search up to 40. Literal code search examines up to 24 candidate files and returns up to 20 lines. Tree scans stop at 5,000 entries or 10 pages of 100 for GitLab. Narrow a search by directory when results are partial. A turn allows 12 model steps, 26 tool operations including automatic resolution and guidance, 100 tree or blob reads and at most 64,000 characters of successful tool results. Pi compacts prior conversation history, and bounds the next request by estimated context and serialized size. Only structured citations have been checked against the inspected ranges. A line match does not verify the model's interpretation.

## Choose a model per task

Set these variables on the **API service** to show a model picker beside the repository in the new-task composer. Use model IDs that the runner can access. For example,

```dotenv
AF_AVAILABLE_MODELS=vertex:gemini-3-pro,vertex:claude-sonnet-4-5@20250929
AF_DEFAULT_MODEL=vertex:gemini-3-pro
```

The API trims and deduplicates comma-separated IDs in order. The first is the default if `AF_DEFAULT_MODEL` is omitted. List models from lightest to strongest. The composer shows one model as plain text and two as a choice. With three or more, a slider of at most six steps runs from the first model at light thinking to the last at high, through evenly spaced model and thinking level pairs in list order. It always includes, and starts at, the default model with `AF_MODEL_EFFORT`. People can also choose one model and slide through only its thinking levels. An explicit default must exactly match a listed ID or startup fails. Prefixing IDs with `vertex:` keeps routing independent of the runner's default provider. Model IDs are visible to signed-in users. Keep credentials out of the list.

The catalog returns `taskModels.available`, `taskModels.default` and `taskModels.effort`. A task creation request can send a listed `model` and an `effort` of `low`, `medium` or `high`. Both roles use the saved effort in preference to `AF_MODEL_EFFORT`. The API rejects unlisted IDs and saves the default when no selection is sent, including for new tasks created by automation. Both author and reviewer use that saved ID in preference to team and role settings. Retries and follow-ups keep it even if the list changes. Service-side titles keep their own configuration.

Leave both variables unset to hide the picker and retain team and role settings for new tasks. Existing tasks without a saved model continue to use those settings. Update runners to a version that reads the task model before enabling the list on the API.

## Migration

1. Remove nonempty `AF_AGENT_*` variables, including the former engine selector, from environment files, service and job templates. Configuration loading rejects them to prevent silent model routing changes. Replace CLI model aliases with approved provider IDs and configure worker access.
2. Remove installer build arguments, login volumes, credential copies and model keys from task environments. Rebuild previously cached local toolchain images with `pnpm sandbox:build`. Pin trusted catalog images if repositories must not choose an image. See [environment selection](environments.md).
3. Upgrade workers together. Earlier factory transcripts remain AI SDK messages, including provider metadata. The pipeline can restore a saved patch without an AGY session. Pi adds no database migration. Rollback means restoring the previous release and its configuration.

## Security boundaries

- The [adapter](../packages/core/src/agent/pi/index.ts) calls Pi's low-level loop with an explicit list of tools and a factory model callback. It never creates a Pi CLI session or loads repository extensions, custom providers, built-in host tools or user login settings.
- [Factory tools](../packages/core/src/agent/tools.ts) operate on the task sandbox. Authors receive shell, read, write, edit and submission tools. Reviewers can only read files and submit a review. Verification evidence comes from the pipeline.
- Pi validates uncoerced arguments against factory schemas and executes tools serially. A submission must be the only call in its batch. A pending requester message blocks acceptance. Role turn limits are hard limits in Pi. Tool calls are capped at 32 per response. Cancellation reaches the provider and shell commands.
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
