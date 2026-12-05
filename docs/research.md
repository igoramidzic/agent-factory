# Research: background coding agents, and what we should build

_Compiled 2026-12-05 from company engineering posts and vendor documentation. Numbers are
self-reported by each source. Items marked **[unverified]** could not be confirmed against a
primary source._

## 1. What we are building

An internal service where an engineer in any TLA hands a coding task to an agent, the agent
makes the change in a throwaway sandbox, a second agent attacks the result, and a pull request
comes out the other end. The closest public reference is Stripe's Minions.

## 2. In-house systems

| System           | Triggers                                                 | Sandbox                                                                       | Harness                     | Verification                                                                             | Review and PR                                                     |
| ---------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Stripe Minions   | Slack (most common), CLI, web, buttons in internal tools | Pre-warmed EC2 "devbox", same type humans use, no prod access, no open egress | Fork of Block's goose       | Local lint in under 5 s before push; CI capped at **two rounds**, then back to the human | Minion opens PR from a template; requesting engineer reviews      |
| Ramp Inspect     | Slack, web app, Chrome extension                         | Modal VM per session, images rebuilt every 30 min and snapshotted             | OpenCode                    | Runs tests, visual checks; no stated cap                                                 | API opens PR with the **user's** token, so the user is the author |
| Shopify River    | `@river` in public Slack channels only                   | Disposable sandbox, harness runs **outside** it, credentials proxy            | Custom platform ("Aquifer") | Not described                                                                            | PRs co-authored by River; session is a Postgres append-only log   |
| Spotify Honk     | Slack, GitHub, fleet-wide migrations                     | Containerised jobs                                                            | Claude Code                 | Verifiers as one tool, enforced by a stop hook; no PR if they fail                       | Push and PR done by surrounding infrastructure, not the agent     |
| Checkout.com HAL | Labelled ticket, schedule, PR activity                   | Not described                                                                 | Not described               | Not described                                                                            | Separate fresh-context review persona before the PR opens         |

Scale claims: Stripe 1,300+ merged agent PRs per week; Ramp about 30% of merged PRs; Shopify
about one in eight merged PRs over 30 days; Spotify 1,500+ merged PRs.

Recurring patterns:

1. **Isolation replaces permission prompts.** A disposable, restricted machine lets the agent
   run unattended with full permissions inside it.
2. **Deterministic scaffolding around the agent loop.** Stripe calls these "blueprints": a
   state machine that mixes code steps (run linters, push, open PR) with agent steps
   (implement, fix failures). Shopify's Roast and Spotify's pipeline do the same. It saves
   tokens and removes whole classes of error.
3. **Verify early and bound the retries.** Fast local checks before anything expensive, and a
   hard cap on fix attempts. Stripe's reason for the cap is cost and diminishing returns.
4. **A human reviews every PR.** None of these systems auto-merges in general.
5. **State lives server-side.** Shopify stores each session as an append-only event log in
   Postgres, with both harness and sandbox disposable.

Genuine differences: one-shot (Stripe, Spotify) versus conversational (Ramp, Shopify); narrow
tool sets (Spotify) versus everything an engineer has (Ramp); and who is recorded as PR author.

## 3. Commercial products

| Product                     | Sandbox                           | SCM credential handling                                                   | Default egress                           | Review                                                     |
| --------------------------- | --------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------- |
| GitHub Copilot coding agent | GitHub Actions runner, 59 min cap | Agent cannot `git push`; may only write one `copilot/` branch             | Firewall on, allowlist                   | Draft PR; Copilot cannot approve; requester cannot approve |
| Claude Code on the web      | Anthropic-managed VM per session  | Token never enters the VM; a proxy swaps a placeholder for the real token | Limited (package registries) via a proxy | Separate multi-agent review, comments only                 |
| OpenAI Codex cloud          | Container per task                | Secrets removed before the agent phase                                    | **Off** during the agent phase           | Review flags only P0/P1 issues                             |
| Devin                       | Isolated machine per session      | GitHub App with broad write; isolation not documented                     | Open                                     | Devin Review; auto-approve is opt-in beta                  |
| Cursor cloud agents         | Firecracker microVM               | Not documented                                                            | On, restrictable                         | Bugbot                                                     |
| Google Jules                | Short-lived VM                    | Not documented                                                            | Not documented                           | Plan approval gate; "critic" agent                         |

Google Antigravity is not a cloud PR service. It is a client family (desktop app, `agy` CLI,
IDE extensions) that plugs in external tools over MCP. That matters for us: **an MCP server is
the adapter that will reach Antigravity later**, with no extra work.

Shared security patterns worth copying:

- One disposable machine per task.
- Keep the write credential out of the place where model-directed code runs (Claude's proxy,
  Copilot's no-push rule).
- Restrict what can be pushed to a single agent branch.
- The agent's reviewer comments but does not approve; a human merges.
- Prompt injection is the named threat, and egress limits plus human review are the mitigations.

How a paused agent waits: Devin exposes explicit `waiting_for_user` states and wakes on any
message; Jules gates on plan approval; Claude lets you answer until the environment expires.
None of them depend on the client staying connected.

## 4. Building blocks

### Sandbox

| Option                                  | Isolation            | Fit                                                                                        |
| --------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------ |
| Docker/OCI container                    | Depends on hardening | Runs anywhere including a laptop; the same image later runs on Cloud Run or GKE            |
| E2B                                     | Firecracker microVM  | Best TypeScript SDK among hosted options; needs an account and sends code to a third party |
| Modal, Vercel, Daytona, Cloudflare, Fly | Varies               | Workable, but each is weaker on TS SDK, portability or licensing than E2B                  |
| GKE Agent Sandbox                       | gVisor or microVM    | GA since May 2026, warm pools; strongest GCP target, but you run a cluster                 |
| Cloud Run sandboxes                     | Not stated           | Public preview since July 2026; no cluster to run; egress denied by default                |
| Vertex code execution                   | —                    | Unsuitable: no network, no installs, 300 s limit                                           |

Every option can satisfy the same five-method interface: create, exec, read file, write file,
destroy. So the provider is a detail behind a port.

### Agent harness

Vendor harnesses (Claude Agent SDK, OpenCode, goose) are quicker to start with and stronger
out of the box, but they bind the system to one harness's prompts, tool semantics and output
format. Moving to Gemini would mean replacing the harness, not a setting. A small tool-use
loop behind a neutral model interface makes the model a configuration value and lets author
and reviewer use different models. It also keeps model credentials in the control plane,
outside the sandbox, which is Anthropic's own deployment guidance.

### Adversarial review

What the evidence supports:

- **Separate, fresh-context reviewer.** Agents grading their own work praise it. A reviewer
  that never sees the author's transcript is easier to keep sceptical (Anthropic).
- **Give the reviewer evidence, not claims.** Run lint and tests first and hand over the
  output; ideally let the reviewer run commands itself. The best-known review product reads
  code without running it, and "no or incomplete verification" is one of the three failure
  clusters in the MAST taxonomy of multi-agent failures.
- **Structured findings with severity; block only on the serious ones.** This is what stops
  endless nitpicking.
- **Cap rounds at two or three.** Later debate rounds raise agreement without raising
  accuracy; in one study a single round moved unanimity from 39.5% to 95.2% with under a point
  of accuracy change. Agreement between agents is not evidence.
- **Detect deadlock and hand it to a person.** A finding the author disputes and the reviewer
  keeps open will not resolve itself.
- **A different reviewer model helps only if it is at least as capable.** Results are mixed,
  so this should be configurable and off by default.
- **Re-run tests after every revision.** A reviewer can talk an author into breaking working
  code.

Failure modes to design against: rubber-stamping, endless nitpicking, a reviewer with no test
evidence, and regressions introduced by review.

### GitHub

GitHub App installation tokens last one hour and can be scoped to one repository and a subset
of permissions. Contents and Pull requests write are enough to push a branch, open a PR and
request reviewers. A PR's author cannot be requested as its reviewer. So if the PR is opened
with a person's own token, that person cannot be the reviewer; if a bot opens it, they can.

## 5. Recommended architecture

```
 CLI ──┐                       ┌──────────────┐        ┌───────────────────────────┐
 MCP ──┼── HTTPS + SSE ───────▶│  API         │        │  Worker                   │
 later:│   (one public API)    │  auth, tasks,│        │  pipeline state machine   │
 Slack,│                       │  events, SSE │        │  author ⇄ reviewer loop   │
 Teams ┘                       └──────┬───────┘        └───┬──────────┬────────┬───┘
                                      │   PostgreSQL       │          │        │
                                      └──▶ tasks, events ◀─┘     ┌────▼───┐ ┌──▼───┐ ┌──────▼──────┐
                                          inputs, catalog        │ Model  │ │ SCM  │ │  Sandbox    │
                                          (queue + log)          │ port   │ │ port │ │  port       │
                                                                 └────────┘ └──────┘ └─────────────┘
                                                                 Anthropic   GitHub   OCI container
                                                                 (Gemini)   (GitLab)  (GKE / Cloud Run)
```

1. **Ports and adapters.** Core logic depends on four interfaces: SCM, model, sandbox, auth.
   GitHub, Anthropic, Docker and API tokens are the first adapters. GitLab, Gemini, a GCP
   sandbox and Okta are later adapters, not rewrites.
2. **One public HTTP API; clients are thin.** CLI and MCP server share one typed client.
   Slack, Teams and Antigravity are more adapters over the same API.
3. **PostgreSQL holds everything.** Tasks, an append-only event log, pending questions, the TLA
   catalog, and the work queue (`FOR UPDATE SKIP LOCKED` with leases). No broker to run now,
   and it carries over to Cloud SQL unchanged. Live progress is the event log tailed over SSE,
   resumable from a cursor, so a client can disconnect at any point.
4. **Blueprint-style pipeline.** A resumable state machine: resolve repo → implement → verify →
   review → publish. Clone, verification, diff capture, push and PR creation are code. Only
   implementing and reviewing are agent steps.
5. **Checkpoints, not long-lived sandboxes.** After each step the workspace is saved as a base
   commit plus a binary patch in Postgres. A task waiting on a person holds no sandbox; a
   crashed worker's task is picked up by another worker from the last checkpoint.
6. **The write credential stays in the control plane.** The sandbox gets a short-lived
   read-only credential for the clone and nothing afterwards. The branch is created through
   the SCM's API from files read out of the sandbox, under a fixed branch prefix. Model keys
   never enter the sandbox either, because the agent loop runs in the worker.
7. **Custom agent loop behind the model port**, with a neutral tool set (shell, read, write,
   edit). This is the choice that makes "Anthropic now, Gemini later" a config change.
8. **Review protocol.** A fresh-context reviewer with read and exec access receives the task,
   the diff and the verification output. It returns structured findings with severity. Only
   blocker and major findings block. The author must fix or dispute each one. The loop ends on
   agreement, on the round limit (default 3, configurable per TLA and per task), or early on
   stalemate. Whatever is unresolved goes to the requester, and the task waits.
9. **TLA as data.** TLAs, their repos, members and overrides live in a config file synced into
   Postgres. Adding a TLA is an edit to that file.

Pros of this shape: nothing here is tied to a vendor or a cloud; every piece of state survives
a restart; the security posture matches the stricter commercial products. Costs: we own the
agent loop (context management, prompt caching), and a plain container is weaker isolation
than a microVM until it runs under gVisor on GCP.

## 6. Choices that depend on preference

These were put to the requester before building; the answers are recorded in
[decisions.md](./decisions.md).

- Where sandboxes run for now: local OCI containers or a hosted microVM service.
- Which GitHub identity the factory uses: a GitHub App (bot-authored PRs, requester can be
  reviewer) or a personal token (simplest, but the requester becomes the PR author and so
  cannot be the reviewer).

## Sources

In-house systems

- https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents
- https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2
- https://builders.ramp.com/post/why-we-built-our-background-agent
- https://modal.com/blog/how-ramp-built-a-full-context-background-coding-agent-on-modal
- https://shopify.engineering/under-the-river
- https://shopify.engineering/introducing-roast
- https://engineering.atspotify.com/2025/11/spotifys-background-coding-agent-part-1
- https://engineering.atspotify.com/2025/12/feedback-loops-background-coding-agents-part-3
- https://www.checkout.com/blog/how-agent-hal-ships-software-checkout-com

Commercial products

- https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent
- https://docs.github.com/en/copilot/concepts/agents/cloud-agent/risks-and-mitigations
- https://code.claude.com/docs/en/claude-code-on-the-web
- https://code.claude.com/docs/en/code-review.md
- https://learn.chatgpt.com/docs/cloud/internet-access
- https://docs.devin.ai/get-started/devin-intro
- https://docs.devin.ai/work-with-devin/devin-review.md
- https://jules.google/docs
- https://antigravity.google/docs/overview

Building blocks

- https://code.claude.com/docs/en/agent-sdk/secure-deployment
- https://docs.cloud.google.com/kubernetes-engine/docs/concepts/machine-learning/agent-sandbox
- https://docs.cloud.google.com/run/docs/code-execution
- https://docs.e2b.dev/commands
- https://www.anthropic.com/engineering/building-effective-agents
- https://www.anthropic.com/engineering/harness-design-long-running-apps
- https://arxiv.org/abs/2503.13657 (MAST failure taxonomy)
- https://arxiv.org/abs/2609.26145 (debate raises unanimity, not accuracy)
- https://arxiv.org/abs/2610.01471 (same-model versus cross-model reviewers)
- https://arxiv.org/abs/2509.23055 (sycophancy in later debate rounds)
- https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app
- https://docs.github.com/en/rest/pulls/review-requests
