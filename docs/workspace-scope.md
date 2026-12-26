# Web workspace feature checklist

The [implementation plan](workspace-v1.md) explains how to build and verify this workspace. This inventory records 128 ideas from the Factory research and Agent Factory design work. Each title links to a related Factory or GitLab reference, or to our own design. The descriptions explain how the idea would fit Agent Factory. Some combine features from multiple products.

| Decision                          | Count | How to use it                                                                                                   |
| --------------------------------- | ----: | --------------------------------------------------------------------------------------------------------------- |
| [V1](#v1-checklist)               |    36 | Check an item when the behavior is verified in the web workspace. Existing building blocks alone leave it open. |
| [Consider later](#consider-later) |    41 | Revisit after pilot feedback. Move an accepted item into the plan with an exit test.                            |
| [Out of scope](#out-of-scope)     |    51 | Keep for reference. No implementation is planned.                                                               |

## V1 checklist

The checkmarks record local implementation and verification, including real PostgreSQL, Git and Podman with scripted model and GitLab fixtures. The [target rollout](workspace-v1.md#8-roll-out-and-verify) remains separate. [Provider defaults](workspace-v1.md#one-codebase-two-provider-defaults) determine availability. Chat remains usable with GitLab disabled.

### Foundations

[Steps 0–1](workspace-v1.md#0-establish-deployment-and-compatibility-constraints) · 6 capabilities · [Access, retention and deployment constraints](workspace-v1.md#0-establish-deployment-and-compatibility-constraints)

- [x] **[Action permissions](https://docs.factory.com/autonomy-and-safety/permission-rules)** — Separate reading, editing, executing and publishing. Confirm external writes and enforce team policy server-side.
- [x] **[Isolated execution](https://docs.factory.com/autonomy-and-safety/sandbox)** — Constrain file and network access. [Verified on Podman](../apps/worker/test/execution.test.ts) with offline setup, a clean copy per command and no host credentials or mounts. Process runners cannot enable private execution.
  - [x] [Sandbox internet access](workspace-v1.md#dependency-setup-and-sandbox-internet-access) — Keep checks offline. Operators can approve exact dependency bundles for the worker to fetch from a mirror.
- [x] **[Secret protection](https://docs.factory.com/autonomy-and-safety/droid-shield)** — Scan outgoing changes for credentials. Extend protection to CI excerpts before sending them to a model.
- [x] **[Sign-in and roles](https://docs.factory.com/enterprise/identity-and-access)** — Reuse existing identity and team membership. Recheck authorization on every project action.
- [x] **[Action history](https://docs.factory.com/enterprise/audit-log)** — Record the actor, target, authorized action, revision and result for [private draft publication](workspace-api.md#recovery-and-replay).
- [x] **[Session data policy](https://docs.factory.com/enterprise/droid-session-data)** — Define who can see private discussions, how long they persist and how deletion works. Exclude raw CI logs.

### Chat

[Steps 1–2](workspace-v1.md#1-make-private-workspace-turns-a-first-class-execution-path) · 11 capabilities · [Verified web chat](workspace-v1.md#verified-web-chat)

- [x] **[Web workspace](https://docs.factory.com/factory-app/overview)** — Make the existing browser app the place to code, review and follow builds.
- [x] **[A chat that outlives the job](https://docs.factory.com/api-reference/sessions)** — Keep a timeline across questions, edits, tests and follow-ups. Reuse task messages and events. A finished run should leave the composer open.
- [x] **[Project and session switcher](https://docs.factory.com/factory-app/overview)** — Create personal projects in the sidebar and choose one before sending. Group remaining chats by repository and show which need an answer.
- [x] **[Start without a repository](workspace-v1.md#start-a-chat-without-a-repository)** — Ask a general question, or include a working repository and optional read-only sources at creation.
- [x] **[Ask without changing code](https://docs.factory.com/autonomy-and-safety/specification-mode)** — Let “where is auth handled?” end in an answer. The [at-capacity API test](../apps/api/test/repository-chat.test.ts) and [browser smoke test](workspace-v1.md#verified-read-only-slice) cover read-only answers and follow-ups. [Performance trials](workspace-v1.md#repository-conversation-performance) measure reuse of authorized, revision-pinned evidence across questions.
- [x] **[Plan before editing](https://docs.factory.com/autonomy-and-safety/specification-mode)** — Explore the repository, clarify the goal and revise a plan before approving implementation.
- [x] **[Steer, stop and resume](https://docs.factory.com/api-reference/sessions)** — Reuse live steering, clarification and cancellation. Keep the conversation after stopping a run.
- [x] **[Live activity and results](https://docs.factory.com/droid-cli/settings)** — Show what is running, expandable tool output, test failures and the final answer. [Private commands](workspace-v1.md#verified-private-execution) stream and replay in the same chat.
- [x] **[Long conversation memory](https://docs.factory.com/api-reference/sessions)** — Summarize older turns while preserving decisions and recent evidence. Reuse Pi compaction.
- [x] **[Context for a turn](workspace-chat.md#attaching-context)** — Attach documents, text and images in chat. API clients can also provide source lines, an excerpt or a screenshot.
- [x] **[Repository instructions](https://docs.factory.com/harness/agents-md)** — Chat reads root and ancestor `AGENTS.md` files at the pinned commit. [Tests](../packages/core/test/repository.test.ts) verify that guidance is untrusted and grants no additional tools.

### Editing and publishing

[Steps 3–4](workspace-v1.md#3-edit-test-and-keep-a-draft-across-turns) · 6 capabilities · [Draft recovery](workspace-v1.md#verified-private-drafts) · [Publication trial](workspace-v1.md#verified-publication)

- [x] **[Edit and test in chat](https://docs.factory.com/autonomy-and-safety/specification-mode)** — Ask for a change, run a focused test and ask for another edit. Reuse Pi and existing verification.
- [x] **[Changes beside chat](https://docs.factory.com/factory-app/overview)** — Inspect the accumulated diff alongside the conversation before publishing.
- [x] **[Cold resume with unpublished edits](workspace-v1.md)** — Restore the base commit, draft patch, conversation and test summary on a fresh runner. Detect a moved branch before applying edits.
- [x] **[Warm follow-ups](workspace-v1.md)** — Reuse the existing short runner window for speed. Never rely on it for saved work.
- [x] **[Explicit publish action](workspace-v1.md)** — Preview the destination, diff and public text. Require confirmation for each push or request update.
- [x] **[One writer per branch](workspace-v1.md)** — Serialize publication to the same branch and reject stale heads. Allow independent private drafts.

### GitLab review

[Steps 5–6](workspace-v1.md#5-build-the-gitlab-review-workspace) · 9 capabilities

[Review trials](workspace-v1.md#verified-gitlab-reviews), [personal actions](workspace-discussions.md) and [selected fixes](workspace-v1.md#verified-review-and-ci-loop) cover authorization, writes and stale selections against a simulated self-managed installation. Permission behavior on the target version is unverified.

- [x] **[Personal GitLab access](https://docs.factory.com/enterprise/self-managed-scm)** — Use the signed-in developer’s actual project access. Verify self-managed instance support and permitted writes. The [fixture](../apps/api/test/discussions.test.ts) covers project roles and access denial. The target installation still needs rollout verification.
- [x] **[My merge requests and reviews](https://docs.factory.com/factory-app/code-review)** — Include authored merge requests and requests for review, even for changes started outside Agent Factory.
- [x] **[Open an existing MR by link](https://docs.factory.com/factory-app/code-review)** — Paste a merge request URL and discuss its current diff, even when no agent created it.
- [x] **[Merge readiness](https://docs.factory.com/workstreams/pull-requests)** — Show latest revision, conflicts, reviewers, checks and open discussions together.
- [x] **[Chat about a review](https://docs.factory.com/factory-app/code-review)** — Ask why a line changed or what could break, using the current MR diff as context.
- [x] **[Read and reply inline](https://docs.factory.com/automations/code-review-ci)** — Extend the existing thread reader. Draft, edit and send a reply as yourself beside the relevant line.
- [x] **[Resolve and reopen threads](https://docs.gitlab.com/api/discussions/)** — After verifying a fix, change the thread state in GitLab and reflect the result locally.
- [x] **[Fix selected feedback](https://docs.factory.com/workstreams/pull-requests)** — Reuse suggestion selection to send only the chosen comments to the owning chat. Show the resulting patch.
- [x] **[Refresh after external changes](https://docs.gitlab.com/api/merge_requests/)** — Reconcile GitLab state on reopen and before writes. Reject a stale action when someone else pushed.

### GitLab CI

[Step 7](workspace-v1.md#7-bring-failing-builds-into-chat) · 4 capabilities · [Job evidence](workspace-ci.md) · [Verified loop](workspace-v1.md#verified-review-and-ci-loop)

- [x] **[Pipeline status on the MR](https://docs.factory.com/workstreams/pull-requests)** — Show running, passed and failed checks for the current commit. Distinguish local tests from remote CI.
- [x] **[Failed job logs](https://docs.gitlab.com/api/jobs/)** — Show the failing stage, job and relevant redacted trace lines without a GitLab tab.
- [x] **[Explain this failure](https://docs.gitlab.com/api/jobs/)** — Give chat the failing job excerpt and exact commit. Require evidence for the diagnosis and flag uncertainty.
- [x] **[Fix and verify on demand](https://docs.factory.com/workstreams/pull-requests)** — Send a failed check back to the same chat. Test a fix, publish on approval and track the replacement pipeline.

## Consider later

Revisit [queueing, search, forks and conflict assistance](workspace-v1.md#web-enhancements-to-reconsider-after-the-first-pilot) first. Preserve existing behavior where an item extends a feature already in use.

### Coding conversations

- **[Queue the next instruction](https://docs.factory.com/changelog/release-notes)** — Queue a separate turn to run later while keeping live steering available for the current turn.
- **[Fork a conversation](https://docs.factory.com/droid-cli/cli-reference)** — Try a competing approach from a copy without changing the original discussion.
- **[Search old conversations](https://docs.factory.com/api-reference/sessions)** — Find a prior investigation by a phrase inside the session.
- **[Completion alerts](https://docs.factory.com/droid-cli/settings)** — Keep existing browser notifications useful when switching between chats.

### Code and workspace

- **[Line feedback to the agent](https://docs.factory.com/factory-app/overview)** — Select a changed line and request a revision privately before posting anything to GitLab.
- **[Interactive shell](workspace-v1.md)** — Let the developer run commands in the checkout. This needs a live connection and a clear boundary for credentials.
- **[Live app preview](https://docs.factory.com/factory-app/overview)** — Run the changed website beside the conversation and inspect the result.
- **[Keyboard navigation](https://docs.factory.com/factory-app/keyboard-shortcuts)** — Extend the command palette to jump among chats, changes and reviews.

### GitLab inbox and review

- **[Saved searches](https://docs.factory.com/factory-app/code-review)** — Save common inbox filters and expose only supported GitLab search options.
- **[Start a new discussion](https://docs.gitlab.com/api/discussions/)** — Leave a new review comment anchored to the correct version of the diff.
- **[Resolve merge conflicts](https://docs.factory.com/workstreams/pull-requests)** — Show the proposed resolution before pushing.
- **[Approve or withdraw approval](https://docs.gitlab.com/api/merge_request_approvals/)** — Record the reviewer’s own decision under GitLab’s current project rules.
- **[Merge from the review](https://docs.factory.com/factory-app/code-review)** — Complete an eligible MR after explicit confirmation and a fresh revision check.

### Builds and failures

- **[Retry or cancel a job](https://docs.gitlab.com/api/jobs/)** — Let a developer retry a flaky job or stop obsolete work without asking an agent to edit code.
- **[Continuous auto-fix](https://docs.factory.com/workstreams/pull-requests)** — Let check failures, comments or conflicts wake an agent. Cap attempts and keep this opt-in per MR.
- **[Filter bot and optional checks](https://docs.factory.com/workstreams/pull-requests)** — Avoid spending turns on noisy automated comments or nonblocking checks.

### Execution and continuity

- **[Parallel worktrees](https://docs.factory.com/factory-app/worktrees)** — Give independent chats separate directories and branches so simultaneous experiments stay apart.
- **[Reusable environments](https://docs.factory.com/opencompute/overview)** — Define dependencies, setup and credentials once for fresh sandboxes. Keep using existing runner images initially.
- **[Signed agent commits](https://docs.factory.com/droid-computers/commit-signing)** — Give automated commits verifiable provenance where repository rules require it.

### Agents and teamwork

- **[Specialist subagents](https://docs.factory.com/harness/subagents)** — Delegate narrow investigations to separate contexts and bring back conclusions. Keep the current independent reviewer.
- **[Task list inside a chat](https://docs.factory.com/workstreams/tasks)** — Show deliverables, status and outstanding questions inside a conversation.

### Clients and developer tools

- **[Interactive CLI](https://docs.factory.com/droid-cli/overview)** — Extend the existing command-line client into a full terminal conversation sharing web history.
- **[Editor integrations](https://docs.factory.com/ide-integrations)** — Bring selected code, open files and diagnostics from editors such as VS Code or JetBrains.
- **[Droid Exec](https://docs.factory.com/droid-exec/overview)** — Run a prompt non-interactively from a script or pipeline and return structured output.
- **[Sessions API](https://docs.factory.com/api-reference/sessions)** — Expose session creation, search, messages and interrupts to other clients. Build on existing task routes.

### Models, tools and integrations

- **[Mid-chat model switching](https://docs.factory.com/droid-cli/settings)** — Retain the existing model and effort picker in v1. Revisit changing models partway through a session.
- **[Skills](https://docs.factory.com/harness/skills)** — Package repeatable workflows such as investigating a failed build with repo-specific instructions. People can write [their own skills](workspace-chat.md#skills). The agent also uses them by itself. Shared ones remain.
- **[Custom slash commands](https://docs.factory.com/harness/custom-slash-commands)** — Turn common prompts into short commands with arguments.
- **[Hooks](https://docs.factory.com/harness/hooks)** — Run predictable checks before or after agent actions.
- **[MCP tool access](https://docs.factory.com/harness/mcp)** — Let the agent call external tools through a standard protocol. Separate this from serving Agent Factory to other clients.
- **[Managed connectors](https://docs.factory.com/factory-app/overview)** — Authorize business tools centrally so sessions can look up context from connected services.
- **[Jira delegation](https://docs.factory.com/delegations/jira)** — Start work from an issue and return results there. Verify production integration separately from the demo.

### Automated engineering services

- **[Schedules and webhooks](https://docs.factory.com/automations/overview)** — Start repeatable work on a timer or an incoming event.
- **[On-demand code review](https://docs.factory.com/automations/code-review)** — Request an independent critique of a commit, branch or draft before publishing.
- **[Automatic MR review](https://docs.factory.com/automations/code-review-ci)** — Run reviews in GitLab CI for changes by any author. This extends beyond reviewing agent-generated code.
- **[Review commands](https://docs.factory.com/automations/code-review-commands)** — Request another pass or ask the reviewer to fix a finding from a comment.
- **[Automated QA](https://docs.factory.com/automations/automated-qa)** — Exercise a real user flow and attach evidence to the change.

### Safety and administration

- **[Autonomy presets](https://docs.factory.com/autonomy-and-safety/auto-run)** — Offer different approval levels while keeping mandatory restrictions in force.
- **[Usage limits](https://docs.factory.com/enterprise/shared-usage-limits)** — Set shared budgets so unattended runs cannot spend indefinitely.

### Measurement and commercial offering

- **[Operational telemetry](https://docs.factory.com/enterprise/telemetry)** — Export metrics to an external monitoring service. Measure baseline latency and reliability during v1.
- **[Cost by session or MR](https://docs.factory.com/api-reference/analytics)** — Connect model and tool usage to a specific engineering outcome.

## Out of scope

The browser is the only new client. Existing Boxes remain the execution layer. This inventory keeps product references available for future planning.

### Code and workspace · excluded

- **[Design mode](https://docs.factory.com/factory-app/overview)** — Point at a rendered UI element to tell the agent what to change.
- **[Document previews](https://docs.factory.com/factory-app/overview)** — Review generated PDFs, slides and spreadsheets beside the conversation.
- **[Image generation](https://docs.factory.com/droid-cli/image-generation)** — Create and edit visual assets from a coding session.

### GitLab inbox and review · excluded

- **[GitLab auto-merge](https://docs.factory.com/changelog/release-notes)** — Allow GitLab to merge later when its required conditions pass.
- **[Guided walkthrough](https://docs.factory.com/automations/code-walkthroughs)** — Explain a large change in reading order and link each section to the relevant lines.

### Execution and continuity · excluded

- **[Droid Computers](https://docs.factory.com/droid-computers/overview)** — A persistent cloud machine keeps installed packages, files and services between sessions. Useful for long-lived dev servers.
- **[Remote Control](https://docs.factory.com/remote-control)** — Connect to a developer-owned machine from the browser to use local tools and unpushed code.
- **[OpenCompute](https://docs.factory.com/opencompute/overview)** — Provision disposable sandboxes inside company infrastructure through a dedicated orchestrator.

### Agents and teamwork · excluded

- **[Workstreams](https://docs.factory.com/workstreams/overview)** — A coordinator maintains a long-running goal across multiple agents, repositories and merge requests.
- **[Steer individual workers](https://docs.factory.com/workstreams/steer)** — Inspect and intervene in one delegated agent without interrupting the others.
- **[Shared workstream folder](https://docs.factory.com/workstreams/shared-folder)** — Keep plans, findings and artifacts available to workers on different machines.
- **[Multi-MR dashboard](https://docs.factory.com/workstreams/pull-requests)** — Track every branch and review owned by a coordinated project.
- **[Recurring workstream tasks](https://docs.factory.com/workstreams/automations)** — Run scheduled checks and feed results back to the coordinator.
- **[Autoresearch](https://docs.factory.com/workstreams/templates/autoresearch)** — Test hypotheses against a measurable baseline until a goal or budget is hit.
- **[Vulnerability remediation fleet](https://docs.factory.com/workstreams/templates/cve-remediation)** — Turn scanner findings into parallel fixes and reviewable changes.
- **[Multiplayer sessions](https://docs.factory.com/factory-app/multiplayer-sessions)** — Several teammates steer one live chat using a shared agent identity.
- **[Missions](https://docs.factory.com/missions/overview)** — Coordinate work against a sequence of milestones. Keep this as a historical product reference.

### Clients and developer tools · excluded

- **[Native desktop client](https://docs.factory.com/factory-app/overview)** — Skip a separate desktop distribution. Build the coding workflow in the web app.
- **[Mobile review](https://docs.factory.com/factory-app/overview)** — Check output and respond to work away from the workstation.
- **[Python and TypeScript SDKs](https://docs.factory.com/sdk)** — Let internal developers embed an agent in their own software.
- **[OpenAI-compatible proxy](https://docs.factory.com/sdk/openai-compatible-proxy)** — Expose the agent through a familiar chat API for compatible clients.
- **[Configuration sync](https://docs.factory.com/factory-app/publish-pull-configurations)** — Move personal instructions and skills between computers.

### Models, tools and integrations · excluded

- **[Factory Router](https://docs.factory.com/model-independence/factory-router)** — Automatically pick models per task to balance quality, cost and latency.
- **[Bring your own provider](https://docs.factory.com/model-independence/byok)** — Connect custom endpoints or keys beyond the company-approved defaults.
- **[Linked Anthropic billing](https://docs.factory.com/model-independence/anthropic-linked-billing)** — Charge supported model use to a connected provider account.
- **[Plugins](https://docs.factory.com/harness/plugins)** — Distribute related tools, skills and hooks together.
- **[Internal marketplace](https://docs.factory.com/enterprise/internal-plugin-marketplaces)** — Let teams discover approved extensions through a private catalog.
- **[Output styles](https://docs.factory.com/droid-cli/output-styles)** — Give answers a consistent format for different audiences.
- **[Linear delegation](https://docs.factory.com/delegations/linear)** — Assign an issue to an agent directly from Linear.
- **[Slack delegation](https://docs.factory.com/delegations/slack)** — Hand a thread to a coding agent and follow the outcome in Slack.
- **[Microsoft Teams delegation](https://docs.factory.com/delegations/microsoft-teams)** — Start work in a Teams conversation.
- **[Google Chat delegation](https://docs.factory.com/delegations/google-chat)** — Request a task from Google Chat.

### Automated engineering services · excluded

- **[Issue triage](https://docs.factory.com/automations/triage)** — Classify incoming work, find duplicates and route it to an owner.
- **[Security review](https://docs.factory.com/automations/security-review)** — Inspect changes or an entire codebase for security risks and dependency issues.
- **[Droid Control](https://docs.factory.com/automations/droid-control)** — Operate browsers, terminals or desktop apps and record demonstrations.
- **[Incident response](https://docs.factory.com/automations/incident-response)** — Start an investigation from a production alert and report back in the incident thread.
- **[AutoWiki](https://docs.factory.com/automations/wiki/overview)** — Generate navigable repository documentation and refresh it as code changes.
- **[Maintenance recipes](https://docs.factory.com/droid-exec/recipes/daily-docs-tests)** — Schedule documentation and test upkeep or automate small cleanup tasks.

### Safety and administration · excluded

- **[Agent Profiles](https://docs.factory.com/enterprise/agent-profiles)** — Give shared agents their own configuration, credentials and working identity.
- **[Dedicated agent accounts](https://docs.factory.com/enterprise/droid-identity)** — Disable or audit agent access separately from an employee’s personal account.
- **[SCIM provisioning](https://docs.factory.com/enterprise/identity-and-access)** — Sync users and groups automatically from the identity directory.
- **[Hierarchical policies](https://docs.factory.com/enterprise/hierarchical-settings-and-org-control)** — Inherit company defaults while restricting what teams or individuals can override.
- **[Managed or private deployment](https://docs.factory.com/enterprise/network-and-deployment)** — Choose who operates the platform and where its services run.
- **[Air-gapped installation](https://docs.factory.com/enterprise/airgapped-deployment)** — Support operation in a disconnected network.

### Measurement and commercial offering · excluded

- **[Agent Readiness](https://docs.factory.com/agent-readiness/overview)** — Score how easy it is for an agent to work in a repository and surface missing setup or tests.
- **[Agent Effectiveness](https://docs.factory.com/agent-effectiveness/overview)** — Relate agent activity and spend to delivered work. Treat attribution as an estimate.
- **[Enterprise admin console](https://docs.factory.com/enterprise/enterprise-admin-console)** — Centralize organization settings, user management and usage reporting.
- **[Onboarding personas](https://docs.factory.com/enterprise/personas)** — Suggest tools and connectors based on job role.
- **[Individual subscriptions](https://docs.factory.com/pricing/individuals)** — Offer individual subscription tiers and usage allowances.
- **[Organization plans](https://docs.factory.com/pricing/organizations)** — Package shared usage, governance and support for organizations.
- **[Support channels](https://docs.factory.com/support)** — Define escalation paths for account and technical problems if operating a wider service.
