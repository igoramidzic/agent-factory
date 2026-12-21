# Web workspace handoff

**Workspace v1 is on upstream `main`.** [Default chat, discovery, dependency setup and test services](#default-chat-and-repository-discovery) are delivered locally on top of [chat projects and optional repositories](#chat-projects-and-optional-repositories). [Hosted rollout and verification](workspace-v1.md#8-roll-out-and-verify) remain pending. No following assignment has been selected.

| What you want                                                     | What to ask Codex                                                                       |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Start a selected assignment                                       | **Implement the next workspace PR in `docs/workspace-next.md`.**                        |
| Prepare the following prompt after a PR, or adapt the current one | **Write the next workspace PR.** Add any new priorities or constraints to that request. |

## What we are building

A developer should be able to ask a question, discuss a plan, edit, test, inspect the actual diff, publish deliberately and respond to review and CI in the same chat. V1 ends at a reviewable, passing merge request. Approval and merge stay with the host.

| Outcome                             | Where it lives                                                                                                                                                                                                                                        |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Understand, plan and implement      | [Chat](workspace-chat.md) uses one text input for questions and changes. Sessions stay requester-only.                                                                                                                                                |
| Keep working across sessions        | [Changes](workspace-api.md#inspect-changes) restores the saved draft, check history and any interrupted attempt. [Offline setup](workspace-v1.md#dependency-setup-and-sandbox-internet-access) distinguishes preparation failures from test failures. |
| Publish deliberately                | [Verify and confirm](workspace-api.md#publish-a-private-draft) before a push or MR creation. Reconcile interrupted writes.                                                                                                                            |
| Follow a change through review      | [Reviews](workspace-api.md#private-gitlab-reviews) shows the current GitLab diff, readiness, [discussions](workspace-discussions.md) and [CI](workspace-ci.md). Fix selected feedback in the linked chat.                                             |
| Start without choosing a repository | [General chat](workspace-v1.md#start-a-chat-without-a-repository) works with an empty catalog. Organize chats in projects and attach repositories when needed.                                                                                        |

Keep one requester, task ID, URL, transcript and ordered event stream. PostgreSQL owns durable state. The API runs Pi and authorized reads. Isolated, replaceable boxes run project code. A chat message cannot authorize a public action. Preserve existing CLI, MCP and automation clients.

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

**PR 5 constraints at delivery.** [Migration 0025](../packages/db/migrations/0025_private_publications.sql) and compatible queue readers are required even when publication is off. Follow [the rollout order](runners.md#publishing-private-drafts). Keep private execution, edits and publication off on process-based deployments. Hosted writes used controlled GitHub and GitLab fixtures. Live hosted publication, live reviewer behavior and Cloud Run are unverified.

**PR 6 · Read and discuss a GitLab MR · Delivered on `main` · `4cf1d18`**

[Reviews](../apps/web/src/pages/reviews.tsx) lists authored and requested changes and opens verified links on the configured instance. Inspect versioned files, line anchors, discussions, approvals and current checks. Ask privately even with no catalog selection or free box. [Personal GitLab reads](../packages/scm-gitlab/src/reviews.ts) never use the shared credential. New pushes, retargets and closure make earlier answers historical.

The [service](../apps/api/src/reviews.ts) and [turn store](../packages/db/src/reviews.ts) reuse the requester's published conversation where possible. External MRs get a private review-only conversation. Review questions share the task, lease and event sequence while keeping the sensitive part of the transcript behind reauthorized detail reads. This split keeps revoked evidence out of ordinary replay, later coding prompts and cached task lists. The [Pi step](../packages/core/src/agent/pi/review.ts) gets bounded hunk and first-page note excerpts without tools. It cannot edit the coding draft. See [payloads, limits and retries](workspace-api.md#private-gitlab-reviews).

**Verification.** The [focused suite](testing.md#run-the-integrations) passed 158 tests. `pnpm check`, `pnpm build` and `pnpm test:coverage` passed. Both full test runs passed 1,241 tests across 122 files with PostgreSQL, process and Podman integrations. V8 covered 537 of 564 changed executable lines (95.21%) against `c8e008e`, including new files. Overall line coverage was 93.15%. [Browser and API trials](workspace-v1.md#verified-gitlab-reviews) used two fixture accounts and scripted Pi. The browser used the built app on a separate prefixed test server because the development server was already active. No shared service was restarted.

**PR 6 constraints at delivery.** Apply [0026](../packages/db/migrations/0026_private_reviews.sql) and upgrade compatible conversation readers even when Reviews is off. Follow the [rollout and rollback guidance](cloud-run.md#read-only-gitlab-reviews). Fork review, public actions and job logs remain unavailable. The first answer required 24 local provider GETs. Live GitLab, real model quality, Cloud Run and company restrictions remain unverified.

### Workspace v1

**PR 7 · Offline checks · Delivered locally · `5271879`, `c0b62d1`**

The original focused test never ran. A 212 ms restore was followed by 6 min 56 s of registry retries while the UI still showed restoration and the test timeout. [Setup](../packages/core/src/pipeline/private-setup.ts) now runs simple pnpm installs frozen and offline. The [header and command](../apps/web/src/components/command-progress.tsx) show actual phase, step, elapsed time and limit. On a cache miss, the requester and model see **Tests did not run**, a bounded explanation and a recovery step. The saved diff remains available. The [same-draft regression](../apps/worker/test/execution.test.ts) covers a second turn after replacing the image. [Podman measurements](workspace-v1.md#dependency-setup-and-sandbox-internet-access) include metadata and content failures in 330 and 395 ms, one failed test, a passing correction, warm reuse, replacement and a changed lockfile. [Publication verification](../apps/worker/test/publication.test.ts) checks base and candidate independently.

**One chat and GitLab follow-ups · Delivered locally · `0ad3830`, `c0b62d1`**

The scope expanded from PR 7 to the full v1 implementation. The browser now has one chat experience. Choose Ask, Plan or Edit, attach reviewed context and approve a specific plan version in that chat. Older integrations keep their existing contracts. [Browser and API trials](workspace-v1.md#verified-web-chat) cover planning through implementation, reconnect, compaction and operation at capacity.

[Personal replies, resolution and reopening](workspace-discussions.md) are individual actions. [Failed jobs](workspace-ci.md) offer bounded excerpts and cited diagnoses. [Fix in chat](workspace-api.md#fix-in-chat) accepts only selected versions or job IDs and checks access before and after inference. A [combined trial](workspace-v1.md#verified-review-and-ci-loop) ran a real failing Vitest check, restarted the conversation service, saved a passing correction, verified the draft and confirmed twice with one push to an isolated bare Git remote. Simulated GitLab reported success only for the replacement revision.

**Optional package downloads · Delivered locally · `515a39a`**

The expanded scope included the optional [approved mirror](runners.md#optional-approved-pnpm-downloads). The worker fetches only an operator-selected bundle for that repository and lockfile. Tests and project scripts stay offline. Simulated DNS and HTTPS with real Podman verified permitted consumption, rejection of redirects and revocation on a warm worker and at confirmation.

**Verification.** Node 24 passed `pnpm check`, `pnpm build` and `pnpm test:coverage`. Each full run passed 1,308 tests across 131 files with no skipped tests. The [integration suites](testing.md#run-the-integrations) used disposable PostgreSQL, process tests, local Git, real Podman, the prepared pnpm image and an approved bundle fixture. V8 reported 93.32% line coverage, 85.15% branch coverage and 95.63% of changed executable lines (941 of 984 LCOV lines against `4cf1d18`). Vite warned about the main bundle size. The local app was refreshed with the additive migration. A browser check confirmed one composer with Ask, Plan and Edit, with GitLab still disabled in the local profile.

**Rollout.** Apply [0027](../packages/db/migrations/0027_discussion_actions.sql), drain incompatible workers and upgrade all readers before enabling actions. [Feature switches](cloud-run.md#optional-review-actions) default off. The v1 commits reached upstream `main` through `a473236`. No hosted rollout, live GitLab write or production mirror request was made.

### Chat projects and optional repositories

The user prioritized general chat and project folders ahead of the deferred backlog. New chats can start with an empty catalog. A user can select one working repository and up to four read-only sources before sending. The first repository remains the only edit and publication target. [Chat controls](workspace-chat.md#environments-and-repositories) and [API contract](workspace-api.md#projects-and-repository-selection) describe the selection and version checks.

Verification against `a473236` used Node 24, PostgreSQL, local Git, process tests and real Podman with offline pnpm fixtures. The coverage run passed all 1,331 tests across 134 files. V8 measured 93.37% line coverage, 85.44% branch coverage and 96.79% of changed executable lines (453 of 468). The build passed with the existing bundle size warning. At 320 and 1440 pixels, the bundled app with a scripted model handled empty, single and multiple selections, attaching repositories to an existing chat, and project creation, moves, renames and deletion. The local app also loaded the new controls after migration.

**Composer follow-up.** The user asked for a bottom-aligned text box with no activity feed, attachment controls or mode switch. Environment and repository choices appear above the first prompt and disappear after sending. The web app groups history by environment and preserves existing project associations. Older task board links open New chat. Older API turn formats remain compatible.

Apply [migration 0033](../packages/db/migrations/0033_workspace_route.sql) and upgrade conversation readers together. The new controls use the catalog capability. Older clients still submit repository-backed work. See the [test record](workspace-v1.md#start-a-chat-without-a-repository). Hosted rollout and live provider checks remain pending.

### Default chat and repository discovery

**Default environment PRs 1 and 2 · Delivered locally · Uncommitted on `92b1647`**

[New chat](workspace-chat.md#environments-and-repositories) accepts a prompt without a saved environment. The [read-only directory](../apps/api/src/discovery.ts) searches authorized repositories on demand. A turn can inspect up to five. Sources open at their cited commits before and after [selecting a working repository](workspace-api.md#confirming-a-suggested-repository). A confirmed continuation sends the original request into the same chat. Publication keeps its separate confirmation. The default uses the runner's existing [automatic image selection](saved-environments.md#tools-and-dependencies). PR 3 adds public package downloads. PR 4 adds PostgreSQL and Redis.

The [end-to-end test](../apps/worker/test/discovery-edit.test.ts) compared two Git repositories, edited one private draft, ran a test and confirmed a branch push to a disposable local remote. Browser checks with scripted Pi at 360 and 1440 pixels covered the same-chat transition, source previews and reload. Live GitHub discovery and a pinned manifest read passed. GitLab used fixtures. Live model behavior and hosted publication remain unverified.

`pnpm check`, `pnpm build` and `pnpm test:coverage` passed with Node 24. The coverage run included PostgreSQL, process and Podman integrations, with 1,554 tests passed and five optional offline pnpm and mirror tests skipped for missing fixtures. V8 measured 94.06% line coverage and 96.18% of changed executable lines (302 of 314). The build kept its existing bundle size warning.

**Default environment PR 3 · Automatic dependency setup · Delivered locally · Uncommitted on `92b1647`**

Default chats can now [prepare public packages](runners.md#public-dependencies) for the first test or build and for publication checks. The [runner](../apps/worker/src/package-registry.ts) limits requests to public package endpoints and uses the [pinned base](../packages/core/src/pipeline/automatic-dependencies.ts). The download channel closes before project setup and testing. Local Docker and Podman workers enable this by default. Cloud deployments must opt in. New saved environments default to **Public packages**. Existing environments and explicitly configured setup keep their prior behavior. The [Podman regression test](../apps/worker/test/automatic-dependencies.test.ts) exercises installation, disabled install hooks, offline test execution and warm reuse.

Node 24 checks, build and coverage passed. With PostgreSQL, process and Podman integrations, 1,609 tests passed across 163 files. Five optional offline pnpm and mirror tests lacked their separate image and bundle fixtures. V8 measured 94.17% overall line coverage and 98.88% of changed executable lines for this step (354 of 358). Live registry trials passed in fresh offline test copies for npm, pnpm, Python and .NET. A larger pnpm workspace installed successfully and passed its Node tests. Its Vitest suite exceeded the available memory. That run predated automatic services. The worker still does not increase command memory. Hosted operation remains unverified.

**Default environment PR 4 · Automatic test services · Delivered locally · Uncommitted on `e1d85eb`**

The [runner](runners.md#automatic-test-services) detects PostgreSQL and Redis from the pinned base for default chats. Fixed service images keep repository commands, mounts and credentials out of the container runtime. The [command tests](../apps/worker/test/execution.test.ts) cover fresh services on warm copies and failure before launch. The [publication test](../apps/worker/test/publication.test.ts) checks isolated base and draft stores and invalidates confirmation after a policy change. Live Podman trials installed public Node.js, Python and .NET dependencies and ran tests with both services. The Node.js test created a table and wrote a Redis key twice, starting empty on both cold and warm runs. A browser trial with scripted Pi followed the same chat from discovery to a draft, service startup and a passing command, then reloaded its saved result on a narrow screen. Service startup is local by default. Other databases and custom image versions remain unsupported.

Node 24 static checks and the web, CLI, MCP and macOS builds passed. The database and process run passed 1,507 tests with 92.5% line coverage and 41 optional integrations skipped. The coverage run with real Podman integrations passed 1,542 tests. The draft API test timed out and the task summary changed during verification. Both files passed on a serial rerun (18 tests). Five optional offline pnpm and mirror tests lacked separate fixtures. V8 measured 93.86% line coverage overall and 98.68% on the changed test service lines (224 of 227). Docker and hosted deployments remain unverified.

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

**PR 7 delivered.** The [default chat, discovery, automatic dependency and test service follow-up](#default-chat-and-repository-discovery) is delivered locally. See the [offline check results](workspace-v1.md#dependency-setup-and-sandbox-internet-access) and [v1 delivery record](#workspace-v1). The scope was expanded to complete v1 implementation in this checkout. [Target rollout](workspace-v1.md#8-roll-out-and-verify) remains unverified. No following PR has been selected.
