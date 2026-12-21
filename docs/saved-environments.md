# Saved environments

**Default environment** lets you [start a chat and choose a repository later](workspace-chat.md#environments-and-repositories). It has no saved template, shared checkout or extra repository permissions.

A saved environment is a private, reusable setup for one to five repositories. Choose a default repository, toolchain, dependency policy and notes. Boxes checks access and resolves the commits when a chat starts. PostgreSQL keeps the conversation and private draft. When a command needs files, an isolated runner prepares a clean checkout and runs the command in a temporary copy.

## Start with a project

1. Open **Default environment → Create environment** in a new chat. Search by name or filter by account. Select the storefront, API and design system, for example. The picker keeps its size and shows a count. **Get started** opens a read-only setup chat. **Manual setup** opens the editor directly without a model call.
2. The setup agent reads the pinned repositories and proposes a project type and setup notes. Tell it about a required SDK, a subdirectory or an unusual test command. Check its recommendations against the project documentation. The setup chat cannot run commands, make edits or publish changes.
3. Use **Edit environment** above the message box to show the environment panel. Choose a name and default working repository. Use **Automatic** for mixed languages or choose an explicit runtime. Your edits take precedence over later suggestions. **Use latest suggestions** replaces the edited profile and notes. Notes guide future chats. Keep secrets out of them.
4. Choose **Needs attention** above the message box to review dependency access and repository commits. Review is optional. It never grants access to a running job.
5. Once inspection finishes, choose **Save for future chats** to save the private template and select it for a new chat. The **Publishing** timer shows elapsed time for this save. Saving a template starts no job and publishes no code. The manual editor calls this action **Save and use**.

## Review access and commits

**Public packages** is the default for new environments. During automatic setup, the runner can [fetch packages](runners.md#public-dependencies) from npm, PyPI and NuGet using the pinned commit. Public registries can see package names and versions. The worker can disable downloads or require a mirror. Isolated commands and tests run offline. The [temporary dev option](cloud-run.md#temporary-dev-shell-commands) shares the job network, so selecting **Offline only** disables shell access in that mode.

For private packages, choose **Offline only** to use the image or checkout, or **Approved pnpm mirror** to let the runner fetch a reviewed bundle for the repository and lockfile. Existing environments keep their settings, including mirror-only access for legacy templates. To enable downloads, edit the environment, select **Public packages** under **Dependency access**, save and start a new chat. A retry in an existing chat keeps the original policy.

Choose **Next** to accept the draft setting. **Skip** leaves the item pending and discards an unconfirmed radio choice. The forward arrow also confirms the setting. The back arrow returns to it. Close the card to return to chat. Check the short commit IDs and the primary label. Newly added repositories have no setup pin. To include them in the agent's inspection, start a new setup chat with the complete selection. **Finish review** returns to the editor. Changes to access, selection or default target bring the relevant item back for review.

The count tracks this visit. The setup chat remains in history, while unsaved editor fields and review progress are temporary. The template saves repository identities. Each new chat resolves fresh revisions, so check the pins again if a specific commit matters.

## Work across repositories

You can ask about another repository without changing the environment. For example, “Compare the checkout form with the validation rules in shared-ui.” Chat can search your catalog and connected accounts and read committed files in up to five additional repositories per turn. The selected repositories stay pinned. Extra repositories are read-only and do not appear in the command checkout.

In a new chat, open **Default environment** or the selected environment name. Search by environment or repository, then click a result or use the arrow keys and Enter. Press Escape to keep your current selection. **Manage environments** opens the full list for editing.

1. Before sending, reopen the saved environment and select **Edit targets**. Under **Work in**, pick the primary repository. Under **Also edit**, check additional writable targets. Unchecked repositories provide read-only source context. Private editing must be enabled. [GitLab draft jobs](cloud-run.md#gitlab-draft-jobs) support edits without shell access. The service rejects the whole launch if capacity or access checks fail.
2. Send your message directly. When a command needs a checkout, the runner automatically prepares or restores it. A question that only reads source can skip the runner entirely. Check the command details for setup status and exit codes.
3. To edit, send a prompt such as “Update the checkout form and API to accept a purchase order number. Keep the field optional and run the focused tests in each project.” Boxes opens one linked chat per edit target using the same starting revisions. Use the repository switcher in the header to move between them. Each has its own model usage, command history, draft, cancellation and approval.
4. Inspect **Changes** and check results in each chat. Sibling chats read the original revisions. They cannot see each other's pending edits. Check the combined changes in integration CI or use approved packages and fixtures before merging.
5. For a writable GitLab target, choose **Create MR** and review the saved chat checks, diff, branch heads and public text. The repository’s CI configuration controls further checks after the push. Confirm each publication separately. Cross-link the reviews. Plain Git publishes a branch. The local GitHub connector supports draft pull requests.

Use **Edit** in the environment list to change a template. Saving creates a new version. Reload a stale editor before saving. **Delete** removes the saved choice. Existing chats retain their launch settings and drafts, subject to current authorization.

## Workspace identity and routing

| Concept            | What it controls                                                                                                       |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Optional project   | A legacy folder association. Existing API clients can keep using it.                                                   |
| Environment        | A versioned setup. History uses its ID for grouping and a current or saved name for display.                           |
| Execution target   | `managed` selects the service's execution pool. `AF_PROFILE` still sets deployment defaults.                           |
| Workspace strategy | `isolated` restores a pinned checkout and draft in a disposable command copy.                                          |
| Workspace          | The chat ID, repository identities and pins, effective access and active draft. Each writable target has its own chat. |

The [workspace provider](../packages/core/src/pipeline/chat-workspace.ts) opens one view per attempt. Reads and search see the pinned revision with the same overlay used for diff, editing and checks. Before a command enters the queue the provider checks the revision and draft ID and digest. The database rechecks the active draft and authorization under the lease. Baseline comparison is an explicit operation against the base. Read-only sources retain independent commit pins.

Migration [0033](../packages/db/migrations/0033_workspace_route.sql) records the route on the task, including existing chats. Dispatch, reservation, claim and recovery all use that route. Runners advertise compatible routes in `limits.workspaceRoutes`. Omission means the legacy managed route. An empty list declines private work. The service intersects capabilities with its own policy. A retry keeps its original workspace, lease checks and execution receipts. Publication still requires a separate approval. The Cloud Run launcher needs no per-chat overrides.

### Future device support

The managed route uses the `isolated` checkout strategy. Check `chat.devProcessCommands` separately because a disposable checkout in a dev process job shares the worker identity. Before enabling devices, update every queue reader and the route constraint. Pair an outbound runner and bind its device identity to the authorized user. Keep credentials and repository path mappings on that device. Its provider must serve reads, search, diffs, edits and commands against the same revision and detect external edits. Start with a worktree per writable chat. Preserve dirty worktrees on disconnect and pause until the paired runner returns. Direct checkout editing needs explicit opt-in, exclusive writes and protection for existing changes. A future transfer between targets would require a reviewed checkpoint.

## What stays alive

| Item                   | Lifetime                          | Reuse                                                                             |
| ---------------------- | --------------------------------- | --------------------------------------------------------------------------------- |
| Toolchain image        | Until retired by its operator     | Built once per platform and toolchain, independent of repository contents         |
| Environment definition | Until its owner deletes it        | Versioned per save, name unique within one account                                |
| Prepared checkout      | Up to 48 hours on enabled runners | Clean, frozen setup files for the same requester, environment version and target  |
| Command copy           | One operation                     | Discarded including test writes, secrets are kept outside                         |
| Chat and draft         | Existing application retention    | Rebuilt from the pinned base and saved file deltas after eviction                 |
| Legacy process job     | Existing idle timer               | Background tasks can wait five minutes by default and are billed during that time |

The reusable filesystem excludes running processes. Reuse checks the operator image, environment version, requester, repository identity, commit, provider credential scope, setup, verification policy and approved dependency bundle. Each attempt rechecks authorization. A credential rotation can cause an early miss. There is no shared draft cache. Publication always starts clean. On a failed restore, the runner can prepare again before the command starts. It never repeats a command with an uncertain outcome.

These choices adapt [Factory's environment launches](https://docs.factory.com/environments/run-droids), [Codex's prepared filesystem](https://learn.chatgpt.com/docs/environments/cloud-environments) and [Claude Code's setup snapshots](https://code.claude.com/docs/en/cloud-environments). The two-day window limits reuse. Cleanup, bucket lifecycle and backup retention determine when bytes disappear.

## How cloud agents handle repositories

An environment defines reusable settings. A workspace is the instance that runs one task. A Git credential determines which remote operations it may perform. Selecting multiple repositories alone says little about push permissions.

- [Codex Cloud](https://learn.chatgpt.com/docs/environments/cloud-environments) documents a VM per cloud task, a reusable prepared filesystem and a setup chat that inspects the selected repositories. Git access depends on repository permissions and network policy. The cloud guide does not specify a single writable checkout. The [desktop project guide](https://learn.chatgpt.com/docs/projects) explicitly allows edits across attached local folders and directs pull request and worktree actions to the primary repository.
- [Claude Code on the web](https://code.claude.com/docs/en/cloud-environments) can pause and restore a hosted VM, rebuild a reclaimed VM and reuse a saved setup filesystem. [Claude projects](https://code.claude.com/docs/en/claude-projects) explicitly support one goal with separate threads and pull requests per repository.
- [Factory setup](https://docs.factory.com/environments/create) uses a Droid chat to test scripts and repository checks. [Droid Computers](https://docs.factory.com/droid-computers/overview) can keep state across sessions. [Shared delegations](https://docs.factory.com/delegations) use an agent identity with its own repository permissions.

There is no common rule requiring all secondary repositories to be read-only. Boxes lets the requester choose each edit target and keeps work and approval separate per repository. This also lets a Python API and a Node.js client use different images.

## Estimate the compute budget

Keep Cloud Run Jobs for on-demand execution. At the example US list rates on [Google Cloud Run pricing](https://cloud.google.com/run/pricing), a job with 2 vCPU and 4 GiB uses about $0.000044 per second. Multiply billed seconds by `2 × $0.000018 + 4 × $0.000002`. Each job instance is billed for its full lifetime with a one-minute minimum. These examples assume one instance per job, no discounts and no free tier.

| Runtime                                                | Compute only |
| ------------------------------------------------------ | -----------: |
| One minute                                             |     $0.00264 |
| Ten minutes                                            |      $0.0264 |
| Three ten-minute jobs                                  |      $0.0792 |
| 1,000 ten-minute jobs                                  |       $26.40 |
| One instance continuously for 48 hours, for comparison |        $7.60 |

Add model input, cached input and output, storage and operations, builds, network, logging and the service and database share. Budget each linked target separately. To evaluate the pilot, measure total monthly spend divided by accepted changes and compare cold and warm setup times on identical commits. A file cache costs storage while idle and avoids paying for an idle job. Track hit rate, average size and actual deletion time.

These figures estimate our infrastructure. Claude, Codex and Factory do not disclose enough per-task spending, utilization, subscription mix or contracted infrastructure pricing in their product guides to infer margins. Pooling capacity, pausing idle sessions and reusing setup can reduce compute cost. Model usage and heavy use by a subset of subscribers can still outweigh subscription revenue.

## Local setup

Use Node 24, the pinned pnpm version and a running Podman machine. From a configured checkout, build all three approved profiles once, or append individual names such as `node python`.

```sh
pnpm install --frozen-lockfile
pnpm environments:build
```

The build uses only `deploy/profiles` as context. Set `AF_SANDBOX_RUNTIME=docker` in the shell to build with Docker. The local worker discovers the built tags at startup and resolves their local image IDs. Restart it after rebuilding. Explicit operator image settings override discovery. Existing application settings, secrets and team catalogs stay separate.

Set these values for the local app, keeping publishing off until a writable test repository is ready.

```dotenv
AF_PROFILE=local
AF_CONVERSATION_EXECUTION=true
AF_CONVERSATION_EDITS=true
AF_CONVERSATION_PUBLICATION=false
AF_PREPARED_CACHE_MAX=4
AF_PREPARED_CACHE_HOURS=48
```

Start with `pnpm dev`. The API normally applies pending migrations. With automatic migration disabled, apply `pnpm db:migrate` to the intended database before startup. To enable branch or PR publication, set `AF_CONVERSATION_PUBLICATION=true` on both sides and use `AF_SCM_GIT_MODE=read-write` only with authorized targets. Check the connected account before confirming.

The Docker adapter keeps up to four prepared workspaces by default in the local profile. Docker and Podman reuse them on the same daemon, even after worker restarts. Never-started container records hold volume references. No live process is kept for two days. Eviction runs on insertion and worker sweeps. Set the maximum or hours to zero to disable durable reuse and sweep retained records. The separate short in-memory cache uses `AF_RUNNER_MAX_WARM` and `AF_RUNNER_IDLE_SECONDS`. Distinguish separate factories on one daemon with distinct database schemas.

## Tools and dependencies

| Project type | Resolution                                                | Build result                                                               |
| ------------ | --------------------------------------------------------- | -------------------------------------------------------------------------- |
| Automatic    | One recognized family of regular files at the pinned root | That family, or the general image for mixed, unknown or truncated listings |
| Node.js      | `AF_ENVIRONMENT_NODE_IMAGE`                               | `localhost/af-environment-node:v1` with Node 24 and pnpm                   |
| Python       | `AF_ENVIRONMENT_PYTHON_IMAGE`                             | `localhost/af-environment-python:v1` with Python, venv, pip and pytest     |
| .NET         | `AF_ENVIRONMENT_DOTNET_IMAGE`                             | `localhost/af-environment-dotnet:v1` with .NET SDK 10                      |
| Universal    | `AF_ENVIRONMENT_UNIVERSAL_IMAGE`                          | Operator's general image or `AF_SANDBOX_IMAGE`                             |

The repository and team catalog image overrides come first. Chats with no saved environment use Automatic for both commands and publication checks once you choose a working repository. An unconfigured explicit profile falls back to the default image. A configured image that fails to start must be fixed by the operator. All images need Bash, core utilities, Git, Node 24 for draft materialization and a writable empty `/workspace`. Repositories cannot upload or choose arbitrary images through a saved profile.

A toolchain image supplies the runtime. When public downloads are unavailable or unsuitable, provide dependencies offline or through the approved pnpm mirror. For a dependency-free project, a trusted catalog can use `setup: []`. Otherwise use these approaches.

- **Node.js** — Use the lockfile-specific `deploy/sandbox/pnpm-offline.Containerfile` recipe in `docs/local.md` or the approved pnpm bundle policy in `docs/runners.md`. For npm and Yarn provide the correct client and prepared offline cache. Never copy developer credential files. Require a reviewed setup for packages needing build scripts.
- **Python** — Add approved wheels under `/opt/wheels` in a derived image. The private environment is in `.venv`. Run `.venv/bin/python -m pytest`. Projects using uv, Poetry, Ruff or custom backends need those tools and their offline dependencies in the image.
- **.NET** — Add approved nupkg files to `/opt/nuget`. Use a compatible SDK for the pinned project. A private restore keeps assets in the working directory, so subsequent copies can build with `--no-restore`.

Rebuild the dependency layer on a lockfile, runtime, platform or policy change. Use an approved CI builder to scan and publish digest-pinned images. The build command accepts `AF_BUILD_NODE_BASE`, `AF_BUILD_DOTNET_BASE` and `AF_BUILD_PNPM_VERSION`. The app never builds an arbitrary repository Dockerfile on a privileged host.

## Cloud Run Jobs pilot

**Deployment status** — The local Docker/Podman path has been exercised with real images. The new Cloud Run adapter is for a pilot. Its launcher and Cloud Storage tests use controlled transports. Google's [sandbox launcher for jobs](https://docs.cloud.google.com/run/docs/configuring/jobs/sandboxes) is in Preview. Verify service availability and internal approval in the target project. Production process jobs must keep private execution disabled. The [temporary dev exception](cloud-run.md#temporary-dev-shell-commands) uses the job's own tools and identity. Remove the dev project list before switching to isolated templates.

1. **Prepare the control plane.** Drain active work. Apply migrations through [0037](../packages/db/migrations/0037_analyst_sessions.sql) via the service before saving environments with public package access. Upgrade every queue reader, API replica, dispatcher and runner as one release before opening intake. Earlier queue readers may ignore the new routing or mirror policy. The new remote protocol requires `limits.environments=true` for environment work. Keep the same versioned application image for the service and its runner job.
2. **Use a separate runner identity.** Configure the API with `AF_WORKER_MODE=dispatch`, `AF_RUNNER=cloud-run-job`, `AF_RUNNER_CLOUD_RUN_JOB=projects/PROJECT/locations/REGION/jobs/JOB`, `AF_RUNNER_API=true` and `AF_RUNNER_SERVICE_ACCOUNT` for the job. Grant the dispatcher job execution only. Set `AF_STORE_URL` on the job to the authenticated runner API. Leave database and service secrets off the job. Keep GitLab personal sign-in and read authorization, GitHub disabled, and route model requests through approved endpoints.
3. **Deploy offline templates.** Build the images for Linux amd64 in CI. Scan and publish to the approved registry. Merge the following fragment into the exported job at `spec.template.spec.template.spec`, retaining existing command, service account, resource limits and network settings. Set the launch-stage annotation to BETA as described in the Google guide. Keep one task, parallelism one and retries zero. Start with 2 vCPU and 4 GiB and measure peak memory including setup and archive copies.

```yaml
containers:
  - image: REGISTRY/agent-factory@sha256:APP_DIGEST
    sandboxLauncher: true
sandboxes:
  templates:
    - name: node-v1
      image: REGISTRY/af-node@sha256:NODE_DIGEST
    - name: python-v1
      image: REGISTRY/af-python@sha256:PYTHON_DIGEST
    - name: dotnet-v1
      image: REGISTRY/af-dotnet@sha256:DOTNET_DIGEST
```

4. **Configure the job.** Set these alongside the existing runner and GitLab settings. Substitute the same 64 lowercase hexadecimal digest for each deployed template and its worker binding. The first example uses Node as fallback. A mixed fleet can add a fourth general template for the default. A catalog override must exactly match an allowed binding. CI must check that the binding describes the actual deployed image. The launcher selects templates by name.

```dotenv
AF_START_ROLES=runner
AF_SANDBOX_PROVIDER=cloud-run
AF_SANDBOX_IMAGE=node-v1@sha256:NODE_DIGEST
AF_ENVIRONMENT_NODE_IMAGE=node-v1@sha256:NODE_DIGEST
AF_ENVIRONMENT_PYTHON_IMAGE=python-v1@sha256:PYTHON_DIGEST
AF_ENVIRONMENT_DOTNET_IMAGE=dotnet-v1@sha256:DOTNET_DIGEST
AF_PREPARED_CACHE_HOURS=48
AF_RUNNER_IDLE_SECONDS=0
```

5. **Verify isolation before caching.** Leave host mounts, inherited sandbox variables and egress disabled. Confirm `sandbox run`, `exec`, `tar`, `--import-tar` and `delete --force` in a disposable job with the assigned identity. Follow the [sandbox CLI reference](https://docs.cloud.google.com/run/docs/reference/sandbox-cli). The template must run `/bin/sleep infinity` and support `/workspace`. Do not mount a container socket. Confirm the template cannot read worker credentials, metadata, other tenants' files or reach the network. Test background work too, since those commands also use the offline template.
6. **Enable optional two-day reuse.** Set `AF_PREPARED_CACHE_BUCKET` on the job only. Use a dedicated private bucket per deployment with public access prevention, approved encryption and restricted audit access. Grant the runner object get and create only under `prepared-v1/`. Keep object writes away from users and repo code. Configure a [lifecycle delete rule](https://docs.cloud.google.com/storage/docs/lifecycle) at age two days with that prefix. Review backups, versioning and soft delete separately. The runner enforces the age limit on reads, pins the object generation and uses create-only writes. Cleanup is asynchronous. An expired key can miss until its old object is deleted. Unavailable storage or an archive above 256 MiB disables reuse for that preparation. GCS capacity uses bucket policy, independent of the local entry limit. Never unpack guest archives on the worker.
7. **Stage access.** Verify read-only chat first. After the isolation checks, enable execution on workers and API, then edits, then publication for an approved writable test repository. Use the existing provider-specific read/write configuration and the GitLab HTTPS connector. Retain branch protections, review and explicit confirmation. Never give a process-only runner access to the cache bucket.

## Acceptance and rollback

- Open setup with three repositories, check the commits, confirm **Public packages** is selected, choose **Offline only** in the editor, then skip a proposed mirror change and confirm the policy stays offline. Save, reopen, change one target and confirm the original chat still uses its original scope.
- Create a two-repository environment and select the second as target. Verify pins and request two toolchain checks through the API (`prepareEnvironment: true`) on separate jobs. Expect fresh then reused setup, no model calls, and no prior command output files. Change the profile or target commit and expect fresh preparation. A second principal cannot list, update, delete or reuse the first person's environment.
- Exercise a missing dependency, cancellation and a worker restart. Check the draft still opens. Verify a failed check blocks publication. Confirm one approved change against a disposable remote and verify the exact commit, one draft MR and no writes to the context repository. Simulate a lost response and reconcile before retrying.
- Monitor setup and reuse time, queue delay, first output, peak memory, failed starts, package misses, model tokens and cost per accepted change. The API exposes command timings and warm status. Compare identical commits and commands.
- To roll back, pause intake, stop new publication, reconcile pending writes and drain execution. Disable publication, edits and execution together across the service and workers before restoring a process-only job. Remove bucket access and retire its objects under policy. Leave additive tables and compatible readers in place for existing chats.

For API payloads see `docs/workspace-api.md`. For the deployment contract and publication recovery see `docs/runners.md`. For reproducible offline tests see `docs/testing.md`.
