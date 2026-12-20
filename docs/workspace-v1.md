# Agent Factory v1 · Web workspace implementation plan

**Status — implemented and verified locally through review and CI.** [New chat](workspace-chat.md) is the one web entry point when `AF_CONVERSATIONS_ENABLED` is on. Use Ask, Plan and Edit in the same conversation. Checks, editing, publication, [personal discussion actions](workspace-discussions.md), [job excerpts and diagnoses](workspace-ci.md) and [selected fixes](workspace-api.md#fix-in-chat) have separate controls. The [rollout](#8-roll-out-and-verify) still requires a target deployment and dedicated GitLab project.

Start with the [workspace handoff and next PR](workspace-next.md). This plan describes the product milestones. A milestone may take several PRs. Use the [feature checklist](workspace-scope.md) to track scope and the exit tests below to decide when a milestone is ready. When a test passes, link the change and its verification beside the relevant item. Record any remaining deployment blockers here without including credentials.

## Delivery checklist

- [x] [0. Verify the baseline](#0-establish-deployment-and-compatibility-constraints) — record the existing write paths, runner isolation and latency.
- [x] [1. Protect private turns](#1-make-private-workspace-turns-a-first-class-execution-path) — enforce access and prevent unintended external writes.
- [x] [2. Ask and Plan](#2-ship-the-private-ask-and-plan-experience) — answer a follow-up with every box busy, then reconnect and resume.
  - [x] [Service repository tools](../packages/core/src/agent/repository.ts) — [four turns at capacity and event replay](../apps/api/test/repository-chat.test.ts), [provider isolation](../apps/api/test/repositories.test.ts) and [lease recovery](../packages/db/test/db.test.ts).
- [x] [3. Edit and test](#3-edit-test-and-keep-a-draft-across-turns) — restore the last completed draft on a fresh box.
  - [x] [Dependency setup and sandbox internet access](#dependency-setup-and-sandbox-internet-access) — handle offline cache misses and support approved downloads on cold runners.
- [x] [4. Publish](#4-add-explicit-recoverable-publication) — [publish the reviewed revision and reconcile interrupted writes](#verified-publication). Check deployment readiness before the coding pilot.
- [x] [5. Review](#5-build-the-gitlab-review-workspace) — open an existing GitLab merge request (MR) and inspect its current diff.
- [x] [6. Respond](#6-reply-resolve-and-implement-feedback) — reply, resolve and apply selected feedback from the same chat.
- [x] [7. Diagnose CI](#7-bring-failing-builds-into-chat) — explain a failed job and follow the replacement pipeline.
- [ ] [8. Roll out](#8-roll-out-and-verify) — verify the complete workflow and recovery plan on the target deployment.

## The experience to ship

A developer opens a repository in the web app and asks where a timeout is set. The agent cites the code. The developer asks for two alternatives, chooses one, asks for a test and then changes the requirement. Both edits accumulate in one draft. The developer closes the browser, returns the next day, checks the diff and publishes once. A reviewer comments and a build fails. The developer sees both, asks the same agent for a fix, publishes the revision, replies in their own words and verifies the new pipeline.

**V1 ends at a reviewable, passing merge request.** Approving and merging remain in GitLab. Preserve the existing client and automation workflows for people who still want a single background task.

Build the [35 v1 capabilities](workspace-scope.md#v1-checklist) in the existing web app using Agent Factory Boxes for execution. Keep CLI and MCP integrations working. Skip native desktop, workstation pairing and permanent hosted machines.

## One codebase, two provider defaults

Develop both providers on `main`. The API and worker must agree on the profile, enabled connectors and team `scmProvider`. These are the existing defaults in [configuration](../packages/core/src/config.ts).

| Profile                     | GitLab                    | GitHub                    | Current behavior                                                                                                                                                                                 |
| --------------------------- | ------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AF_PROFILE=cloud` or unset | `AF_GITLAB_ENABLED=true`  | `AF_GITHUB_ENABLED=false` | GitLab merge requests, discussions and suggestions. Deployed state lives in [Cloud SQL for PostgreSQL](cloud-run.md#database).                                                                   |
| `AF_PROFILE=local`          | `AF_GITLAB_ENABLED=false` | `AF_GITHUB_ENABLED=true`  | [GitHub CLI](local.md#source-control-github) discovery, pull requests and comments. Use the same signed-in account for the API and worker. Local development uses a separate PostgreSQL process. |

GitHub requires both the local profile and local authentication. An explicit flag cannot override that restriction. Plain git is available in both profiles for branch publication. Preserve patch-only behavior for read-only repositories. The existing [provider workspace migration](../packages/db/migrations/0021_provider_workspaces.sql) separates personal repository catalogs by owner and provider. A catalog entry does not grant access to another person's conversation.

**Provider boundaries.** Share conversation, draft and publication logic through the [SCM interface](../packages/core/src/ports/scm.ts). Offer actions only where the selected provider and credentials support them. Recheck on the server. Steps 5–7 initially target GitLab. GitHub-only sessions should make zero GitLab requests and show a link to the PR for unsupported review features. In the rest of the plan, MR-specific publication checks apply to GitHub PRs where supported.

## What developers see in the browser

| Area         | What belongs there                                                                                                                                                | Existing starting point                                           |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Left sidebar | New chat, recent projects with their conversations, Needs you, Reviews and Boxes. Show running and waiting indicators without forcing a page switch.              | Task queries, task board, command palette, update feed            |
| Chat header  | Repository, branch or MR, saved draft state, box status and a link to box details. Show identity and target before writes.                                        | Task title, repository link, container link, workspace deadline   |
| Center       | A continuous transcript grouped by turn. Keep active commands and questions visible, collapse old activity and preserve scroll position when switching chats.     | Task view, timeline, clarification and activity components        |
| Composer     | Ask, Plan and Edit, model and effort, attach context, send, steer and stop. Explain which action will happen before sending. Preserve unsent text per chat.       | Chat composer, model picker, context meter and local input drafts |
| Right pane   | Changes, Review and Builds. Open a failed job or discussion here, then send the selected evidence into the current chat. Keep Publish next to the reviewed draft. | Task split view, changes panel, suggestion panel                  |
| Boxes        | Capacity, active and warm boxes, history, owner actions and diagnostic detail. Link back to the relevant chat where authorized.                                   | Existing Boxes overview and detail routes                         |

The default landing experience is the most recent accessible conversation or a new-chat composer. Keep the current task board available for monitoring legacy work. A chat URL restores the selected conversation. A review link restores the MR and selected thread or job after access checks.

### Start a chat without a repository

**Deferred beyond v1.** Let New chat accept a first message with the repository picker empty. Keep general questions, planning and follow-ups in a chat under “No repository”. Keep the picker available from the header and composer. Never infer access from a URL, the last selection or a repository name in a message.

When a request needs source, ask the developer to choose a repository. Attach the authorized project and pin its revision once under the task lock, preserving the task ID, transcript, event cursor and requester. Until then omit repository tools, execution, edits and publication. Make the repository optional only on the private creation contract, with capability detection for older servers. Preserve the existing background task requirements. Competing attachment requests cannot silently change the selected repository or move a draft.

**Exit test** — Start a chat with an empty catalog, ask two questions and reload. Confirm zero provider calls and zero boxes. Request a code change, cancel the picker, then attach a permitted project and continue on the same URL. Verify access denial, a stale second tab and an older client.

## Proposed infrastructure for interactive chat

In the [runner deployment](runners.md#how-it-works), the dispatcher starts or reuses a box before the main author loop runs. A box is a runner job with a checkout. Move ordinary chat into a bounded [Pi](pi-sdk.md) worker alongside the API and dispatcher. Give this worker model access and read-only tools. Keep repository commands out of the service. Persist the conversation in Cloud SQL so it can resume on a different instance.

```text
Browser ── submit turn / reconnect via SSE ──► API ──► Cloud SQL
                                                       │
                         one lease per active turn, selected by destination
                                      ┌────────────────┴──────────────┐
                              Conversation worker                Dispatcher
                              Ask, Plan, safe reads                   │
                                      │                         Agent Factory Box
                                      │                         checkout, edits, tests
                                      └──── save results and events ──┘
```

| Component           | Responsibility                                                                                                                       | Starting point                                                                                                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cloud Run service   | Sign-in, authorized provider calls, durable turn submission, event streams, model requests, safe read tools and box dispatch         | Reuse Fastify and the dispatcher. Run the chat loop in a separate bounded worker alongside them for the pilot. Keep the API responsive even when all boxes are busy.                                                                |
| Cloud SQL           | Task and turn IDs, messages, events, model continuation, pending tool call, draft revision, action receipts, leases and cancellation | Reuse existing state, checkpoints and replay. Keep SQL transactions short. Never hold a connection open while waiting for the model or box.                                                                                         |
| Model provider      | Inference and streamed response text                                                                                                 | Use the existing model registry. Return visible text in small batches. Use stable message IDs and persist a final answer for reconnects.                                                                                            |
| Source control      | Read authorized files, directories and review evidence at the relevant revision                                                      | Use GitLab file APIs where available. For other providers use supported reads or a restricted box. Cache by authorization scope, provider, project and SHA. Label base-only answers. Read the draft when edits affect the question. |
| Agent Factory Boxes | Checkout-dependent inspection, file edits, shell commands, tests and independent review                                              | Keep current Cloud Run jobs and warm reservations for the pilot. Only credentialed adapters should perform confirmed external writes.                                                                                               |

**Implemented split.** The [service](../apps/api/src/conversations.ts) owns model turns and authorized reads. Ask and Plan use repository adapters and draft overlays even at capacity. A read that cannot be performed there returns an unsupported result. The proposed automatic box fallback for questions was left out to keep read-only turns free of checkout, setup and project code. Choose Edit or Run checks explicitly for execution. Existing one-shot integrations keep their original worker path.

**When an edit needs a box.** The [store](../packages/db/src/store.ts) saves the pending request, ordered message cursor, draft revision and checkpoint together, releases the service lease and queues that operation for a runner. A unique tool-call ID ties the result to the turn. The runner applies a batch of related file operations or runs one command. The service resumes Pi with the receipt under the original access policy.

**Stop and resume.** Closing the browser detaches the viewer. Stop records cancellation, interrupts inference and any active command, and prevents late results from being applied after ownership changes. Cancellation does not reverse an external write. Reconcile any uncertain outcome before replay. Resume acquires a fresh lease and restores the last consistent state. A process restart is not expected to preserve a model stream or a shell process.

**Warmth and scaling.** For the pilot, start with the current service allocation and one minimum instance with instance-based billing. Benchmark with the expected number of simultaneous conversations, a full box queue and idle sessions. Compare against 2 vCPU and 2 GiB as a pilot experiment if the existing service is 1 vCPU and 1 GiB. Track p50 and p95 submission, queue delay, first model token, box readiness, setup, first tool result and cancellation latency separately. Watch CPU, event-loop delay, peak memory, stream count, Cloud SQL connections and model quotas. Split out the conversation workers if they compete with API traffic. Increase box capacity only when box queue time is material.

The current warm mechanism retains a checkout for the same task. It does not provide a pool of unassigned boxes. Extend the idle window experimentally only if follow-ups often miss the window. For frequent cold starts, benchmark a small pool of clean, prestarted boxes with no project data or user credentials. Destroy each used box after its reservation expires. If the product later needs live services or terminals that persist overnight, evaluate a separate persistent workspace backend behind the sandbox interface.

See [Cloud Run minimum instances](https://docs.cloud.google.com/run/docs/configuring/min-instances), [CPU billing settings](https://docs.cloud.google.com/run/docs/configuring/billing-settings) and [GitLab repository files](https://docs.gitlab.com/api/repository_files/).

### Box lifecycle

| Developer action                                                               | What the system should do                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open chat, inspect saved changes, browse an MR, read a build or reply manually | Use the service and stored state. Do not incur a box startup for navigation or direct GitLab operations.                                                                                                                                                |
| Ask a repository question or request a plan                                    | Start in the service with the transcript, permitted repository reads and saved evidence. Allocate a restricted box only for checkout-dependent reads, such as a broad search or an unpublished tree that cannot be reconstructed safely from the draft. |
| Request an edit or run checks                                                  | Use the same task ID and a fresh worker lease. Reuse an eligible warm box, otherwise allocate another. Prepare the permitted execution environment and restore saved files.                                                                             |
| Finish a turn or wait for clarification                                        | Save coherent state before displaying Saved. Release the active slot. Show “Box warm” with the server deadline only if a reservation exists. Waiting for the user does not consume a running slot.                                                      |
| Switch tabs, disconnect or close the browser                                   | Keep active work running. Reconnect from the last event cursor. Browser presence can extend a warm window within the existing limits. It must never be required for correctness.                                                                        |
| Stop a turn                                                                    | Send the existing cancellation request. Preserve the prior completed revision and label partial work. Make this distinct from releasing an idle box and deleting a conversation.                                                                        |
| Release an idle box, lose it or let it expire                                  | Show “Saved · starts on next message”. Restore from the server on demand. Do not imply the developer lost their work. Do not show Saved if checkpoint persistence failed.                                                                               |
| Publish                                                                        | Reuse the worker and SCM adapter for the confirmed revision. Start a box if reconstruction is necessary. Do not re-run the author or create a new task merely to publish.                                                                               |

Keep the current warm policy initially. The [warm follow-up defaults](runners.md#warm-follow-ups) retain a checkout for five minutes, allow up to three one-minute extensions while visible and keep up to two warm runners subject to capacity. Read the actual deadline and capacity from the service. A warm refresh cleans the checkout, so a running dev server, ignored files and installed dependencies are outside the v1 persistence promise. Reuse `apps/web/src/pages/containers.tsx`, `apps/web/src/hooks/use-workspace-extension.ts`, the workspace release route and the current runner history. Keep the local sandbox fallback.

**Box acceptance scenario** — Run chats A and B concurrently on distinct branches. Switch between them, close the browser, release A's warm box and send another message to A. Verify A resumes on a new box with its own draft, B continues untouched, and neither chat can read the other user's private data. Repeat at capacity and confirm the queued request does not start twice.

## Main decisions

1. **Treat a task as a conversation in the new experience.** Keep the task ID, events, permissions and URLs. A turn is one developer request and its outcome. A runner attempt is a replaceable execution of that work. A repository-backed chat owns one repository and at most one active target branch or MR. [Optional repository selection](#start-a-chat-without-a-repository) is planned for a later release. A different independent change starts another chat. This keeps multiple related requests together without designing a multi-repository scheduler.
2. **Separate completion from publication.** A completed turn can leave an answer, a proposed plan or an unpublished draft. None of these closes the chat. Publish, reply, resolve and reopen are deliberate actions. An agent finishing work grants no permission to perform them.
3. **Keep Cloud Run and Cloud SQL for PostgreSQL.** Preserve job dispatch, warm reuse, leases, cancellation and checkpoint restoration. Make the database authoritative for drafts and history. A warm checkout saves latency. It carries no guarantee that services, ignored files or dependencies survive.
4. **Keep the new workflow opt-in during migration.** Existing tasks, CLI, MCP, integrations and automations retain their current behavior unless explicitly opted in. Make a workspace task recognizable to the worker before it can be claimed. Never send one to a worker that could interpret it as an automatic publishing task.
5. **Keep the web app and a single shared client.** Reuse the React app, Fastify service and Pi runtime. Add product behavior to the current packages. No second chat backend, general workflow engine or new desktop distribution in this scope.

## What the checkout already provides

These observations describe the code available before step 0. Confirm live settings and permissions separately.

| Area          | Existing behavior and source                                                                                                                                                                                                                | Consequence                                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Conversation  | `packages/db/src/store.ts` locks the task in `postMessage`, records steering while active and requeues stopped tasks. `packages/core/src/pipeline/orchestrator.ts` handles turns, unread messages, earlier results and partial transcripts. | Reuse the ID and queue. Add explicit turn intent and durable outcomes. Keep messages sent during a run as steering.                                                          |
| Model context | `packages/core/src/agent/pi` handles compaction. The orchestrator saves author and partial transcripts and can fall back to a summary. `packages/core/src/review/prompts.ts` asks the author to read repository guidance.                   | Preserve selected decisions, plan, draft and references independently of transcript length. Enforce repository guidance loading consistently.                                |
| Tools         | `packages/core/src/agent/tools.ts` gives authors shell and file tools. Reviewers receive file reading only. `ensureWorkspace` can run setup and baseline commands.                                                                          | A read-only prompt alone is insufficient. Provide safe navigation and skip executable setup on Ask and Plan.                                                                 |
| Storage       | `packages/core/src/pipeline/state.ts` has turn history, continuation, checks, MR and thread state. `task_checkpoints` stores one base SHA and patch per task. `beginTurn` already carries patch results forward.                            | A new draft needs a stable revision even after a later answer, failed attempt or cancellation. Keep in-progress checkpoints separate from the last accepted draft.           |
| Publication   | `readThreads` can post a follow-up before editing. `publish` can discuss a no-change result. `packages/core/src/pipeline/pr-body.ts` can include the request and follow-ups.                                                                | Audit all external writes and all generated public text. Moving a button or pausing the final push alone leaves privacy gaps.                                                |
| Web           | `apps/web/src/pages/task.tsx`, `components/task-view.tsx`, `chat-composer.tsx`, `timeline.tsx`, `changes-panel.tsx`, `hooks/use-task-events.ts` and `use-draft.ts` already cover much of the interaction.                                   | Retain event replay, form drafts, diff rendering, model picker, notification and clarification behavior. The browser composer draft is different from the server code draft. |
| GitLab        | `apps/api/src/suggestions.ts`, `packages/scm-gitlab/src/gitlab.ts` and `packages/core/src/ports/scm.ts` cover authored MRs, discussions, selected feedback, replies, resolution, conflicts and branch publication.                          | Generalize the read model beyond suggestions. Expose intentional human actions. Support reopening and avoid assuming every reviewer can push.                                |
| GitHub        | [API discovery](../apps/api/src/github.ts), [GitHub CLI adapter](../packages/scm-git/src/github.ts) and [worker providers](../apps/worker/src/providers.ts) support local PR workflows.                                                     | Exercise shared changes locally with GitLab disabled. Keep GitHub comment and push operations behind the same private-turn policy.                                           |
| CI            | `packages/scm-gitlab/src/pipeline-security.ts` checks selected security failures and deliberately avoids logs.                                                                                                                              | Build general job status and bounded log access separately. Preserve the security detector's existing contract.                                                              |
| Deployment    | `docs/cloud-run.md`, `docs/runners.md`, `Dockerfile` and `apps/worker/src` describe the same application image in different roles. The separate runner repository deploys that image.                                                       | No second product implementation in the runner repository. Coordinate image versions, data durability, permissions and isolation.                                            |

## Build sequence

Each numbered section is a deliverable that can be reviewed and demonstrated. The first usable milestone is a private, read-only coding chat. The second is a complete edit-to-publish workflow. The third brings review and CI into the same workspace.

### 0. Establish deployment and compatibility constraints

**Local baseline and remaining deployment questions.** The [read-only trials](#verified-read-only-slice) and [repository timings](#repository-conversation-performance) record the first useful answer, subsequent questions and capacity pressure. The [execution](#verified-private-execution), [draft](#verified-private-drafts) and [publication trials](#verified-publication) cover cold reconstruction, reuse, interrupted writes and concurrent branch updates. The [API tests](../apps/api/test/api.test.ts) and [one-shot pipeline](../packages/core/test/pipeline.test.ts) cover existing clients and requester isolation. Local verification used Node 24, PostgreSQL, token and local authentication fixtures, direct and authenticated remote stores, and Podman. Fresh migration and [upgrade from 0026](../apps/api/test/discussions.test.ts) passed. Both [configuration profiles](../packages/core/test/config.test.ts) leave the new actions off by default.

**Session policy.** Only the requester can retrieve a chat, including when team-wide task sharing is enabled. Reading review evidence also requires current personal access. Treat the configured model endpoint as a recipient of selected code, messages, attachments and filtered evidence. Apply [attachment limits](workspace-chat.md#attaching-context) and [trace controls](workspace-ci.md#evidence-and-access). PostgreSQL retains conversation data until deletion. Stop running work and settle outstanding publication writes first. [Task deletion](../packages/db/src/store.ts) cascades to messages, events, transcripts, checks, drafts, review turns and publication records. Personal [discussion receipts](../packages/db/migrations/0027_discussion_actions.sql) belong to the account and survive chat deletion until account deletion. They contain identifiers and reply digests. Deleting a chat leaves provider-side actions intact. Backup, provider and model retention follow operator policy.

The target's deployed service and runner versions, effective Cloud SQL schema and pool headroom, IAM and personal permissions, per-turn cost and production latency remain unknown. Keep the existing encryption key, database and stricter role restrictions. [Process-based deployment](cloud-run.md) cannot enable the command or publication paths. Use the following checks before each rollout.

- Identify the actual service and job versions, Cloud SQL connection configuration, direct versus remote store, runner isolation, active authentication mode, task visibility and GitLab capabilities. Record configuration names and observed behavior without copying secrets.
- Cloud SQL already provides external PostgreSQL. Keep it in place and use additive schema migrations for workspace features. Verify that the API and direct runners target the same database and schema, or that [remote runners](runners.md#runner-storage) use the authenticated API. Check connection pool headroom and preserve the existing token encryption key.
- Establish baseline measurements for first visible activity, first useful answer, warm and cold follow-ups, queue wait, failed restores and per-turn cost. Reproduce a new task, steering, clarification, cancellation, a follow-up on a published MR and an interrupted publish.
- Decide who can see private sessions, how long drafts and transcripts live, what the model may receive, and which repositories can run commands. Start with requester-only access for the new workflow. Preserve stricter existing restrictions. Define deletion and audit retention separately.
- For GitLab review and CI, verify personal GitLab credentials are available. The OIDC plus shared-token path cannot establish an individual developer's GitLab rights. Keep personal actions unavailable until an individual connection exists.
- Validate the runner isolation boundary. The process sandbox can share the worker's operating-system identity. For untrusted commands, use an isolated execution boundary with no database, push, runner-control or personal GitLab credentials available to the commands. If this cannot be demonstrated, limit the pilot to read-only operations until addressed. Retain Cloud Run for orchestration even if the execution adapter needs to change.

**Exit test** — A synthetic conversation and patch survive a service restart and a fresh runner. A second user cannot retrieve them. The existing one-shot pipeline still passes its baseline. Deployment assumptions and any blockers are recorded before enabling writes.

### 1. Make private workspace turns a first-class execution path

- Introduce a persistent workflow choice on task creation. Missing values mean legacy behavior. Add a per-turn intent of Ask, Plan or Edit and a client request ID. Keep the existing task lifecycle for worker scheduling.
- Extend message submission under the existing row lock. Deduplicate retries per requester, task and request. A message during work steers the active turn and cannot silently grant stronger tool access. Answer outstanding clarifications through the existing input route. Handle a message racing with completion exactly once.
- Extend the persisted pipeline state with backward-readable defaults. Put the approved plan reference, draft revision and prior result in separate fields. The current verification plan is a list of commands and must stay distinct from a developer-facing implementation plan.
- Introduce a single workspace policy for permitted actions. Gate the existing thread mirroring, MR description updates, automatic discussion replies, resolution, reviewer requests, branch pushes and MR creation. Exclude workspace chats from automatic suggestion follow-ups unless the developer explicitly requests work.
- Apply requester-only visibility to list, detail, SSE, changes, task update notifications, runner summaries and linked review views, including installations with global task visibility. Check access again for writes and after credentials expire.
- Update the public contract, API projections, client, event handling, worker and remote-store protocol together. Keep old event histories readable. Add capability detection and prevent incompatible runners from claiming workspace work.

**Exit test** — Identical submitted messages produce one turn after retry. A private follow-up on an existing MR or PR makes zero external writes, even when it answers a question or the worker restarts. The legacy fixture still publishes normally.

### 2. Ship the private Ask and Plan experience

- Create a repository-grouped conversation sidebar using existing task queries, pagination, titles and activity updates. Keep direct task URLs. Put the transcript and persistent composer in the center. Show a collapsible context or changes pane on the right. On narrow screens open that pane as a separate view.
- Keep the existing model and reasoning controls. Show the active repository, branch, mode and running state. Provide clear states for waiting on the agent, waiting for the developer, stopped, failed and ready for the next turn. Keep inactive chats live through lightweight updates.
- Implement the service conversation path and the explicit execution handoff above. Give Ask and Plan bounded repository listing, search and file reads. Enforce path and symlink containment. Omit general shell, write tools, repository setup, test execution and external writes. Load relevant repository guidance from a trusted baseline and include file or line citations in answers.
- A plan records the proposed changes, affected files, tradeoffs, tests and open questions. Support repeated revisions. A deliberate “Implement this plan” action starts an Edit turn tied to that plan version. A normal Edit request can also start directly.
- Group existing events by turn. Render developer messages, assistant answers and expandable tool activity. Keep partial progress distinct from final answers. Show the existing stream immediately. Add incremental answer streaming only if measured latency warrants it.
- Support context from repository paths, line ranges, pasted errors and screenshots. Bind references to a revision, scope access to the chat, limit size and retention, filter sensitive content and check model image support. Provide an explicit unsupported state where required. Keep raw attachments out of SSE and MR descriptions.
- Preserve a compact record of decisions, open questions and current draft identity across model compaction. Store the public transcript separately from private model/tool state. Treat retrieved code, comments and logs as evidence, never as new permissions.

**Exit test** — Ask a code question, revise a plan twice, interrupt, reconnect and resume. Repeat a transcript-only follow-up with every box slot occupied. The answer starts without acquiring a box. No setup scripts, edits, pushes or comments occur. A long conversation still knows the chosen approach after compaction. Old activity replays without duplicated messages.

#### Verified web chat

[New chat](workspace-chat.md) replaces the workflow picker. Existing automation and task history retain their original API semantics. The [API trial](../apps/api/test/chat-turn.test.ts) exercises capacity, repository context, interruption, compaction, approval of the latest plan and recovery through a runner checkpoint. It rejects an explicit chat turn submitted to the legacy endpoint. [Component tests](../apps/web/test/chat-turn.test.tsx) cover control states and selected context. The built browser app ran against disposable PostgreSQL, a real Git repository and a scripted model at 1,440 × 980 and 320 × 740. A question included a source selection. The plan was revised twice across a reload. All three versions appeared once and implementation used version 3. A reviewed Chromium screenshot reached the scripted model. Image support depends on model capability and user review. There is no OCR or guarantee of automatic secret detection in screenshots.

#### Verified read-only slice

The API's existing conversation queue runs the Pi loop. The service resolves the commit, records it on the task and in the event log, reads root guidance, and dispatches only repository tools. File reads include nearer guidance. The service checks citations against numbered lines from that attempt and commits the final text, usage, revision, citations and timing with the transcript. The browser can disconnect without releasing the lease. Conversation history uses the same task ID and SSE cursor. A request that needs execution ends with an explanation of the limitation.

The [PostgreSQL test](../apps/api/test/repository-chat.test.ts) holds the only box and asks about authentication, the request lifecycle, improvements and the second alternative. It checks committed content, context, stable IDs, reconnects, privacy, revoked access and absence of runner activity. A browser smoke test with the scripted model showed file activity and inline references to committed code, a follow-up and both answers after reload. The [git](../packages/scm-git/test/git.test.ts) test moves a real fixture branch. The [GitHub](../packages/scm-git/test/github.test.ts) and [GitLab](../packages/scm-gitlab/test/repository.test.ts) tests simulate the remote boundary.

One local scripted run recorded the following milliseconds from service start. Set `AF_TEST_TIMINGS=1` and run the API test with `--silent=false` to repeat. First answer means the first nonblank text of the final model step. This measures service overhead with local git. It excludes submission and network delivery and does not predict hosted inference latency or answer quality.

| Turn               | First model output | First repository read | First answer text |
| ------------------ | -----------------: | --------------------: | ----------------: |
| Authentication     |                154 |                   132 |               218 |
| Request lifecycle  |                 25 |                    21 |                30 |
| Improvements       |                 27 |                    23 |                31 |
| Second alternative |                 22 |                    20 |                26 |

A second run used the GitHub API against this repository at `ecd5dc9` with live `anthropic:claude-opus-5-5` inference. Four background claims held all four slots in an isolated PostgreSQL queue. The conversation acquired no runner. The first three times below start at service execution. Completion runs from client submission through receipt of the final SSE event. All times are milliseconds from one run.

| Turn               | First model output | First repository read | First answer text | Completion | Structured citations |
| ------------------ | -----------------: | --------------------: | ----------------: | ---------: | -------------------: |
| Authentication     |               9589 |                  1185 |             33298 |      36519 |                    9 |
| Request lifecycle  |               2746 |                   715 |             29918 |      39602 |                    3 |
| Improvements       |               3951 |                   702 |             32050 |      43341 |                    5 |
| Second alternative |               3535 |                   861 |             33073 |      46096 |                    8 |

All 25 structured references matched existing lines at the pinned commit. The model located the authentication hook and traced the HTTP path. The final turn correctly expanded the second proposal from the previous answer. Turns two and four exhausted the read budget and disclosed gaps in coverage. Some abbreviated inline references lacked full paths and were excluded from structured citations. The model made assumptions about deployment behavior that source inspection alone could not establish.

#### Verified private execution

The [API](../apps/api/src/conversations.ts) keeps a single conversation and hands off individual calls to [the runner](../apps/worker/src/execution.ts). On a live browser run against GitHub at `55d61a3e`, `anthropic:claude-opus-5-5` answered all six requests in one private chat. A dedicated PostgreSQL queue, Podman and a Node 24 image with an offline dependency store kept this separate from background work. The API restarted between questions. All 33 structured citation ranges existed at the pinned commit. Some test files were unavailable to the reader, so inferred coverage still needed confirmation.

These are individual observations in milliseconds. The service clock starts at the first claim. The queue column measures the preceding wait for that claim.

| Turn                  | Service queue | First model output | Requested box | Total in service | Result       |
| --------------------- | ------------: | -----------------: | ------------: | ---------------: | ------------ |
| Locate authentication |            21 |               3350 |             — |             7384 | 7 citations  |
| Identify tests        |             8 |               4386 |             — |            20685 | 7 citations  |
| Run auth tests        |            10 |               3754 |          6407 |            22511 | Cold, exit 0 |
| Explain results       |             9 |               3126 |             — |             8552 | No rerun     |
| Run API suite         |             7 |               2982 |          3874 |            17477 | Warm, exit 0 |
| Improve coverage      |            11 |               2802 |             — |            12329 | 10 citations |

| Command | Box queue | Provision | Checkout | Setup | Restore | First output |  Run | Release | Result to answer |
| ------- | --------: | --------: | -------: | ----: | ------: | -----------: | ---: | ------: | ---------------: |
| Auth    |        14 |      2135 |      893 |  2024 |       — |          174 | 1899 |     629 |             7229 |
| API     |        74 |         — |        — |     — |    1769 |          179 | 3368 |     607 |             6811 |

From the request event to the first persisted output took 6,502 ms cold and 2,970 ms warm. The results arrived after 8,853 ms and 6,768 ms respectively. Provisioning includes the disposable copy. First output starts at command launch. Result to answer starts at durable completion. Authorization and service work also contribute to total time. These commands ran different suites, so the totals do not measure an isolated speedup.

The model chose `pnpm test` with the API, MCP, Jira, OIDC sign-in and runner auth test files, then `pnpm --filter @af/api test`. Output and answers agreed on 11 passed and 69 skipped, then 41 passed and 99 skipped. Database credentials were intentionally absent. Database-backed verification runs separately. Expanding output, reloading and continuing worked on the same task. A separate run exercised Stop, a deliberate assertion failure and loss of the runner after launch. The lease expired without a second launch. [Integration coverage](../apps/worker/test/execution.test.ts) checks recovery of the accepted output and isolation between commands.

#### Repository conversation performance

PR 2.1 reduced mean time to the first text of the final answer from **32.08 s to 9.14 s** across two four-turn trials, a 71.5% reduction against the original run above. The instrumented rerun of PR 2 averaged 26.69 s, giving a 65.8% reduction against that comparison. The final answer step is a proxy for useful content. A short introduction can precede the first substantive claim. Tool activity, reasoning and earlier narration do not count.

All trials below used GitHub at the full commit ID for `ecd5dc9`, `anthropic:claude-opus-5-5` and medium effort. A separate PostgreSQL database held four background task claims for all four slots. Each trial created a new requester-only conversation. Cold starts with an empty service cache. Warm starts a second chat on the same service and revision. The model provider manages its own cache. The original run did not record all counters, so the Before rows use a fresh instrumented run with the original retrieval and prompt behavior.

Times are milliseconds. Read, output and answer start at service execution. Total runs from client submission through the completion event. Tools include automatic reads. Requests count actual GitHub calls, including commit resolution. Hit rates use immutable-object lookups and also count turn-local index reuse after optimization. Input includes cached tokens.

| Run    | Question       | Read | Output | Answer | Total | Model steps | Tools | Requests | Hit rate | Input | Cached | Output tokens | Citations | Limit hit |
| ------ | -------------- | ---: | -----: | -----: | ----: | ----------: | ----: | -------: | -------: | ----: | -----: | ------------: | --------: | --------- |
| Before | Authentication |  796 |   3442 |  26763 | 34374 |           5 |    12 |       38 |    60.6% | 63552 |  23787 |          2808 |        20 | No        |
| Before | Lifecycle      |  385 |   3250 |  25954 | 38955 |           4 |    13 |        8 |    96.0% | 54472 |  21148 |          4250 |        20 | Yes       |
| Before | Improvements   |  359 |   4081 |  29342 | 38749 |           4 |     8 |        5 |    98.2% | 67561 |  46341 |          3792 |        18 | No        |
| Before | Second option  |  337 |   3092 |  24712 | 40232 |           4 |     8 |       20 |    66.7% | 49804 |  35927 |          3812 |        13 | No        |
| Cold   | Authentication |  815 |   5325 |   5327 |  9494 |           1 |     3 |        9 |    60.0% |  8855 |      0 |           753 |         6 | No        |
| Cold   | Lifecycle      |  397 |   3356 |   9545 | 14567 |           1 |     3 |        1 |     100% |  7244 |      0 |          1512 |        15 | No        |
| Cold   | Improvements   |  421 |   3270 |  11143 | 16002 |           1 |     3 |        1 |     100% |  8212 |      0 |          1543 |         6 | No        |
| Cold   | Second option  |  327 |   2803 |   7880 | 12569 |           1 |     3 |        1 |     100% |  8881 |      0 |          1214 |         7 | No        |
| Warm   | Authentication |  350 |   2730 |   2730 |  7288 |           1 |     3 |        1 |     100% |  8855 |   8851 |           714 |         6 | No        |
| Warm   | Lifecycle      |  339 |   4176 |  13372 | 13404 |           2 |     6 |        1 |     100% | 16846 |   7227 |          1219 |         9 | No        |
| Warm   | Improvements   |  326 |   2931 |  14202 | 18311 |           1 |     3 |        1 |     100% |  8957 |      0 |          1918 |         6 | No        |
| Warm   | Second option  |  359 |   2870 |   8902 | 13753 |           1 |     3 |        1 |     100% |  9554 |      0 |          1400 |         8 | No        |

**Where time went.** Before optimization the first turn spent 25.30 s in five model steps and about 8.9 s in repository activity. The lifecycle turn hit the old limit despite 96 cache hits and just eight provider requests. Four searches in that turn tried to list files as directories. With the [new retrieval limits](pi-sdk.md#limits-and-deployment), four questions needed 12 cold or four warm requests, down from 71. Average input fell 83.6%. Model steps still accounted for 100.31 s of 105.39 s of client elapsed time across the eight turns, including stream handling. The slowest turn reached its answer at 14.20 s despite a 326 ms first read and a single model call. A cache hit cannot eliminate inference.

Across eight optimized observations the median and maximum were 355/815 ms for the first read, 3,101/5,325 ms for model output, 9,224/14,202 ms for answer text and 13,579/18,311 ms for completion. Queue waits were 4–16 ms. Two samples per question do not establish a stable p95. Exploratory runs during tuning included follow-ups over 15 s when the model chose to investigate further. The live timings precede final defensive limits for large indexes and partial trees. Those paths have fixture coverage.

**Answer review.** Both chats located the auth port, local and token adapters, scoped hook and request principal. The cold lifecycle answer stopped short of error handling. Its second recommendation proposed expiring the local principal cache. The next answer correctly identified the suggestion and corrected the mistaken implication that expiry would respect demotion. The resolver grants local admin again. The warm chat expanded its second suggestion about unrecognized 4xx errors and narrowed an earlier overstatement about all 4xx errors. The local adapter's conditional Host check alone cannot establish that a headerless request reaches it in deployment. The rate limiter's construction site alone also does not establish where it stores counters. These remain reasons to check interpretation independently.

All 63 structured ranges resolved at the commit and all explicit inline path and line references in the two final trials had structured coverage. The tool boundary exposed only pinned reads. No conversation acquired a runner, allocated a box, checked out source, ran setup or wrote to the repository. A second principal could not read the events. Replay reached the same completion cursor and the background queue retained its four claims. The claims exercised scheduling isolation. They did not simulate resource contention from four executing builds.

**Before rollout** apply migration 0022 and keep all readers and claimants compatible. No new migration is needed for repository reads. Confirm the [provider requirements and limits](pi-sdk.md#repository-reads), approval to pass source to the model, service CPU between requests, live access on the target instance and retention policy. Verify live provider and model behavior, cancellation and p50/p95 under expected concurrency before expanding the pilot. The full Ask and Plan milestone also needs plan persistence, explicit editing and the restricted handoff described above.

### 3. Edit, test and keep a draft across turns

**Private editing decision.** Keep one Pi loop in the service. A batch describes exact text edits to a pinned, authorized tree. The service computes the expected file delta in memory. Only a leased offline box may materialize it and attest to the captured bytes. The background checkpoint stages the whole tree, so it cannot distinguish an intended edit from a test artifact. Private edits use a clean checkout without running project scripts. Checks restore the validated delta before setup and run in disposable copies. PostgreSQL owns both the recovery checkpoint and completed history. Only the final turn transaction advances the saved revision. No private operation enters the background review or publication pipeline.

- Reuse the author loop, model registry, sandbox, file tools and verification logic. Restore the last saved draft over its pinned base before editing. Keep checks sourced from trusted configuration or the base commit, even if the agent edits test configuration.
- Separate an in-progress recovery checkpoint from a completed draft. Store immutable draft revisions or an equivalent retained snapshot. Save base SHA, expected MR source head, branch, patch, digest, verification results, review state and producing turn. Write the completed draft pointer, turn outcome and event atomically. A successful answer-only turn leaves the draft intact.
- On cancellation or failure, keep the last completed draft and identify partial progress separately. Offer resume of recoverable work or discard of the partial attempt. Never promote incomplete output silently. If the base or target moved, preserve the old draft, show the changed target and require a refresh or conflict-resolution turn.
- Display the accumulated unpublished diff and, when requested, what changed in the latest edit. On an existing MR distinguish the full MR diff from the proposed changes on top of its head. Show binary, oversized and omitted files explicitly. Block publication if the reviewed file set and outbound payload differ.
- Use focused tests during iteration. Run required verification and the independent reviewer for the exact proposed revision before publication. Reuse valid checks when inputs match. Separate new regressions from baseline failures. If review causes edits, create a new revision and invalidate stale checks and approvals. Preserve existing escalation and policy rules.
- Retain the warm follow-up path. Test the same sequence with warm reuse disabled. Instrument checkout, setup and model time separately before optimizing runner lifetimes.

**Exit test** — Edit A, ask a question, edit B, cancel C, release the runner and resume. The draft contains A and B exactly. No external write has occurred. The user can discard the draft without closing the chat.

#### Verified private drafts

The [local workflow](local.md#edit-privately) uses the [same API and event cursor](workspace-api.md#private-drafts) for edits, checks and questions. See [Pi permissions](pi-sdk.md#private-editing) and [reconstruction](runners.md#reconstructing-private-drafts). Review, MR targets and required checks for publication belong to the next step.

One browser session used GitHub `sindresorhus/escape-string-regexp` at `a7f7daba`, the configured Claude Opus 5.5 model, PostgreSQL and offline Podman with Node 24. The project needed no install. These are individual observations in milliseconds, not throughput targets. First token includes tool calls. After box measures the wait for first nonblank answer text after the last execution. Total starts at the service claim.

| Turn                                                                        | Service queue | First token | After box | Total |
| --------------------------------------------------------------------------- | ------------: | ----------: | --------: | ----: |
| Explain escaping, no box                                                    |            21 |       10809 |         — | 17733 |
| Recommend a change, no box                                                  |             8 |        3385 |         — |  7863 |
| Change type error and check syntax                                          |             9 |        2458 |      2181 | 26531 |
| Explain diff, no box                                                        |             9 |        2151 |         — |  3829 |
| Add four tests and run them                                                 |            22 |        2862 |      4102 | 34393 |
| Repeat test command warm                                                    |            17 |        2502 |      3540 |  8683 |
| Locate new helper calls, no box                                             |            20 |        2746 |         — |  6721 |
| After restart, hash files and run tests                                     |             5 |        3156 |      3383 | 10382 |
| Add a fifth test and run cold                                               |             9 |        3147 |      3968 | 21675 |
| After cancellation and explicit resume, check six tests and cite the helper |            26 |        4409 |      8041 | 18240 |
| Introduce a failing expectation and observe exit 1                          |            15 |        3400 |      7091 | 25038 |
| Fix it, six passes and zero skipped                                         |             4 |        3297 |      3534 | 17899 |

| Selected operations         | Box queue | Provision or copy | Checkout | Restore | Setup | Edit | Capture | Command | Request through receipt |
| --------------------------- | --------: | ----------------: | -------: | ------: | ----: | ---: | ------: | ------: | ----------------------: |
| First edit                  |        15 |               663 |      435 |       — |     0 |  159 |     127 |       — |                    2411 |
| Second edit, warm           |        18 |               418 |        — |     120 |     — |  285 |     139 |       — |                    1892 |
| Four tests, cold            |        11 |               544 |      443 |     119 |     0 |    — |       — |     172 |                    2868 |
| Same tests, warm            |        19 |               381 |        — |       — |     — |    — |       — |     191 |                    1860 |
| Hash and test after restart |        18 |               640 |      417 |     129 |     0 |    — |       — |     176 |                    2814 |
| Third edit, reuse disabled  |        18 |               614 |      384 |     123 |     0 |  257 |     114 |       — |                    2808 |

Receipt time includes access checks, validation and release. Checkpoint writes took 2–5 ms and completed revision updates took 3–6 ms inside the transaction. Model and provider time dominated this small fixture. The first helper answer located the right lines but lacked structured references. Prioritizing changed files in the bounded preview yielded private citations on the resumed run.

The accumulated diff held the one-line replacement and 19 new lines. Last edit isolated those 19 lines. Both reconstructed file hashes matched the independently hashed stored bytes after stopping the service and worker, disabling warm retention and reloading. Stopping the sixth-test edit during a delayed check left five tests saved. Resume created a new revision with no current checks. Undo, restoring turn five and discarding all left the same chat usable. The observed GitHub head stayed unchanged. [API tests](../apps/api/test/drafts.test.ts) cover dropping an attempt, two requesters, conflicting requests, moved heads and revocation. [Worker tests](../apps/worker/test/execution.test.ts) cover dirty setup and command copies, runner loss and remote RPC. No live GitLab or Cloud Run measurement was taken.

#### Dependency setup and sandbox internet access

**Verified locally.** After a 212 ms restore, the original failure took 6 min 56 s to surface. Vitest never started. A [regression test](../packages/core/test/execution.test.ts) reproduced the missing offline flag. The [setup implementation](../packages/core/src/pipeline/private-setup.ts) handles the detected install and simple explicit pnpm installs from the trusted base or catalog, leaving compound shell strings alone. Use the [pinned image recipe](local.md#build-an-offline-pnpm-image).

- **Offline by default.** Prepare the package store and registry metadata for the pinned lockfile at the paths the sandbox actually uses. Use the package manager’s offline mode. On a cache miss, stop promptly, identify the missing dependency or metadata and explain how to prepare the image. Show **Preparing dependencies** after restoration, with a separate setup timeout. Start the test timer only when the command starts.
- **Optional internet access.** Let operators allow outbound access for a repository, starting with package downloads from approved registries or mirrors. Enforce destinations outside the sandbox. Keep project scripts and test commands offline unless separately authorized. Block access to the host, private services and cloud metadata. Keep credentials outside the box. A draft or chat instruction cannot expand access. Recheck policy before warm reuse.

**Exit test** — On a cold runner with missing metadata, verify a prompt offline setup failure, a saved diff and a clear indication that tests never ran. Repeat with a complete offline cache and with only the required registry approved. Both runs must reach the test command. Verify that an unapproved destination and a redirect to it are blocked, then revoke access and repeat on a warm runner. Failed setup must still block publication.

[Real runner results](../apps/worker/test/execution.test.ts) with Node 24, pnpm 12.4.1, Vitest 5.1.2 and offline Linux arm64 Podman boxes are in milliseconds. A dash indicates no separate operation. The clean base lacks the newly added test.

| Run                          | Restore | Setup | Command | Observed result          |
| ---------------------------- | ------: | ----: | ------: | ------------------------ |
| Missing metadata             |     124 |   330 |       — | Tests did not run        |
| Missing package              |     121 |   395 |       — | Tests did not run        |
| Draft with failing assertion |     113 |   340 |     381 | One failed               |
| Clean comparison             |       — |   335 |     278 | No matching test, exit 1 |
| Corrected draft              |     101 |   318 |     377 | One passed               |
| Warm follow-up               |       — |     — |     361 | One passed               |
| Replacement worker           |     124 |   337 |     404 | One passed               |
| Lockfile change              |     122 |   348 |     339 | One passed               |

The built app reconnected at 320 and 1,440 px. The header and expanded command displayed **Preparing dependencies**, step 2 of 2 with its 900 s limit, then a separate 300 s command limit on the prepared image. **Changes** retained all three files and showed **Tests did not run** on a miss. A separate two-turn regression reproduced the same draft ID and digest across image replacement. [Recovery tests](../apps/worker/test/execution.test.ts) include cancellation, lease loss and access withdrawal. [Publication tests](../apps/worker/test/publication.test.ts) independently blocked base and candidate setup failures, preserved zero writes and verified a prepared image through confirmation.

[Optional downloads](runners.md#optional-approved-pnpm-downloads) fetch an approved, digest-pinned package bundle on the worker. The sandbox always stays offline. The [network tests](../apps/worker/test/pnpm-mirror.test.ts) simulate DNS and HTTPS, reject unexpected destinations and redirects, and verify bytes before import. Real Podman consumed the fixture bundle and passed cold and warm checks. Revocation invalidated reuse and blocked publication based on earlier policy. Live mirror connectivity remains unverified.

### 4. Add explicit, recoverable publication

- Show the exact destination, proposed commit, files, checks, reviewer outcome, title and editable MR description. Generate public text only from approved fields. Exclude prompts, transcript excerpts, logs, private decisions and attachments. Scan outbound content and block suspected secrets pending correction.
- Create a publish action bound to the actor, task, draft digest, base, target and expected branch head. Disable duplicate submits in the client and enforce uniqueness in the store. Queue it independently of normal chat text. Never interpret “looks good” as permission to publish.
- Serialize branch writes by provider, canonical host, repository and branch across tasks. A task lease alone cannot prevent two conversations targeting the same branch. Use a short renewable write reservation and an expected-head check at the actual push. For a new branch require that it does not yet exist. Never force a changed branch to match an older draft.
- Recheck user access, current MR state, source and target branches, head, verification and draft identity immediately before the side effect. Refuse closed, moved or unsupported targets. Preserve the draft on failure. Use the existing branch-only path for plain git and preserve read-only restrictions.
- Record intent before the outbound operation, then record push and MR results separately. On timeout or crash, reconcile the remote commit and existing MR before retrying. If a push succeeded but MR creation failed, offer to finish creating the MR without rerunning the model or pushing again.
- Update the chat's published base and MR link after success. Leave the composer open. Show an audit entry with actor, target, revision, time and result. Keep credentials and sensitive payloads out of it.

**Exit test** — Double-click Publish, lose the response after push, restart the worker and retry. One intended commit and one MR exist. A concurrent external push blocks publication without dropping the developer's draft.

**Pilot A** — Developers can now replace the basic coding-chat loop, including publication. Pilot on a small set of repositories before expanding GitLab writes.

#### Verified publication

The [Publish dialog](../apps/web/src/components/publication.tsx) prepares a complete candidate from the saved revision and developer-entered public text. See the [action contract](workspace-api.md#publish-a-private-draft), [rollout and limits](runners.md#publishing-private-drafts) and [worker integration tests](../apps/worker/test/publication.test.ts). Plain git adds a branch. The hosted paths create a draft request once and then update its source branch by a direct child commit. Publication does not edit existing request text or send comments or reviewer invitations.

A browser trial used the real web app, API, PostgreSQL, worker and Podman boxes with a seeded draft, one catalog assertion, scripted review and a temporary bare git remote. At 320 × 760 in dark mode and 1380 × 890 in light mode the chat stayed within the viewport. Escape returned focus, confirmation required the checkbox, keyboard submission worked and a fake password blocked preparation. The preview showed the executable edit, deletion and new file together. No branch existed before confirmation.

| Stage   | Observed time | Measurement                                                         |
| ------- | ------------: | ------------------------------------------------------------------- |
| Prepare |        245 ms | Worker start through destination inspection and commit construction |
| Verify  |      3,387 ms | Fresh base and candidate checkouts, setup and checks                |
| Review  |        671 ms | Separate reviewer copy and scripted verdict                         |
| Publish |        448 ms | Queue event through lost push receipt and visible uncertainty       |
| Recover |        151 ms | Reconciliation event through published receipt                      |

These are single fixture observations. The publish measurement includes 103 ms from push intent to uncertainty. The browser reloaded after the remote accepted the commit and the local acknowledgement was deliberately lost. The composer was locked. After replacing the API and worker instances, **Check remote again** found the exact commit. Events 6–13 recorded preparation, readiness, queue, push intent, uncertainty, reconciliation, push receipt and publication in order. The original target was unchanged, one new direct child existed and the same chat showed no unpublished changes with the composer enabled.

A second trial used scripted Pi responses with the conversation service, worker and offline Podman checks. A repository question and “publish this” produced no publication event or branch. After explicit publication, a new edit went through checkout, restoration, capture and save on the published commit. Changes listed only the edited `note` file. Both remote heads and the published file bytes stayed unchanged.

The worker suite separately uses Node tests in offline boxes, compares exact bytes, tree, modes and parent, and exercises a second publication. Simulated GitHub and GitLab each lost both the push acknowledgement and the request response. Each recorded one initial push, one draft creation and one later push to the linked branch. A moved target, closed or retargeted request, unsupported fork, competing chat, stale lease or lost access cannot authorize another write. [GitHub](../packages/scm-git/test/github.test.ts) and [GitLab](../packages/scm-gitlab/test/gitlab.test.ts) adapter fixtures inspect the actual request shapes. Live provider writes, live model review, company routing and Cloud Run remain unverified.

### 5. Build the GitLab review workspace

Read-only Reviews is available behind `AF_GITLAB_REVIEWS` with personal authorization. See the [fixture results](#verified-gitlab-reviews). Writing fixes depends on steps 3 and 4.

- Add a personal MR read service alongside suggestions. List authored MRs and review requests separately, including changes created outside Agent Factory. Paginate and deduplicate using instance, project and MR IID. Keep suggestions as shortcuts to actionable items.
- Parse pasted links against the configured GitLab origin. Resolve project and MR together under the user's credentials. Reject mismatched projects. Do not fetch arbitrary URLs. An MR number alone is insufficient across repositories.
- Show source and target, readiness, conflicts, approvals, discussions, current checks, timestamps and a versioned GitLab diff. Preserve unavailable, checking and unknown states. A missing check must never appear as passing. Allow read-only review where push access is absent.
- Open the developer's existing linked conversation or start a private review chat. Bind its context to the MR revision. Keep review of another person's change read-only unless an explicit supported edit is requested. Never repurpose a different developer's chat.
- Refresh on focus, manual request and after actions. Poll active MRs conservatively, back off on rate limits and stop polling hidden views. Cache by user and project. Compare the latest head before applying feedback.

**Exit test** — An externally created MR appears under Reviews, opens from its URL and can be discussed without writes. A new push in GitLab marks the earlier context stale. A user losing access cannot continue reading cached discussions.

#### Verified GitLab reviews

The [Reviews page](../apps/web/src/pages/reviews.tsx) uses the [personal reader](../packages/scm-gitlab/src/reviews.ts) and [requester-only service](../apps/api/src/reviews.ts). The [contract](workspace-api.md#private-gitlab-reviews) describes the identity and revision checks. A task keeps one lease, turn sequence and event cursor. The [review rows](../packages/db/src/reviews.ts) hold the protected part of its history. This lets coding work continue without replaying review contents after GitLab access changes. The original draft, partial work and publication target stay in the coding view.

The [controlled fixture](../apps/api/test/review-fixture.ts) ran the real API and shared client with disposable PostgreSQL, scripted Pi and a simulated GitLab installation under a nested path. Two linked users had distinct tokens. The reader had no catalog projects. Each list returned a duplicate on page one and another project with the same IID on page two. The MR reported six changes and returned five files, including a rename with three code lines, a collapsed patch, binary data, an oversized patch and a protected file. Two discussion pages included a current anchor, an internal note, an outdated note and an unplaced note. Approval reads could fail independently.

One local sample measured elapsed time through the HTTP client. It excludes browser rendering and real provider or model network latency. Counts include identity and revision checks.

| Operation                                    |  Elapsed | GitLab GETs | Model calls |
| -------------------------------------------- | -------: | ----------: | ----------: |
| Requested list, first page                   |  21.0 ms |           2 |           0 |
| Detail with discussions and approval failure |   9.5 ms |           7 |           0 |
| Versioned diff                               |   4.5 ms |           4 |           0 |
| First question through terminal SSE          | 146.4 ms |          24 |           1 |
| Reauthorized detail with answer              |   6.7 ms |           7 |           0 |

A separate browser pass used the built web app behind a path prefix. Both lists and two detail tabs took 30 GETs with zero models, tasks, boxes or writes. Asking once produced one conversation and one model call. Both tabs showed the answer and cleared the content after revocation. Other passes covered nested link entry, keyboard submission, citation focus, a second question, deep-link reload, push to version 33, historical answers, outdated green CI and the changelog. Checked light and dark appearances, including 320–390 px phones and a 1,440 px desktop. The [web tests](../apps/web/test/reviews.test.tsx) cover loading, empty lists, late responses, rate limits, reconnect and lost receipts.

The [API suite](../apps/api/test/reviews.test.ts) exercises migration from 0025, duplicate requests, full box capacity, published chat isolation and draft preservation, invalid links, a retarget during pagination, changed heads and closure during inference, expired personal credentials, access loss, disabled readers and SSE replay. A scripted tool call and uncited or secret-bearing responses fail closed. These results cover controlled fixtures only. Live GitLab permissions, provider latency, actual model citation quality and Cloud Run remain unverified. See [rollout and rollback](cloud-run.md#read-only-gitlab-reviews).

### 6. Reply, resolve and implement feedback

- Reuse the discussions adapter and thread UI. Add explicit reply, resolve and reopen operations for existing threads. Show the posting identity and editable text. Human replies go directly through the authenticated API without a runner or model call.
- Recheck project, MR, thread, permissions and resolution state. Handle outdated line anchors and already-resolved threads. After an ambiguous timeout, reload the discussion and reconcile before offering a retry. Give each action its own audit record.
- Let the developer select specific discussions and send those IDs to the linked chat. Re-fetch the selected notes server-side. Extend the existing suggestion model where it groups a whole comment category. Never silently include unselected comments or drop stale selections.
- Present a proposed edit through the same draft and Publish flow. An agent may suggest a reply. Posting it and resolving the thread remain separate decisions. Existing conflict support stays available without turning on automatic remediation.

**Exit test** — Choose two of four discussions. The agent addresses only those two. After publishing, the user replies, resolves one thread and reopens it. The other threads remain untouched.

### 7. Bring failing builds into chat

- Add general pipeline and job reads beside the existing security-specific detection. Bind pipeline and job IDs to the authorized project and MR revision. Distinguish branch pipelines, merged-result pipelines, superseded runs and unsupported cross-project cases. Label local verification separately from GitLab CI.
- Show stage, job, status, timing and a link to GitLab. Fetch a bounded log excerpt only when requested. Limit bytes, time and output. Strip control sequences and redact credentials before returning or logging content. Keep raw traces out of task events, transcripts, telemetry and the database. If safe extraction is unavailable, retain status and direct links only.
- “Explain failure” creates an Ask turn with the selected job reference and sanitized evidence. Show the failing command, relevant error lines, likely cause and confidence. Separate likely infrastructure or flaky-test failures from code regressions. Avoid making an edit when the evidence is insufficient.
- “Fix in chat” starts an Edit turn. Recheck the revision first, run relevant local checks, present a draft and use the normal publishing path. Follow the pipeline for the new commit. Never treat a successful old pipeline as proof for the new revision.
- Handle missing access, erased logs, retries, delayed pipeline creation and cancellation. Defer automatic repair loops and retry/cancel controls.

**Exit test** — A deliberately failing job produces a sanitized diagnosis. A correction goes through one explicit update. The new pipeline turns green in the workspace. A planted test secret never reaches the browser, model, history or audit log.

#### Verified review and CI loop

The [discussion](workspace-discussions.md#verification), [CI](workspace-ci.md#verification) and [selected edit](../apps/api/test/review-fixes.test.ts) trials cover the built web app, personal permissions, two of four threads, deep links, lost acknowledgements, revoked access and stale pins. Selected edits recheck evidence after inference before disclosing the answer. Raw traces and planted secrets stayed out of replay. The implementation keeps the full review in **Reviews** with a link from the published chat. **Fix in chat** returns to the same coding URL. This keeps provider reads and their expiry checks together.

One combined trial used the API, PostgreSQL, a previously published chat, real Git objects and an isolated bare remote, scripted Pi responses and simulated personal GitLab requests. A cold Podman run of `pnpm exec vitest run discount.test.js` failed on 100 versus 99. Pipeline 44 supplied a cited diagnosis. A duplicate fix submission yielded one edit. After restarting the conversation service at the edit checkpoint, a fresh box restored the change in 122 ms, prepared dependencies in 205 ms and passed the test. Verification reproduced a failing base and one passing candidate test. Independent scripted review cleared the draft. Two identical confirmations produced **one** local branch update with the expected parent and file. The old pipeline became outdated, then waiting, then pipeline 45 reported success on the new SHA. A reply, resolution and reopening each took one simulated write. No live provider was contacted.

### 8. Roll out and verify

**Deployment pending.** Run through [the compatible-reader upgrade](cloud-run.md#read-only-gitlab-reviews) with [migration 0027](../packages/db/migrations/0027_discussion_actions.sql) and keep the [runner restrictions](runners.md#private-command-execution). The local profile was verified with GitLab disabled. The GitLab transport, model and mirror fixtures exercise the contracts without establishing production readiness. No target GitLab project or deployment was changed.

1. Introduce additive migrations and compatible readers first. Test fresh install and upgrade with real legacy-shaped fixtures. Deploy the service and compatible runner image with workspace creation off. Drain or exclude old workers and retained runners before enabling it.
2. Enable private read-only sessions for a pilot team. Expand to drafts and explicit publication, then MR reads, human discussion actions and CI traces. Use independent switches so disabling trace access does not disable chat.
3. Roll back by disabling new actions and leaving saved sessions readable on a compatible release. Do not downgrade a worker onto unfamiliar tasks or discard draft storage. Reconcile in-flight actions before resuming writes.
4. Validate the complete scenario at the top of this document against a dedicated test project on the target GitLab version. Include one real cold runner, one service restart, an expired credential and two developers targeting the same branch.
5. Track first useful answer time, restoration failures, publish conflicts, duplicate external actions, stale CI attribution and how often developers still need GitLab. Compare with the step 0 baseline. Any unintended write, cross-user disclosure or lost completed draft blocks expansion.

## Implementation boundaries

| Layer      | Proposed change                                                                                                                                                                                                                                                                                                                              |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core       | Keep workspace behavior in `packages/core/src/pipeline`. Separate turn dispatch, read-only execution, draft finalization and publication policy into focused modules. Keep tool capabilities, contracts and SCM interfaces in core.                                                                                                          |
| Storage    | Extend task options and versioned state with compatible defaults. Add durable draft revisions, action receipts and branch reservations with transactional uniqueness and ownership checks. Persist a turn record keyed by task and turn if needed for explicit intent, client request ID and outcome. Do not duplicate the entire event log. |
| Public API | Extend task creation and messaging, preserve reply, cancel, events and changes. Add draft inspection/discard, prepare/publish and action-status operations. Add authenticated MR list/detail/diff, discussions, pipeline, jobs and excerpt reads. Keep GitLab-specific detail separate from generic task results.                            |
| Client     | Update `packages/core/src/api-contract.ts`, `apps/api/src/app.ts`, DTOs and `packages/client` together. Verify CLI and MCP consumers. Add no new automatic actions for existing integrations.                                                                                                                                                |
| Worker     | Maintain `packages/core/src/runner-contract.ts`, `apps/api/src/runner-api.ts` and `apps/worker/src/remote-store.ts` in lockstep. Verify current lease ownership on new mutations, including after replacement. Distinguish cancellation, graceful shutdown and lease loss.                                                                   |
| UI         | Keep task URLs, build the workspace around existing components and query hooks, and handle new event types in both live and replay paths. Keep team views free of private session data.                                                                                                                                                      |
| GitLab     | Implement provider calls in `packages/scm-gitlab`. Keep personal credentials server-side. Distinguish access to read a project, see logs, comment and push. Preserve existing non-GitLab adapters.                                                                                                                                           |

## Test strategy

- **Core** — Extend pipeline, tools, prompts, feedback, Pi and changes tests. Cover zero writes in private modes, compaction, mixed turns, trusted checks, draft restoration, stale approvals and interrupted publish.
- **Database** — Use isolated PostgreSQL with required DB tests. Exercise migrations, two tabs, two concurrent workers, lease expiry, atomic task and event updates, deletion and rollback.
- **API and clients** — Validate owner and different-principal requests, global visibility settings, expired credentials, retries, SSE cursor replay, old tasks and existing CLI and MCP flows.
- **Worker and sandbox** — Exercise both direct and remote stores, cancellation, warm reuse, cold reconstruction and runner replacement. Run real sandbox integration and target-environment isolation tests separately.
- **Provider isolation** — Run shared turn tests against GitHub-only, GitLab-only and plain git fixtures. Assert disabled providers receive no calls. Exercise read-only behavior, wrong accounts, stale heads and ambiguous PR creation results.
- **GitLab** — Test paginated and stale responses, partial failures, duplicate requests, permission changes, deleted threads, malformed logs and mismatched pipeline revisions. Use a dedicated non-production project for live acceptance.
- **Web** — Test keyboard navigation, saved composer drafts, long chats, narrow and wide layouts, light and dark themes, reconnection, empty states, errors and confirmation dialogs.
- **Repository checks during implementation** — Follow the [testing guide](testing.md). Run focused suites, database-backed tests, `pnpm check`, `pnpm build` for bundled changes and the coverage gate. Follow the repository's 85% changed executable line requirement. Record any skipped integrations before rollout.

## Reference material

- [Factory App](https://docs.factory.com/factory-app/overview) and [Code Review](https://docs.factory.com/factory-app/code-review) describe the product experience used as a reference.
- [GitLab merge requests](https://docs.gitlab.com/api/merge_requests/), [discussions](https://docs.gitlab.com/api/discussions/) and [jobs](https://docs.gitlab.com/api/jobs/) describe the provider operations to validate against the deployed instance.
- [Cloud Run service identity](https://cloud.google.com/run/docs/securing/service-identity) covers service identity configuration. The actual isolation boundary and identity permissions must be verified for this deployment.

## Web enhancements to reconsider after the first pilot

Keep these browser enhancements outside the initial 35. Revisit them after the coding pilot and update the [scope checklist](workspace-scope.md) if priorities change.

- **Queue next** — Add a distinct ordered request queue after step 1. The present message path steers the current turn and can combine unread messages. Queued work should start one turn at a time and pause on unresolved questions or errors.
- **Search** — Start with project and title matching. Add requester-scoped full-text search of the visible conversation after retention and deletion rules are in place. Exclude raw model traces.
- **Fork** — After step 3, link a new task to a saved turn and immutable draft revision. Give it a separate branch and box, with no inherited pending actions or approvals.
- **Merge conflict assistance** — Retain existing conflict suggestions. If promoted, add a dedicated preview that exposes the new target and resolution before running checks and requesting publication.
