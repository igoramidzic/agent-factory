# Private conversation API

Use the existing client from `@af/client/browser`. Check `(await client.catalog()).conversationsAvailable === true`. Only the requester can read the conversation. A conversation is a task with `workflow === "conversation"`. Never fall back to creating a background task.

```ts
type CreateConversationRequest = {
  requestId: string; // UUID, reuse only for retries of this request
  repo: string;
  tla?: string;
  baseBranch?: string; // branch or full commit SHA, defaults to the repository default
  prompt: string;
  model?: string;
  effort?: "low" | "medium" | "high";
};

const chat = await client.createConversation({
  requestId: crypto.randomUUID(),
  tla: "API",
  repo: "ledger",
  prompt: "Where is authentication handled in this repository?",
});
// After the initial task.completed event
await client.sendMessage(chat.id, {
  requestId: crypto.randomUUID(),
  text: "Walk me through the request lifecycle.",
});
```

Creation uses `POST /v1/conversations`. Follow-ups use `POST /v1/tasks/:id/messages`. Both return `TaskDetailDto`. Wait for the first answer before sending a separate follow-up. Concurrent unread messages can be grouped. The opening prompt lives on the task. Later prompts appear in `user.message` events.

The follow-up type is `SendMessageRequest = { text: string, requestId?: string }`. Use a fresh UUID per follow-up and reuse it for retries. Both prompt and text accept 1–20,000 trimmed characters. A branch can contain letters, digits, underscore, dot, slash and hyphen. Use a simple branch name without a `refs/heads/` prefix, or a full lowercase 40- or 64-digit hexadecimal commit ID. Omit `baseBranch` for older servers. The current branch or ref and SHA are also available from `client.taskChanges(chat.id)` as `baseBranch` and `baseSha`. Both are nullable until resolution. A read-only chat clears these fields on a new turn. Once execution pins a conversation they persist. Start a new chat to select another revision. Use the events for historical revisions.

## Events

Use `client.streamEvents(id, { after, signal })` for SSE or `client.listEvents(id, { after, limit })` for history. Both return the same events in increasing `seq` order. Resume after the last applied sequence. Gaps are normal across tasks. The full event envelope is `{ seq: number, taskId: string, type: TaskEventType, payload: Record<string, unknown>, createdAt: string }` with an ISO timestamp. List-row activity is a reduced projection. Use the task event feed for the transcript.

The following payloads apply only to conversations. Import the repository types and `conversationEventSchema` from `@af/core/api-contract` or `@af/client/browser`. Use `conversationEventSchema.safeParse(event)` to narrow the event kinds below. Ignore other events in this parser. Existing task lifecycle and cancellation events still apply.

```ts
type RepositoryRevision = {
  provider: "git" | "github" | "gitlab";
  ref: string;
  sha: string;
};
type FileCitation = {
  path: string;
  startLine: number;
  endLine: number;
  sha: string;
};
type RepositoryTool =
  | "resolve_revision"
  | "list_files"
  | "read_file"
  | "search_files"
  | "search_code"
  | "read_instructions";
type RepositoryToolActivity = {
  tool: RepositoryTool;
  toolCallId: string;
  summary: string;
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
  execution: ExecutionPayload;
  "repo.resolved": { messageId: string; revision: RepositoryRevision };
  "agent.tool": RepositoryToolActivity & { role: "author"; messageId: string };
  "agent.message": { role: "author"; messageId: string; text: string };
  "task.completed": {
    turn: number;
    messageId: string;
    summary: string;
    usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number };
    revision?: RepositoryRevision;
    citations?: FileCitation[];
    timing?: ConversationTiming;
  };
};
```

- The existing `user.message` payload is `{ text: string, requestId?: string, steer?: true }`. A queued or running chat can mark a message as steering. Terminal `task.failed` and `task.cancelled` payloads carry `{ error: string }` and `{ reason: string }`, respectively.
- `task.status` with `{ status: "running", messageId: "answer-1" }` starts an attempt. Reset unfinished text, revision and tools for the same ID on a retry. Key answers by task and message ID, and tool pairs by message ID and tool call ID. Independent tool calls can overlap. Pair by ID even if finishes arrive out of order. Activity includes automatic revision, layout, guidance and source reads. An interrupted tool can have no finish event.
- `repo.resolved` records the selected ref and immutable commit for this turn. This is revision metadata only. Resolution alone requires no box. A branch may advance between turns. A retry after resolution reuses the recorded commit. A failed resolution emits a safe tool error. The agent can still explain limitations or discuss prior messages.
- Append each `agent.message.text` verbatim, including whitespace. Replace provisional text with `task.completed.summary`. This is the authoritative final answer, without intermediate narration. Old completions can omit all three optional fields. On `task.failed` use `payload.error`. On cancellation or failure keep partial text distinct from a completed answer.
- Inline source references use `src/auth.ts:12-18` or `src/auth.ts:12`. Paths are repository-relative, lines one-based and inclusive. Use only structured citations for source links. The final summary normalizes supported abbreviations. A verified range must be covered without gaps by inspected lines at that SHA. Overlapping citations can share one structured entry. Unsupported references may remain in prose. A verified location does not validate the claim. Treat every string as untrusted. Repository tool activity omits raw output, search terms and credentials. Private execution events carry bounded terminal text.
- Timing values are milliseconds from the start of the service attempt to the first streamed model output (including tool calls), first successful tree or file read, and first nonblank text in the final answer step. Null means unobserved. Queue and network delivery time are separate.

### Reading completion timings

Both shared client entry points re-export `ConversationTiming` and parse these additive fields. Older completions remain readable. Counters include automatic reads and accumulate across completed execution handoffs. Provider duration samples are capped at 100. Files can count again when a new claim reopens the repository. They carry no source text, queries, prompts or reasoning.

- `queueMs` measures time in the current queue stay up to the claim. Other milestones start at service execution. `resolutionMs` includes context loading, initial authorization and provider resolution. `firstReadMs` includes successful cached tree reads. `firstTokenMs` counts model activity, including tool input or reasoning deltas, without exposing those deltas.
- `firstVisibleMs` records the first persisted nonblank text delta, including provisional narration. `firstAnswerMs` records the first nonblank model text of the final step. Use the latter as a proxy for useful answer latency and review the actual answer. Neither measures browser rendering. `totalMs` ends after answer assembly, before the final transaction and network delivery.
- `modelMs` gives elapsed time per AI SDK step, including compaction, SDK retries and streaming backpressure. Its length counts logical model round trips. Use completion `usage` for input, output and cached tokens. Use `agent.tool.durationMs` for individual tool calls.
- `repository.authorizationMs` sums catalog checks. `providerMs` has one duration per underlying repository request or local git invocation, including pagination and resolution. Parallel times can overlap. `toolCalls` counts logical operations. `limited` flags a rejected operation due to a budget. A partial search alone does not indicate exhaustion.
- `cacheHits` includes local index lookups, shared in-flight reads within the attempt and process cache hits. `cacheMisses` counts loads of immutable objects. Compute the hit rate as hits divided by hits plus misses when nonzero. Ref and access checks are excluded. `files` counts distinct decoded paths, `bytes` counts blob bytes received by the turn index, and `resultBytes` counts successful UTF-8 tool output and layout hints.

## Commands in a private chat

Check `catalog.executionAvailable === true` before advertising checks. Older catalogs omit this optional boolean. Send a natural language message as usual. Only a service-side Pi call can enqueue a command. There is no public shell or artifact endpoint. Both client entry points export the execution types and `executionPayloadSchema`. CLI and MCP continue to consume the existing task and event envelopes. Clients that ignore unknown event types can still render the answer.

```ts
type ExecutionCommand = { command: string; cwd: string; timeoutSeconds: number };
type ExecutionResult = {
  exitCode: number | null;
  durationMs: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  failure?:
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
  timing: {
    provisionMs?: number;
    checkoutMs?: number;
    setupMs?: number;
    reuseMs?: number;
    firstOutputMs?: number;
    releaseMs?: number;
  };
};
type ExecutionPayload = {
  executionId: string;
  turn: number;
  messageId: string;
  toolCallId: string;
  revision: RepositoryRevision;
} & (
  | { phase: "requested"; operation: ExecutionCommand; headSha?: string; requestedMs: number }
  | { phase: "provisioning"; queueMs: number }
  | { phase: "queued" | "checkout" | "setup" | "reused" | "released" | "continuing" }
  | { phase: "running"; actualSha: string }
  | { phase: "output"; stream: "stdout" | "stderr"; text: string }
  | { phase: "completed" | "failed" | "cancelled" | "expired"; result: ExecutionResult }
);
```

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

- Group by task and execution UUID. Apply each `seq` once and retain the command across subsequent `task.status` events for the same answer. A cold claim goes through `provisioning`, `checkout` and `setup`. A warm claim uses `reused`. Compare the observed branch `headSha` with `revision.sha`. Only the verified pin goes into `running`.
- Render output as plain text. Each command streams up to 32 batches of 4,096 characters. Its result holds up to 8,192 characters per stream. Use it as a summary, never append it to the same output twice. A completed command with exit 1 is evidence for Pi. Only `task.completed` finishes the answer. `released` ends the allocation, even if a stopped setup volume survives. `continuing` marks the service resuming.
- `client.cancel(id)` sends `POST /v1/tasks/:id/cancel`. Stop queued work immediately or wait for the active worker to stop. Resume by sending another message. An expired queue wait has no command result. For `uncertain`, the command may have run. A null exit code conveys no observed exit. Zero duration on lost or cancelled work means unknown. Captured output can be partial. Never retry on reconnect.
- `requestedMs` starts at the first service claim. Provisioning `queueMs` starts at the box handoff. Result timings measure preparation, first output since command start and cleanup independently. `afterExecutionMs` measures from the persisted result to the first nonblank final response text. `totalMs` includes box waits and continuation. Timings omit stages that were skipped.
- The existing authenticated `POST /internal/runner/call` adds `claimWork`, `executionUpdate` and `executionToken`. See the [RPC schemas](../packages/core/src/runner-contract.ts) and [claim and update types](../packages/core/src/ports/execution.ts). Only the assigned worker and current lease may report or request the scoped GitLab credential. The browser never receives a lease.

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
