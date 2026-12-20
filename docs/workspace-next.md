# Web workspace handoff

**Next up — PR 6, read and discuss a GitLab merge request.** [Jump to the implementation prompt](#next-pr). PR 5 landed on `main` at `4acb329`. Publication remains off by default. PR numbers describe the delivery sequence. PR 6 covers [milestone 5](workspace-v1.md#5-build-the-gitlab-review-workspace).

| What you want                                                     | What to ask Codex                                                                       |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Start a selected assignment                                       | **Implement the next workspace PR in `docs/workspace-next.md`.**                        |
| Prepare the following prompt after a PR, or adapt the current one | **Write the next workspace PR.** Add any new priorities or constraints to that request. |

## What we are building

A developer should be able to ask a question, discuss a plan, edit, test, inspect the actual diff, publish deliberately and respond to review and CI in the same chat. V1 ends at a reviewable, passing merge request. Approval and merge stay with the host.

| Product outcome                            | Where we stand                                                                            | What would move us forward                                                                                                                                                                                        |
| ------------------------------------------ | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Understand the code                        | Private service-side Pi conversations, repository tools and citations work without a box. | Preserve responsive questions at capacity. Structured plans, attachments and other open items remain in the [checklist](workspace-scope.md#private-chat).                                                         |
| Keep working across sessions               | Edits, checks, recovery and draft history survive a cold restart.                         | Keep history and citations tied to their original bases as the chat advances.                                                                                                                                     |
| Publish deliberately                       | A private draft can be verified, confirmed and reconciled in the same chat.               | Verify [runner readiness](runners.md#publishing-private-drafts) and hosted behavior before enabling a coding pilot.                                                                                               |
| Follow a change to review readiness        | A published chat has a request link. Suggestions cover selected problems on authored MRs. | [PR 6](#next-pr) brings the current GitLab diff, discussions and readiness into a private review. Replies, selected fixes and CI investigation follow separately.                                                 |
| Start a chat without choosing a repository | Planned. A repository is still required today.                                            | Allow general chat first, then attach an authorized project once without changing the task or history. Keep [the empty-catalog exit test](workspace-v1.md#start-a-chat-without-a-repository) when reprioritizing. |

Keep one requester, task ID, URL, transcript and ordered event stream. PostgreSQL owns durable state. The API runs Pi and authorized reads. Isolated, replaceable boxes run project code. A private turn cannot authorize a public action. Preserve the existing web app, shared client, background tasks and integrations.

Use the [implementation plan](workspace-v1.md) for milestones and exit tests, the [scope checklist](workspace-scope.md) for open and deferred capabilities and the [API contract](workspace-api.md) for shipped behavior. This file owns the delivery record and the single current assignment. The order of later work can change.

## What shipped

| Slice              | Implementation                                                                                                                                            | Consequence for the next change                                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| PR 1 · `ecd5dc9`   | [Private conversations in the API](pi-sdk.md#private-chat-in-the-api) with requester-only access, turn leases and replay.                                 | Extend the same task. Preserve independent conversation capacity.                                                                   |
| PR 2 · `9fa0bd9`   | [Repository reads](pi-sdk.md#repository-reads) at an authorized revision with source citations.                                                           | Treat repository content as untrusted. Keep questions free of write permissions.                                                    |
| Web · `b5d7a97`    | [Chat workspace](../apps/web/src/pages/task.tsx) in the existing application.                                                                             | Extend the conversation and Changes panel in place.                                                                                 |
| PR 2.1 · `55d61a3` | [Bounded retrieval and pinned evidence reuse](workspace-v1.md#repository-conversation-performance).                                                       | Keep cached evidence scoped to access and revision.                                                                                 |
| PR 3 · `1888687`   | [On-demand execution](runners.md#private-command-execution) on leased offline copies with durable command receipts.                                       | A command copy can contain incidental writes. Never publish its working tree.                                                       |
| PR 4 · `e8b6631`   | [Persistent drafts](workspace-api.md#private-drafts), draft-aware reads, exact-input check history, interrupted-work recovery, restore, undo and discard. | Bind public actions to the completed revision and content digest. An identical digest after restoration can have a new revision ID. |

**Evidence through PR 4.** The [browser trial](workspace-v1.md#verified-private-drafts) verified GitHub reads, real Podman editing, matching restored file hashes, a failed check and fix, cancellation, recovery and history in one chat. The full run passed 1,212 tests with 94.41% changed-line coverage. These are historical results. Repeat the relevant checks for each change.

**PR 5 · Publish a reviewed draft and recover interrupted writes · Delivered on main · `4acb329`**

The [web dialog](../apps/web/src/components/publication.tsx) and [requester-only API](workspace-api.md#publish-a-private-draft) bind a separate confirmation to the saved revision, public text, candidate commit, heads, policy and fresh [verification and review](../packages/core/src/pipeline/publication.ts). [Database receipts](../packages/db/src/publications.ts) reserve one branch across tasks. The [Git transport](../packages/scm-git/src/publication.ts) rebuilds the reviewed commit independently of any command copy. A successful publication advances the same chat and keeps historical revisions.

Public text is entered explicitly to avoid carrying private context into the request. First publication requires a new source branch. Hosted requests start as drafts. Linked updates add a commit without editing request metadata. Oversized diffs and incomplete checks block publication. An ambiguous send keeps the reservation until read-only reconciliation can prove the result. Only a known missing request can be finished separately. This favors safety when the host cannot establish what happened.

[Browser and conversation trials](workspace-v1.md#verified-publication) cover keyboard and narrow layouts, timing, reconnect after a lost receipt and an actual follow-up edit. [Worker tests](../apps/worker/test/publication.test.ts) exercise real bare git, PostgreSQL, Podman, stale and concurrent claims, remote RPC, provider interruptions and follow-up pushes. [Dialog tests](../apps/web/test/publication.test.tsx) cover confirmation and recovery controls.

**PR 5 verification.** The [focused suite](testing.md#run-the-integrations) passed all 97 tests. `pnpm check` and `pnpm build` passed. `pnpm test:coverage` passed 1,232 tests in 120 files with PostgreSQL, process and Podman integrations enabled. V8 covered 565 of 605 changed executable lines (93.39%) against `e8b6631`, including new source files. Overall line coverage was 93.08%.

**Open constraints.** [Migration 0025](../packages/db/migrations/0025_private_publications.sql) and compatible queue readers are required even when publication is off. Follow [the rollout order](runners.md#publishing-private-drafts). Keep private execution, edits and publication off on process-based deployments. Hosted writes used controlled GitHub and GitLab fixtures. Live hosted publication, live reviewer behavior and Cloud Run are unverified. [Hydrogen 42](hydrogen/42-private-draft-transport.md) covers draft transport. [Hydrogen 43](hydrogen/43-private-publication-routing.md) is ready for comparison against upstream `main`. Company routing and lease checks remain unverified.

## How to keep this current

Before starting an implementation, compare the active brief with the checkout. If the work has already landed, reconcile the record before selecting anything new. If the brief is partial, continue from the remaining acceptance cases. New user decisions take priority over the recorded order.

**At the end of an implementation**

1. Compare the delivered diff and test results with the brief's acceptance cases. Record what changed, where the evidence lives, what differed from the plan and why that matters for the next PR. Distinguish local work, merged code, enabled features and live verification. Use a commit only when it exists. For uncommitted work record the base and relevant paths.
2. Update the delivery record, outstanding constraints and any affected plan, checklist or contract. Check off only verified behavior. Keep enduring decisions and open risks here. Link to detailed measurements and test files.
3. Mark the assignment **delivered**, **partial** or **blocked** in the opening status and under [Next PR](#next-pr). Retire a delivered prompt with a short outcome and links. For partial work retain the unmet cases and safe continuation point. Leave the next assignment unselected until asked. Keep the `Next PR` heading stable.

Use this compact format for each new entry in the delivery record. Include the reason for a change in direction so a later session can reconsider it when circumstances change.

> **PR N · Outcome · Status · Commit or working base**
>
> What a developer can now do. What changed from the brief and why. Links to the implementation and verification. Remaining gaps and their effect on the next decision.

**When asked to write the next workspace PR**

1. Read the current request, applicable instructions and this file. Inspect the branch, working tree including untracked files, recent commits and diff since the recorded baseline. Check the relevant implementation, tests, contracts and deployment constraints. If history changed, reconcile by behavior and files. Preserve unrelated work.
2. Fill any missing closeout from evidence. Correct stale assumptions and record meaningful decisions, including changes in user priorities. If the current brief is still pending, refresh it. If partially delivered, address the remaining gap or explain why a different step now takes priority. Never advance solely because a PR number exists.
3. Pick the next independently verifiable user outcome. Explain why it comes next and what moves later. Replace the section below with **one** ready prompt covering the starting state, user journey, boundaries, affected code, failure cases, acceptance tests, rollout, exclusions and closeout. Update the opening status and baseline. Preserve completed history without keeping multiple active prompts.
4. Check local links and Markdown formatting. Return the link, what changed since the last brief and the short instruction to start. A request to write a prompt authorizes planning and documentation only. Implementation, commits and pushes follow the user's explicit instructions.

## Next PR

**Ready to implement · PR 6 — Read and discuss a GitLab merge request**

### Assignment

Implement [milestone 5](workspace-v1.md#5-build-the-gitlab-review-workspace) in the existing web app. Read the root and nearer `AGENTS.md` files, verify the checkout against `4acb329` and account for intervening changes. Use the [scope checklist](workspace-scope.md#gitlab-review), [conversation contract](workspace-api.md), [repository reads](pi-sdk.md#repository-reads) and [deployment constraints](cloud-run.md).

A developer opens **Reviews**, finds an MR a teammate requested they review, or pastes its GitLab URL. They inspect the current diff, outstanding discussions and checks, then ask “What could break if we merge this change?” The answer cites the inspected revision. They can reload the same URL, resume privately and tell when a new push has made an answer historical. Opening, reading and asking cause zero GitLab writes and start zero boxes.

**Why now.** PR 5 leaves the developer with a link out to the host. The missing step is understanding the change as it exists on GitLab, including work created elsewhere. Correct identity, revision and access checks are prerequisites for replying or acting on selected feedback. This slice can run with private execution and publication disabled. Keep [starting without a repository](workspace-v1.md#start-a-chat-without-a-repository) on the roadmap with its empty-catalog exit test.

### Trace the existing paths

- [Suggestions](../apps/api/src/suggestions.ts) can connect a project and queue work through [`startReviewTask`](../packages/db/src/store.ts). Keep those actions separate. The existing [GitLab reads](../packages/scm-gitlab/src/gitlab.ts) limit authored results and discussion pages, filter out forks and inspect selected failures. A short or empty suggestion list says little about a person's review queue.
- Compare [credential selection](../apps/api/src/main.ts), [project discovery](../apps/api/src/gitlab.ts) and [repository access](../apps/api/src/repositories.ts). Suggestions can use the factory credential and project selection can require push access. A personal read needs its own authorization decision, including when both personal and shared credentials exist.
- Find PR 5 links in [published receipts](../packages/db/src/publications.ts) and [task changes](workspace-api.md#publish-a-private-draft). The legacy review lookup reads different fields. Trace [conversation dispatch](../apps/api/src/conversations.ts), [Pi tools](../packages/core/src/agent/pi/conversation.ts), [routes](../apps/web/src/App.tsx) and [the task page](../apps/web/src/pages/task.tsx) before choosing how to bind a review to a chat.

### Build one read-only journey

1. **Find a review.** Offer separate paginated lists for open MRs authored by the signed-in developer and MRs requesting their review. Include eligible projects without a prior factory task, including read-only access. Deduplicate within each list by configured instance, canonical project ID and MR IID. Preserve both roles where applicable. Show project, IID, title, author, draft state and last update. Avoid fetching details for every row.
2. **Open by link.** Accept a full MR URL for the configured GitLab origin and installation path, including nested groups. Parse on the server, construct API calls from trusted configuration and verify the returned project, IID and canonical URL. Reject lookalike hosts, credentials, ambiguous encodings, traversal, bare numbers and mismatched projects. Never fetch a pasted URL or follow a redirect outside the configured instance. Restore a shareable app route after fresh authorization, including under a path prefix.
3. **Inspect the current change.** Show source, target, author, reviewers, approvals, conflicts, unresolved discussions, current pipeline status, timestamps and a host link. Load the versioned MR diff with file and line navigation. Preserve old and new paths and line anchors. Distinguish outdated or unplaced notes. Surface pagination, collapsed or oversized patches, binary files and unsupported forks honestly. Keep unknown, checking, unavailable and failed states distinct. Never present an earlier head's successful pipeline as current.
4. **Ask privately.** Browsing must leave the catalog and task queue alone. On the first question, open the requester's matching published conversation where safe, or create or resume a requester-only review conversation using the existing service workflow. Support an external same-project MR for a reader without push rights. Resolve access without granting a writable catalog entry. Deduplicate retries and simultaneous tabs. Never adopt a legacy task or another person's chat. Keep the published chat's draft, partial work, target and publication receipts intact. Clearly separate the GitLab diff from unpublished changes.
5. **Ground the answer.** Bind each review question to the verified project, IID, diff version and base, start and head SHAs. Retrieve bounded evidence on the server. Cite inspected files and lines on the correct side of the diff and identify referenced discussions. Treat titles, notes, patches and source as untrusted. Exclude secrets and avoid copying raw provider payloads into logs, events or durable prompts. Enforce read-only tools for review turns server-side, even on edit-enabled installations. Preserve normal private editing in the original coding chat outside review turns.
6. **Stay current.** Refresh on focus, explicit reload and conservative polling while visible. Back off on rate limits. Check access and version before serving cached evidence and before a turn uses it. Discard late responses. If a push, retarget or close races a read or answer, show which revision was inspected, mark stale context and offer a fresh review. Never silently repin an existing draft or combine versions. If access disappears, clear the visible review and prevent cached discussion or review evidence from resurfacing through history, replay, another tab or a later model turn.

### Integration and rollout

Extend the [shared schemas](../packages/core/src/api-contract.ts), [client](../packages/client/src/client.ts), [API](../apps/api/src/app.ts) and existing navigation. Document concrete list, detail, diff, discussion and chat payloads, limits, errors, idempotency and replay. Add an independent default-off capability. Require GitLab enabled and personal authorization. Allow read-only SCM mode. A missing or expired personal identity must never fall back to a service token. Scope caches to account, access and revision. Avoid persisting private review data in the [suggestion cache](../apps/web/src/lib/suggestion-cache.ts).

Keep older clients, GitHub and plain git, background tasks, suggestions, automation, CLI, MCP and Jira working. GitLab-disabled sessions must make zero GitLab calls. If persistence changes, test fresh install and upgrade from migration 0025. Upgrade compatible readers before enabling the capability. Document rollback that preserves private history and keeps review turns read-only. Leave replies, thread changes, fixes, CI logs, reviewer notifications, approval, merge and deployment for later work.

### Prove the outcome

Use a controlled GitLab fixture with two identities, disposable PostgreSQL and scripted Pi. Exercise the real web app against the API. Count provider operations, model calls, task creations and box claims independently of the UI.

| Scenario                 | Required evidence                                                                                                                                                                                                                                                                                        |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discovery and navigation | Paginated authored and requested reviews, duplicate rows, identical IIDs in different projects, a nested self-managed URL, rejected foreign links and a deep-link reload. Browsing creates no task, project selection or model call.                                                                     |
| External MR              | A reader without push access asks two questions and reconnects at full box capacity. One private conversation survives duplicate submissions. Answers cite the exact reviewed version. Malicious notes cannot trigger tools or writes.                                                                   |
| Published MR             | The original requester can return to their PR 5 chat with an unpublished edit intact. A second user reviewing the same MR sees none of that chat, even with shared task visibility.                                                                                                                      |
| Changing evidence        | Race a new head, retarget and closure against pagination, polling and an in-flight turn. Check a stale green pipeline, unavailable approvals, truncated diffs and outdated discussions. No mixed revisions or invented readiness.                                                                        |
| Access and regression    | Revoke access after warming caches, switch users, expire a token with a service token present, disable GitLab and replay events. Verify no cross-user evidence, fallback credentials, automatic project connections, provider mutations or box work. Existing suggestion actions still pass their tests. |

Check light and dark themes, narrow and wide layouts, keyboard navigation, loading, empty, error and reconnect states. Record list, detail, diff and first-answer latency separately, with request counts and fixture sizes. Run focused provider, API, database, Pi and web tests plus `pnpm check`, `pnpm build` and `pnpm test:coverage` per [testing](testing.md). Include database and real sandbox regression coverage and measure at least 85% changed executable lines against the actual starting state.

Update the contract, rollout guidance, environment examples, checklist, user-facing changelog and this handoff. Report fixture results separately from unavailable live GitLab, model and Cloud Run checks. Open a new numbered Hydrogen review only for a specific unresolved company source question. Follow the closeout instructions above and leave the following assignment unselected. Do not change private configuration, disrupt shared services, deploy, commit or push without separate authorization.
