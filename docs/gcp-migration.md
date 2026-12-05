# Moving to GCP and Gemini

Production will run on GCP with Gemini as the model. Infrastructure, secrets and environment variables will be defined in a separate `gcp-resources` repository. This document lists what changes, what that repository has to provide, and what stays as it is. Nothing here is built yet.

## Principles already followed

- **All configuration goes through one layer.** `packages/core/src/config.ts` parses the environment and loads the catalog file. No other application code reads `process.env`.
- **No hardcoded cloud resources.** There are no project ids, bucket names, hostnames or regions in the code. The only defaults are for local development (`localhost` PostgreSQL, `127.0.0.1:8080`).
- **Deployment configuration is separate from application code.** This repository holds a Dockerfile and a local Compose file. It holds no Terraform, no Kubernetes manifests and no environment-specific values.
- **One image definition.** `deploy/docker/Dockerfile` has an `api` target and a `worker` target. Nothing environment-specific is baked in.
- **Vendors sit behind ports.** SCM, model, sandbox and auth are interfaces in `packages/core/src/ports`, each selected by an environment variable and wired in `apps/worker/src/providers.ts` or `apps/api/src/auth.ts`.
- **Processes are stateless.** All state is in PostgreSQL. API and worker instances can be added, removed and restarted freely; interrupted tasks are requeued.

## What changes, component by component

| Component     | Today                                            | On GCP                                                                                                                        | Code change                                                                                                                                                           |
| ------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database      | PostgreSQL 17 in a local container               | Cloud SQL for PostgreSQL, reached through the Cloud SQL Auth Proxy or a connector                                             | None. Set `DATABASE_URL`. The connection must be a direct session: LISTEN/NOTIFY does not work through a transaction-mode pooler.                                     |
| API           | `tsx` process on localhost                       | Cloud Run service built from the `api` target                                                                                 | None. Set `AF_API_HOST=0.0.0.0`. Raise the request timeout for SSE streams; clients already reconnect with `Last-Event-ID` when a stream is cut.                      |
| Worker        | `tsx` process on localhost                       | GKE Deployment built from the `worker` target                                                                                 | None for the worker itself. It is a long-running process that creates sandboxes, which does not fit Cloud Run's request model.                                        |
| Sandbox       | OCI containers through the `docker`/`podman` CLI | GKE Sandbox (gVisor) pods created through the Kubernetes API, in a dedicated node pool, with a NetworkPolicy egress allowlist | New package `packages/sandbox-k8s` implementing `SandboxProvider`; register in `createSandboxRuntime`; select with `AF_SANDBOX_PROVIDER=k8s`.                         |
| Model         | Anthropic Messages API with an API key           | Gemini on Vertex AI, authenticated by workload identity                                                                       | New package `packages/model-gemini` implementing `ModelProvider`; register in `createModelProvider`; `AF_MODEL_PROVIDER=gemini` and model names through `AF_*_MODEL`. |
| Auth          | Per-user API tokens                              | Okta OIDC                                                                                                                     | New `AuthProvider` in `apps/api/src/auth.ts`; `AF_AUTH_PROVIDER=okta`; a login flow in the CLI.                                                                       |
| SCM           | GitHub with a personal token                     | GitHub App now, GitLab later                                                                                                  | GitHub App: none, set `AF_SCM_GITHUB_AUTH=app` and the app credentials. GitLab: new package `packages/scm-gitlab`, registered in `createScmRegistry`.                 |
| Secrets       | `.env` file                                      | Secret Manager, exposed to the services as environment variables by `gcp-resources`                                           | None.                                                                                                                                                                 |
| Catalog       | `config/factory.yaml` on disk                    | The same file mounted from a ConfigMap, or kept in its own repository and mounted at deploy                                   | None. Set `AF_CONFIG_PATH`.                                                                                                                                           |
| Images        | Built locally by Compose                         | Built by CI from `deploy/docker/Dockerfile` and pushed to Artifact Registry                                                   | A CI job, in whichever repository owns releases.                                                                                                                      |
| Migrations    | Applied when the API starts                      | A deploy job running `pnpm admin migrate` and `pnpm admin sync` before the rollout                                            | None. Set `AF_AUTO_MIGRATE=false` on the services.                                                                                                                    |
| Observability | JSON logs on stdout (pino)                       | Cloud Logging picks up stdout as is                                                                                           | None to start. OpenTelemetry traces and metrics can be added later.                                                                                                   |

### Sandbox: `packages/sandbox-k8s`

The port is small: `create(spec)` returns a `Sandbox` with `exec`, `readFile`, `writeFile` and `destroy`. A Kubernetes adapter creates one pod per sandbox with `runtimeClassName: gvisor`, runs commands through the exec API, and deletes the pod on `destroy`. It also supplies the cleanup function the worker calls to remove sandboxes left by crashed workers (pods carrying the factory label that are older than `AF_SANDBOX_ORPHAN_MINUTES`).

GKE Sandbox pods are the recommended option. The alternatives considered were Cloud Run jobs (no interactive exec, so every tool call would be a new job) and Cloud Workstations (built for people, slow to start, priced per workstation).

Points to carry over from the container adapter:

- Environment values for a single command (the clone credential) are passed for that command only, never set on the pod.
- Command timeouts kill the whole process tree in the sandbox.
- The image is chosen per task: repo, then TLA, then `AF_SANDBOX_IMAGE`.

Network policy is the piece that container sandboxes lack locally. On GKE the sandbox node pool should allow egress only to the SCM host and the package registries the organisation uses. That allowlist is deployment configuration and belongs in `gcp-resources`.

### Model: `packages/model-gemini`

`ModelProvider` has one method, `generate(request)`. The request and response use neutral content blocks, so the mapping is direct:

| Port                                     | Gemini                                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------- |
| `system`                                 | system instruction                                                                    |
| `tools` (name, description, JSON Schema) | function declarations                                                                 |
| `tool_call` block                        | function call part                                                                    |
| `tool_result` block                      | function response part                                                                |
| `effort`                                 | thinking level or budget                                                              |
| `opaque` blocks and `raw` on blocks      | thought signatures and any other parts that must be replayed as received              |
| `stopReason`                             | mapped from the finish reason (`end`, `tool_calls`, `max_tokens`, `refusal`, `other`) |
| `usage`                                  | prompt, candidate and cached token counts                                             |

The agent loop already assumes nothing provider-specific: it never forces a tool, validates every tool input against its schema, and replays history unchanged. Private blocks produced by one provider are dropped by another, and conversations are not persisted between pipeline steps (only findings, summaries and the patch are), so a task can change provider between steps.

Authentication on Vertex AI should use the worker's workload identity, so there is no model key to store. The project and location are new environment variables in the config schema.

### Auth: Okta

`AuthProvider.authenticate` receives the `Authorization` header and returns a `Principal` or null. The Okta adapter verifies the bearer JWT against the issuer's signing keys, checks audience and expiry, and maps the subject to a user row (creating it on first sight). Two decisions are left for that work:

- **TLA membership.** Either keep it in the catalog file as today, or derive it from Okta group claims. The second removes a place to maintain membership but makes the catalog depend on the identity provider.
- **Non-interactive clients.** The CLI gains a device-code login. Service clients such as a Slack bot either keep API tokens (both providers can be active behind a small composite) or use a service identity in Okta.

New environment variables: issuer URL, audience, and the claim names to read.

## What the `gcp-resources` repository must provide

Resources:

- [ ] A Cloud SQL for PostgreSQL instance and database, and connectivity from Cloud Run and GKE (Auth Proxy sidecar or connector)
- [ ] A Cloud Run service for the API, with a request timeout long enough for event streams
- [ ] A GKE cluster with a Deployment for the worker and a gVisor-enabled node pool for sandboxes
- [ ] A Kubernetes service account for the worker with permission to create, exec into and delete pods in the sandbox namespace
- [ ] A NetworkPolicy for the sandbox namespace (egress allowlist)
- [ ] Workload identity for the worker with access to Vertex AI
- [ ] Secret Manager entries for the secrets listed below
- [ ] An Artifact Registry repository for the `api` and `worker` images
- [ ] The catalog file, mounted into the API and the migration job
- [ ] A deploy job that runs `pnpm admin migrate` and `pnpm admin sync`

Environment variables for both services:

| Variable       | Value on GCP                         |
| -------------- | ------------------------------------ |
| `DATABASE_URL` | Cloud SQL connection string (secret) |
| `LOG_LEVEL`    | `info`                               |

API:

| Variable           | Value on GCP                                       |
| ------------------ | -------------------------------------------------- |
| `AF_API_HOST`      | `0.0.0.0`                                          |
| `AF_API_PORT`      | The port Cloud Run routes to                       |
| `AF_CONFIG_PATH`   | Path of the mounted catalog file                   |
| `AF_AUTO_MIGRATE`  | `false`                                            |
| `AF_AUTH_PROVIDER` | `token` until the Okta adapter exists, then `okta` |

Worker:

| Variable                                                                                            | Value on GCP                                               |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `AF_MODEL_PROVIDER`                                                                                 | `anthropic` until the Gemini adapter exists, then `gemini` |
| `ANTHROPIC_API_KEY`                                                                                 | Secret, only while the Anthropic adapter is in use         |
| `AF_AUTHOR_MODEL`, `AF_REVIEWER_MODEL`, `AF_RESOLVER_MODEL`                                         | Model names for the chosen provider                        |
| `AF_MODEL_EFFORT`                                                                                   | `high`                                                     |
| `AF_SCM_GITHUB_AUTH`                                                                                | `app`                                                      |
| `GITHUB_APP_ID`                                                                                     | The app's id                                               |
| `GITHUB_APP_PRIVATE_KEY` or `GITHUB_APP_PRIVATE_KEY_PATH`                                           | Secret, as a value or a mounted file                       |
| `AF_SCM_GITHUB_MODE`                                                                                | `read-write`                                               |
| `GITHUB_API_URL`                                                                                    | Default, or the GitHub Enterprise Server API URL           |
| `AF_SANDBOX_PROVIDER`                                                                               | `k8s` once the adapter exists                              |
| `AF_SANDBOX_IMAGE`                                                                                  | Default sandbox image in Artifact Registry                 |
| `AF_SANDBOX_MEMORY`, `AF_SANDBOX_CPUS`, `AF_SANDBOX_ORPHAN_MINUTES`                                 | Sandbox limits                                             |
| `AF_WORKER_CONCURRENCY`, `AF_WORKER_LEASE_SECONDS`, `AF_WORKER_MAX_ATTEMPTS`                        | Sized to the worker pods                                   |
| `AF_MAX_REVIEW_ROUNDS`, `AF_MAX_CHECK_FIX_ATTEMPTS`, `AF_AUTHOR_MAX_TURNS`, `AF_REVIEWER_MAX_TURNS` | Pipeline limits                                            |
| `AF_VERIFY_TIMEOUT_SECONDS`, `AF_VERIFY_BASELINE`, `AF_BRANCH_PREFIX`                               | Pipeline settings                                          |

Secrets among these: `DATABASE_URL`, `ANTHROPIC_API_KEY`, `GITHUB_TOKEN` (if token auth is used anywhere), `GITHUB_APP_PRIVATE_KEY`. The model key and the SCM credentials are needed only by the worker; the API needs only the database.

`AF_SANDBOX_RUNTIME` and `AF_SANDBOX_NETWORK` belong to the container adapter and are not used by a Kubernetes adapter. The new adapters add their own variables (Vertex project and location, Kubernetes namespace and runtime class, Okta issuer and audience) to the schema in `packages/core/src/config.ts` when they are written.

## Order of work

1. Build and push the two images from CI. Deploy the API to Cloud Run and the worker to GKE against Cloud SQL, still using Anthropic, token auth and a GitHub App. This step is configuration only. Until step 2 the worker has no sandbox runtime on GKE, so run it where a container runtime is available or go straight to step 2.
2. Write `packages/sandbox-k8s` and switch `AF_SANDBOX_PROVIDER`. This is the step that raises the isolation level, so it comes first among the code changes.
3. Write `packages/model-gemini` and switch `AF_MODEL_PROVIDER`. Today one provider serves every role. To try Gemini for one TLA first, or to put the reviewer on Gemini and the author on Anthropic, `createModelProvider` has to return a provider that routes by model name to both adapters; that is a small change in `apps/worker/src/providers.ts`, after which the per-TLA `authorModel` and `reviewerModel` settings choose the vendor.
4. Write the Okta `AuthProvider` and the CLI login flow. Keep API tokens for service clients until they have service identities.
5. Add the GitLab adapter when the first TLA on GitLab needs it.
6. Add tracing and metrics.

Each step is independent of the others and can be rolled back by changing one environment variable.

## Things that do not change

- The public API contract (`packages/core/src/api-contract.ts`) and therefore the CLI, the MCP server and any later client
- The pipeline, its phases and the checkpoint format
- The review protocol
- The database schema and migrations
- The catalog file format
- The worker loop: claiming, leases, heartbeats, cancellation, recovery
