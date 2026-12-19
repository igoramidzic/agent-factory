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

Select **Private chat** in the composer, choose a repository and send a question. The selection identifies the project and team. The model receives your conversation, with no checkout, file tools, shell or publication access. Only the requester can view the chat through the app, including when team task sharing is on. The transcript and streamed text remain in PostgreSQL until the task is deleted. Treat them as private data when configuring database access, backups and model providers.

The [service worker](../apps/api/src/conversations.ts) leases one task per model turn. The client creates a chat with `POST /v1/conversations` and a UUID request ID, then uses the existing task URLs for events, messages, cancellation and deletion. Use the same request ID for retries of a message. Reconnecting from the last event sequence replays missed text. A new running event for the same message ID replaces an interrupted attempt. Stop preserves the last complete transcript. Messages arriving after inference starts are picked up together in the next turn.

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
