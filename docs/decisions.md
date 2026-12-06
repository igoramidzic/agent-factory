# Decision log

Decisions made while building the factory, with the reason for each and what was given up. The research behind the architecture is in [research.md](research.md).

## Preferences the requester chose

These four were real preference questions and were asked before building.

| Question               | Answer                                                                                                                                                                 |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sandbox                | Local OCI containers, driven through the Docker or Podman CLI, behind a sandbox interface. A stronger isolation boundary comes with the move to GCP.                   |
| GitHub auth            | A personal GitHub token for now, read by the worker from the environment. GitHub App authentication is implemented in the adapter and selected by configuration.       |
| Demo repository        | A new, private, throwaway repository (a small TypeScript library with lint and tests), registered under two sample TLAs so that repo confirmation can be demonstrated. |
| Git flow for this repo | Commit as work lands and push straight to `main`. No secrets are committed.                                                                                            |

Everything below was decided without asking.

## Architecture

### 1. PostgreSQL is the system of record and the work queue

**Decision.** Tasks, events, questions, checkpoints and the catalog live in PostgreSQL. The `tasks` table is also the queue: a worker claims the oldest `queued` task with `FOR UPDATE SKIP LOCKED`, takes a lease, and renews it with heartbeats. There is no separate broker.

**Why.** The requirement is that task state is never in a client session and survives any process dying. With one store, "the task is queued" and "the task exists" cannot disagree, and a claim, a status change and its event commit in one transaction. One dependency is also the simplest standard setup locally and on any cloud.

**Trade-off.** A dedicated queue (Redis, Pub/Sub, SQS) scales to higher throughput and has delayed delivery built in. Tasks here take minutes and arrive at human pace, so queue throughput is not the constraint.

### 2. Append-only event log, LISTEN/NOTIFY, and SSE resumable by sequence number

**Decision.** Every step appends a row to `task_events` with a global, increasing `seq`. The API streams events over Server-Sent Events. A stream reads forward from a cursor (`?after=` or `Last-Event-ID`), and a PostgreSQL notification only tells it to read again. Each API process holds one LISTEN connection and fans notices out in memory. The 15-second keep-alive ping also triggers a re-read.

**Why.** A notification carries no data, so a lost or duplicated one cannot lose or duplicate an event; the ping bounds the delay if one is lost. Because the log is the source, "live progress" and "history after reconnecting" are the same code path. SSE works through ordinary HTTP infrastructure and with `fetch`.

**Trade-off.** WebSockets would allow replies on the same connection. Replies are rare and are ordinary POST requests, so a one-way stream is enough.

### 3. A blueprint-style pipeline: deterministic steps in code, agents only where judgment is needed

**Decision.** The pipeline has fixed phases, `resolve -> implement -> review -> publish`. Cloning, planning and running checks, checkpointing, publishing the branch and opening the PR are plain code. Only implementing and reviewing are agent steps.

**Why.** This is the main lesson from Stripe's Minions and similar in-house systems: an agent that is told to "run the tests and open a PR" sometimes does not, or reports that it did. Code that always runs the checks and always reports their real output cannot be talked out of it.

**Trade-off.** A fully agentic loop adapts to unusual repositories without configuration. Here such repositories state their commands in the catalog or in `.agent-factory.yml`.

### 4. A checkpoint is a base SHA plus a binary patch, stored in PostgreSQL

**Decision.** After each author pass the staged diff against the base commit (`git diff --cached --binary`) is saved with the base SHA. When a task waits for a human, the sandbox is destroyed. Whichever worker resumes the task creates a fresh sandbox, clones, and applies the patch.

**Why.** A question can wait for days. Holding a container that long costs money and ties the task to one machine. With the patch in the database, a worker crash, a deploy or a restart loses at most the pass in progress.

**Trade-off.** Untracked build output and installed dependencies are not part of the checkpoint, so setup runs again on resume. Patches are capped at 20 MB.

### 5. The agent loop runs in the worker; the sandbox only executes tool calls

**Decision.** The conversation with the model happens in the worker process. The sandbox receives shell commands and file reads and writes.

**Why.** The model key and the conversation never enter the place where untrusted repository code runs. The same loop works with any sandbox provider, and the model is a configuration value rather than a harness installed inside an image (see decision 27).

**Trade-off.** Every tool call is a round trip from worker to container. Running a ready-made agent harness inside the sandbox would give its built-in tools for free, at the cost of putting credentials next to untrusted code and tying the factory to one vendor's harness.

### 6. The write credential never enters a sandbox

**Decision.** The worker reads the changed files out of the sandbox and publishes the branch through the SCM API (on GitHub, the Git Data API: blobs, tree, commit, ref). The clone credential is passed only in the environment of the single clone command and is not written to the container's git configuration. Git hooks are disabled in the workspace.

**Why.** Code under the agent's control, including the repository's own install and test scripts, runs in the sandbox. If a push credential were there, a prompt injection or a malicious dependency could use it.

**Trade-off.** Because the credential is not kept, later fetches are impossible, so the clone is a full clone rather than a partial one. Changes to submodule pointers cannot be expressed as file contents and are skipped, and the PR says so.

### 7. Verification is planned from the base commit and compared against a baseline

**Decision.** The commands come from, in order: the catalog entry for the repo, `.agent-factory.yml` at the base commit, detection from the toolchain. A check that fails on the change is then run on the untouched base commit; if it fails there too, it is marked as failing on base.

**Why.** Reading the plan from the base commit means a change cannot weaken its own checks. The baseline separates "the change broke this" from "this was already broken", so neither agent wastes rounds on failures that predate the task, and the PR table shows which is which.

**Trade-off.** The base commit is checked lazily: only for a check that fails on the change, so a change that passes pays nothing. On a repository whose suite takes minutes, running every check on the base commit before the author started was a third of a small task's wall-clock time. The cost of being lazy is that the author is not told up front what is already broken; it finds out when it runs something, or when the pipeline hands the failure back marked as old. `AF_VERIFY_BASELINE=eager` restores the up-front run, and `off` never checks the base.

## Review protocol

### 8. The reviewer starts fresh and never sees the author's conversation

**Decision.** The reviewer gets the task text, the diff, the check results and the open findings. It can read files and run commands in the sandbox but cannot edit. After each review the workspace is reset to the checkpoint.

**Why.** A reviewer that reads the author's reasoning tends to adopt it. Independent context is what makes the review adversarial rather than a second opinion from the same mind. Resetting the workspace means nothing the reviewer ran can leak into the change.

### 9. Structured findings and a ledger decide agreement, not the verdict word

**Decision.** The reviewer submits findings with a severity (`blocker`, `major`, `minor`, `nit`) through a tool with a strict schema. Findings are kept in a ledger across rounds. `blocker` and `major` block. The author must answer each blocking finding as `fixed` or `disputed` with a note, and the reviewer rules on each answer as resolved, conceded or still open. The loop has agreement when no blocking finding is open, whatever the verdict says.

**Why.** "Approve" with open blockers and "request changes" with only nits both happen. Counting findings is checkable; a verdict word is not.

**Details that follow from it.**

- Silence is not assent: a blocking finding the author did not answer stays open.
- Failing checks become findings raised by the verifier. They close only when the command passes or the requester accepts the failure.
- Stalemate detection: a finding the author disputes and the reviewer re-affirms escalates immediately rather than burning the remaining rounds.
- Round limit: 3 by default (`AF_MAX_REVIEW_ROUNDS`), overridable per TLA (`maxReviewRounds`) and per task (`--max-rounds`).

### 10. Unresolved disagreements go to the requester, and the task waits

**Decision.** At a stalemate or the round limit the task asks the requester, showing each disputed finding with both positions. The answer is `fix_all`, `accept_all`, `abandon`, or a decision per finding, optionally with free-text instructions. Ordered fixes go back to the author, followed by one advisory review round that is recorded in the PR but cannot block. If a check that passed on the base commit still fails at the end, the PR is opened as a draft.

**Why.** The requester owns the task and is the right tiebreaker. The advisory round keeps a second pair of eyes on fixes the requester ordered, without reopening an argument the requester already settled.

### 11. Author and reviewer models are configured separately

**Decision.** Both default to `claude-opus-5-5`. `AF_AUTHOR_MODEL` and `AF_REVIEWER_MODEL` set them globally, and `authorModel` and `reviewerModel` set them per TLA. A name may carry its provider (`google:gemini-3-pro`), so author and reviewer can be on different vendors.

**Why.** A reviewer on a different model shares fewer blind spots with the author, and some TLAs will want that. It is a cost and preference choice per unit, so it is configuration.

## Repo resolution

### 12. Deterministic rules first; a model only orders the candidates

**Decision.** A request "clearly names" its repo when it gives hints (`--tla`, `--repo`), a slug or URL, `KEY/repo`, or a TLA key in upper case or a TLA name together with a repo name or alias as whole words. Then the task starts without a question. Otherwise the factory ranks candidates (lexical match, then optionally a model ranker) and asks the requester to confirm in one step. A free-text answer that matches nothing produces a fresh list rather than a failure.

**Why.** Starting work in the wrong repository is the expensive mistake, so a model's guess is never enough to start. A rule that either matches or does not is predictable for users.

**Trade-off.** Some requests a person would find obvious still get one confirmation.

## API, auth and tenancy

### 13. One public API; every client is a thin adapter

**Decision.** All clients use the same `/v1` HTTP API. The contract is a set of zod schemas in `packages/core/src/api-contract.ts`; the server validates with them and `@af/client` is typed by them. Questions to the user are generic: a question, options, and optional free text.

**Why.** New clients (Slack, Teams, Antigravity, other agents) should need no server change. A generic question shape means a chat bot can render a repo confirmation and a review escalation with the same code.

### 14. Auth is per-user API tokens behind a port

**Decision.** `AuthProvider` answers one question: who is this request from. The first adapter is bearer tokens, generated by an operator command, shown once, stored as SHA-256 hashes and revocable.

**Why.** Simple and real. Tokens are random 256-bit values, so a fast hash is sufficient. Moving to Okta means adding one adapter that verifies a JWT; routes and clients stay as they are.

### 15. TLA is a first-class concept, and tasks belong to their requester

**Decision.** Repos, members and settings belong to a TLA. A user may submit against a TLA if they are a member, if the TLA allows `any-user`, or if they are an admin. Tasks are visible only to their requester: another user's task id returns 404, the same as an unknown id. Being an admin widens the catalog, not access to other people's tasks.

**Why.** 404 rather than 403 avoids confirming that a task id exists.

### 16. The catalog is a YAML file synced into PostgreSQL

**Decision.** TLAs, repos and members are declared in `config/factory.yaml` and loaded into the database at API start or with `admin sync`. The sync is idempotent. Entries removed from the file are deactivated, never deleted.

**Why.** Adding a TLA is a reviewed change to a file, not code and not a manual database edit. Deactivating keeps old tasks pointing at valid rows.

**Trade-off.** There is no API for editing the catalog. That is deliberate for now: the file is the single source.

### 17. One config layer: environment variables plus one YAML file

**Decision.** `packages/core/src/config.ts` parses the environment with a schema and loads the catalog. No other application code reads `process.env`, and no cloud resource name appears in code. Locally a `.env` file is loaded; variables already set take precedence.

**Why.** Production configuration will come from a separate `gcp-resources` repository. Everything it needs to provide is one list of variables. See [gcp-migration.md](gcp-migration.md).

## Model adapter

### 18. Model calls go through the Vercel AI SDK; provider defaults live in the worker

**Decision.**

- The loop calls `streamText` with `stopWhen`, so long turns stream instead of waiting on one HTTP response. API errors are retried four times and a stream that breaks mid-response twice.
- Depth is set with the SDK's portable `reasoning` option from `AF_MODEL_EFFORT`; each provider maps it to its own control (Anthropic's `effort`, Gemini's thinking level, OpenAI's reasoning effort).
- Tool choice is never forced. The loop steers through the prompt, checks that the finish tool was called, and nudges up to twice if it was not.
- Tools are declared strict. The loop leaves out of each tool's JSON Schema the keywords strict modes reject (numeric and length bounds, patterns; Anthropic refuses the whole request otherwise, and the SDK does not strip them for tools), and the SDK validates every input against the full zod schema, so the bounds still hold. An invalid call, an unknown tool or a tool that throws goes back to the model as an error result.
- Tools run one at a time (`toolCallConcurrency: 1`), because they share one sandbox.
- Model names resolve through `apps/worker/src/models.ts`. Anthropic models get prompt caching (top-level `cache_control`), a 32k output cap and the **server-side refusal fallback** (`fallbacks: "default"`) as defaults there. To turn the fallback off, remove it from `anthropicDefaults` in that file. A test in `apps/worker/test/models.test.ts` checks these fields in the outgoing request.

**Why.** These follow the current provider APIs, and keeping provider defaults in the worker leaves the core free of vendor options. The fallback keeps a task from failing on a false-positive refusal; it means a response can occasionally come from a different model than the one configured. The loop reports the model that actually served each run, and each review round records it.

**Trade-off.** The old loop refused to run tool calls from a response cut off at the output limit. The SDK only runs calls whose input parsed and validated, and a cut-off object cannot parse, so that guard is gone.

## Runtime

### 19. Worker shutdown requeues; crashes are covered by lease expiry

**Decision.** On SIGTERM a worker stops claiming, interrupts its running tasks and puts them back in the queue. A worker that dies without warning stops sending heartbeats; when its lease expires any worker requeues the task and counts an attempt, and after `AF_WORKER_MAX_ATTEMPTS` the task fails. A cancel request reaches a running task at its next heartbeat. Containers left behind by a dead worker are removed by a periodic sweep.

**Why.** Deploys should not cost users their tasks, and no single process should be able to strand one.

### 20. Packages export TypeScript source; services run with tsx

**Decision.** Workspace packages point their `exports` at `src/*.ts`. The API and worker run with `tsx`, in development and in the container image. Only the CLI and the MCP server are bundled (with tsup), because they are distributed to users' machines.

**Why.** No build order to maintain, no stale `dist` directories, and typecheck, tests and runtime all see the same files.

**Trade-off.** Slightly slower service start, and the image carries dev dependencies.

### 21. TypeScript is pinned to 6.0

**Decision.** `typescript` is pinned to `~6.0.3`.

**Why.** typescript-eslint's supported range ends below 6.1, and type-checked lint rules (such as no floating promises) are worth more here than the newest compiler.

### 22. Database tests run against a real PostgreSQL

**Decision.** Store, API, worker and end-to-end tests each create a throwaway database on the server named by `TEST_DATABASE_URL`. They are skipped without it; CI sets `REQUIRE_DB_TESTS` so that a missing database fails the run. The outside systems (model, SCM, sandbox) have test doubles in `@af/core/testing`; the container adapter has its own integration tests against a real runtime.

**Why.** The queue, the leases and LISTEN/NOTIFY are PostgreSQL behaviour. A mock would test the mock.

## Conversations

### 23. A task is a conversation of turns, not a one-shot job

**Decision.** A message sent to a stopped task (`POST /v1/tasks/:id/messages`) is stored as a `user.message` event and requeues the same task, in one transaction. The worker that picks it up starts the next turn. There is no separate "conversation" object: the task id is the conversation id, and its event log is the transcript the requester sees.

**Why.** The first version ended every task at its pull request, so "fix that one thing" meant a new task with no memory, a new branch and a second pull request. Requesters expect to keep talking to the thing that did the work. Reusing the task keeps ownership, visibility, the event stream and resume-on-any-worker exactly as they were.

**Trade-off.** A message is refused (409) while the task waits for an answer, because the answer is what it is waiting for. A message sent while the task is queued or running does not start a turn: it steers the one in progress (decision 28).

### 24. A follow-up builds on the published branch, with the base merged in

**Decision.** For a turn that continues an existing pull request, the workspace is the current base branch with the pull request's branch squash-merged into it (`git merge --squash`, no commit). The change is therefore still "the staged diff against the base", which is what checkpoints, checks, review and publishing already work with. The turn is published as one commit whose first parent is the branch head it started from; when the base had moved, the base commit is the second parent, so the commit is a real merge and the pull request becomes mergeable again. Conflicting files are left with their markers for the author, and the pipeline adds a check that fails while any marker remains.

**Why.** The alternative, giving the sandbox push access and letting the agent run `git merge` and `git push`, would put a write credential inside the sandbox (decision 6). Doing the merge deterministically in the pipeline keeps the credential out and makes the merge repeatable: a worker that resumes the turn redoes the same merge to learn what the turn started from.

**Trade-off.** Each turn is one commit; the agent cannot shape history. The branch is only ever moved fast-forward, so if someone pushes to it while the agent works, the turn fails and the requester sends another message to redo it on the new head.

### 25. The author keeps its conversation; the reviewer still starts fresh

**Decision.** The author's message history (AI SDK messages, stored as `json` so replays are byte-identical and hit the prompt cache) is saved in PostgreSQL (`task_transcripts`) when each run ends and is continued by the next one: across check-fix passes, review rounds and follow-up turns. If it has grown past roughly a hundred thousand tokens, or the model rejects it, the next run starts from a written summary of the task so far instead. The reviewer never gets the author's history (decision 8); on a follow-up it is given the requester's messages and a diff of what the turn changed on top of the published branch.

**Why.** "The same context" is the point of a follow-up: the author should not rediscover the repository or forget why it made a choice. A stored transcript also survives the worker and the sandbox, which a live session would not. The reviewer's value is that it has not been talked into anything, so it stays independent.

**Trade-off.** The transcript can hold tool output from the repository, so it is as sensitive as the checkpoint patch. It is replaced on every run, deleted with the task, and never sent to a client.

### 26. Existing pull requests are updated, never taken over

**Decision.** A task can target an open pull request it did not create (`--pr`, a URL or "PR #12" in the text, or a one-step confirmation when the text only says "the open PR"). The task adds commits to that branch and leaves a comment per turn. It rewrites the description only on pull requests the factory itself opened, never force-pushes, and refuses pull requests from forks and ones already merged or closed.

**Why.** The report that led to this was a requester asking the agent to fix a conflict in an open pull request and getting a third pull request instead. Guessing the target from loose wording would be worse than asking, so a number is taken as given and anything vaguer is confirmed.

**Trade-off.** "The open PR" always costs one confirmation, even when only one is open.

## Harness

### 27. The agent loop is the Vercel AI SDK's, not our own

**Decision.** `runAgent` in `packages/core/src/agent/loop.ts` is a thin layer over the AI SDK's tool loop. The SDK owns provider translation, streaming, retries, reasoning blocks, tool input validation and the step loop. The factory keeps what is specific to it: the finish tool, the turn budget and reminders, sequential tools, progress events, and the four sandbox tools. The model port is now just "a name in, an AI SDK model out" (`ModelRegistry`), and the hand-written Anthropic adapter is gone.

**Why.** The loop and the adapter were the parts of the factory that tracked vendor API changes, and every new vendor meant another adapter. The AI SDK is open source, TypeScript-native, supports every major provider through one interface, and lets tools be our own functions, so the loop still runs in the worker and decisions 4, 5, 6 and 25 hold unchanged.

**Alternatives considered.** Full coding agents (OpenCode, goose, OpenHands, the Claude Agent SDK, and the AI SDK's own experimental `HarnessAgent`) bring their own tools and context management, but they run inside the sandbox, which puts model credentials next to repository code, keep session state there instead of in PostgreSQL, and support a typed finish result unevenly; the Claude Agent SDK is also tied to one vendor. pi (`pi-agent-core`) fits the same way the AI SDK does and was the runner-up; the AI SDK won on maturity and maintenance backing.

**Trade-off.** The factory depends on a fast-moving SDK. Only its stable surface is used, apart from steering (decision 28), the version is pinned to the 7.x line, and the tests drive the real SDK loop through its mock provider, so an upgrade that changes behaviour fails the suite. Transcripts saved by the old loop are in a different format; a task continued after the upgrade starts its author from a summary instead (the existing fallback for transcripts that cannot be continued).

### 28. A message sent while the task works steers the turn in progress

**Decision.** The messages endpoint accepts a message while the task is queued or running. The store saves it as a `user.message` event marked `steer` and leaves the task alone. While the author works, the pipeline looks for new messages every two seconds and hands each one to the agent loop's `AgentInbox`, which adds it to the conversation at the author's next step: after the current model call and tool calls, never in the middle of a tool. The author cannot submit while a message is waiting for it. A message that arrives at any other point (resolving, checks, review) is read in the author's next pass. If the change was on its way to review or publication, that pass is added for it, followed by the checks and a review as usual. A message that lands as the run finishes, after the pipeline last looked, puts the task back in the queue (`requeueForMessages`, ordered against `postMessage` by the task's row lock), and it becomes the next turn. Delivered messages are part of the author's saved conversation, the reviewer is told about them, and the task's event log shows when the author read one.

**Why.** Cancelling and starting again throws away a pass that was nearly right, and waiting for the turn to end means the author keeps working in a direction the requester already knows is wrong. The SDK supports adding user messages at step boundaries (`experimental_createSteering`), so the only new plumbing is ours: the API, the poll and the routing.

**Trade-off.** Steering is the one experimental SDK feature in use. It is confined to `AgentInbox` in `loop.ts`, and the loop tests drive it through the real SDK, so a change to it shows up there. A message is not instant: it waits up to two seconds for the poll, and then for the current tool call to finish. A long check run or review round is not interrupted either: it finishes, and the author's extra pass comes after it. There is no "stop now"; that is still cancel.

## Self-service

### 29. People sign in with GitHub's device flow and connect repositories by installing a GitHub App

**Decision.** With a GitHub App configured, `af login` starts a device sign-in through the API: the person enters a code at github.com and the CLI receives an Agent Factory token. They choose repositories by installing the App. Their repositories are those where the App is installed and they can push, read from GitHub with their own token and re-read whenever the copy is more than ten minutes old. They live in a workspace: a TLA with an owner, visible to that person only, which the catalog file does not manage. The person's GitHub token is stored encrypted and used for that one read. Sign-up is an allow list unless opened, and each person has a cap on tasks in progress. See [production.md](production.md).

**Why.** The catalog file and hand-made tokens do not scale past a team that knows its operator. The device flow needs no web front end and no secret in the CLI, which is what lets the CLI be one file run with `npx`. Installing an App is GitHub's own per-repository consent screen, and the worker already knew how to act as an App (short-lived tokens scoped to one repository and operation), so nothing about how code is read or published changed. Asking GitHub what the person can push to, with their token, is the only check that cannot be fooled by naming someone else's repository on which the App happens to be installed.

**Alternatives considered.** A personal access token pasted by each person: broader than needed, long-lived, and the factory would hold a credential that can do whatever its owner can. The OAuth web flow: needs a hosted callback and a browser session to bind to the terminal. Checking access with the App's own credentials instead of storing a user token: one request per repository per person for organisation installations, where the user token answers in one.

**Trade-off.** The factory now holds user tokens, so it needs `AF_SECRET_KEY` and that key must not change. Access removed on GitHub lasts here until the next sync. When a person's sign-in stops working their workspace is emptied until they sign in again, which is strict but never leaves access nobody can vouch for. Pull requests are authored by the App rather than the person. GitLab is not implemented: the account port and the SCM port each need an adapter.

## Known limitations

- **A turn that changes nothing still publishes a merge commit when the base has moved.** That keeps the pull request up to date (the checks run on it; there is no review round, because the author added nothing), but it means a question sent after the base moved also updates the branch.

- **Container isolation is weaker than a microVM.** With the container adapter, sandboxes are ordinary containers sharing the host kernel. The Fly adapter (`AF_SANDBOX_PROVIDER=fly`, see [fly.md](fly.md)) gives each sandbox a microVM; gVisor on GKE is planned with the move to GCP.
- **No fencing of a worker that lost its lease.** Such a worker is told to stop at its next heartbeat, but the store does not reject a late write from it.
- **Full clones.** Large repositories clone slowly, because the clone credential is deliberately not kept for later fetches.
- **A personal GitHub token cannot request the PR author as reviewer.** With a personal token the requester is the author, so the PR stays unassigned. A GitHub App fixes this.
- **Sandbox network is open by default.** Dependency installs need it. An egress allowlist is a deployment concern and is not implemented here.
- **The `worker-docker` image runs as root.** It talks to the host's container socket, which is root-owned. The `worker` image, used with a remote sandbox provider, needs neither the socket nor root.
- **No spending limits per TLA or per user.** There is a cap on a person's tasks in progress (`AF_USER_MAX_ACTIVE_TASKS`), not on tokens or cost.
- **No web UI.** The CLI and the MCP server are the clients.
- **The catalog has no edit API.** It changes by editing the file and syncing.
