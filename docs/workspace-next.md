# Web workspace handoff

**PR 6 delivered on `main`.** [Read and discuss a GitLab merge request](#next-pr) covers [milestone 5](workspace-v1.md#5-build-the-gitlab-review-workspace). Reviews and publication remain off by default. No following PR has been selected.

| What you want                                                     | What to ask Codex                                                                       |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Start a selected assignment                                       | **Implement the next workspace PR in `docs/workspace-next.md`.**                        |
| Prepare the following prompt after a PR, or adapt the current one | **Write the next workspace PR.** Add any new priorities or constraints to that request. |

## What we are building

A developer should be able to ask a question, discuss a plan, edit, test, inspect the actual diff, publish deliberately and respond to review and CI in the same chat. V1 ends at a reviewable, passing merge request. Approval and merge stay with the host.

| Product outcome                            | Where we stand                                                                                                                | What would move us forward                                                                                                                                                                                        |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Understand the code                        | Private service-side Pi conversations, repository tools and citations work without a box.                                     | Preserve responsive questions at capacity. Structured plans, attachments and other open items remain in the [checklist](workspace-scope.md#private-chat).                                                         |
| Keep working across sessions               | Edits, checks, recovery and draft history survive a cold restart.                                                             | Keep history and citations tied to their original bases as the chat advances.                                                                                                                                     |
| Publish deliberately                       | A private draft can be verified, confirmed and reconciled in the same chat.                                                   | Verify [runner readiness](runners.md#publishing-private-drafts) and hosted behavior before enabling a coding pilot.                                                                                               |
| Follow a change to review readiness        | [Reviews](workspace-api.md#private-gitlab-reviews) shows the current GitLab diff, readiness, discussions and private answers. | Replies, selected fixes and CI investigation remain open. Verify personal access and response times against the deployment before enabling Reviews.                                                               |
| Start a chat without choosing a repository | Planned. A repository is still required today.                                                                                | Allow general chat first, then attach an authorized project once without changing the task or history. Keep [the empty-catalog exit test](workspace-v1.md#start-a-chat-without-a-repository) when reprioritizing. |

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

**PR 6 · Read and discuss a GitLab MR · Delivered on `main` · Based on `c8e008e`**

[Reviews](../apps/web/src/pages/reviews.tsx) lists authored and requested changes and opens verified links on the configured instance. Inspect versioned files, line anchors, discussions, approvals and current checks. Ask privately even with no catalog selection or free box. [Personal GitLab reads](../packages/scm-gitlab/src/reviews.ts) never use the shared credential. New pushes, retargets and closure make earlier answers historical.

The [service](../apps/api/src/reviews.ts) and [turn store](../packages/db/src/reviews.ts) reuse the requester's published conversation where possible. External MRs get a private review-only conversation. Review questions share the task, lease and event sequence while keeping the sensitive part of the transcript behind reauthorized detail reads. This split keeps revoked evidence out of ordinary replay, later coding prompts and cached task lists. The [Pi step](../packages/core/src/agent/pi/review.ts) gets bounded hunk and first-page note excerpts without tools. It cannot edit the coding draft. See [payloads, limits and retries](workspace-api.md#private-gitlab-reviews).

**Verification.** The [focused suite](testing.md#run-the-integrations) passed 158 tests. `pnpm check`, `pnpm build` and `pnpm test:coverage` passed. Both full test runs passed 1,241 tests across 122 files with PostgreSQL, process and Podman integrations. V8 covered 537 of 564 changed executable lines (95.21%) against `c8e008e`, including new files. Overall line coverage was 93.15%. [Browser and API trials](workspace-v1.md#verified-gitlab-reviews) used two fixture accounts and scripted Pi. The browser used the built app on a separate prefixed test server because the development server was already active. No shared service was restarted.

**Open constraints.** Apply [0026](../packages/db/migrations/0026_private_reviews.sql) and upgrade compatible conversation readers even when Reviews is off. Follow the [rollout and rollback guidance](cloud-run.md#read-only-gitlab-reviews). Fork review, public actions and job logs remain unavailable. The first answer required 24 local provider GETs. Live GitLab, real model quality, Cloud Run and company restrictions remain unverified. [Hydrogen 44](hydrogen/44-personal-review-scope.md) asks whether private project restrictions also apply outside catalog selection. The review is ready for comparison with upstream `main`.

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

**Delivered on `main` · PR 6 — Read and discuss a GitLab merge request**

The [read-only journey](workspace-v1.md#verified-gitlab-reviews) and [API contract](workspace-api.md#private-gitlab-reviews) are implemented. Reviews remains off by default. See the [rollout guidance](cloud-run.md#read-only-gitlab-reviews) before enabling it. The following assignment is unselected pending a planning request.
