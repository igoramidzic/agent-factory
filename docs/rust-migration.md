# Moving the backend to Rust

This is the plan for the move and where it stands. The web UI in `apps/web` stays in TypeScript throughout.

## Status

- Done: the Cargo workspace at the repository root (`Cargo.toml`, `crates/`) and a `rust` job in `.github/workflows/test.yml` that runs `cargo fmt`, `cargo clippy` and `cargo test`.
- Done: `crates/scm-git` (`af-scm-git`), the Rust port of `packages/scm-git`. Its tests repeat the cases in `packages/scm-git/test/git.test.ts`, apart from the pull request stubs, which wait for the Rust version of the core `ScmProvider` port.
- Not yet: nothing calls the Rust crates. The worker still uses `@af/scm-git` until it is ported (step 6), so both adapters exist for now, and a change to one needs the same change in the other.
- Run the Rust checks with `cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test`. `pnpm check` doesn't run them.

## What counts as backend

| Workspace                  | Size (TS lines, with tests) | Runtime dependencies that matter for a port                      |
| -------------------------- | --------------------------- | ---------------------------------------------------------------- |
| `packages/core`            | 15.4k                       | `@earendil-works/pi-*` agent SDK, Vercel `ai` SDK, `zod`, `yaml` |
| `packages/db`              | 4.5k                        | `pg`, SQL migrations                                             |
| `packages/models`          | 0.4k                        | `@ai-sdk/anthropic`, `@ai-sdk/google`, `@ai-sdk/google-vertex`   |
| `packages/scm-git`         | 0.9k                        | shells out to `git`                                              |
| `packages/scm-gitlab`      | 2.6k                        | GitLab REST over `fetch`                                         |
| `packages/sandbox-docker`  | 1.4k                        | shells out to `docker`/`podman`                                  |
| `packages/sandbox-process` | 0.5k                        | local processes                                                  |
| `apps/api`                 | 8.0k                        | `fastify`, `pg`, embeds the MCP server                           |
| `apps/worker`              | 4.0k                        | `pino`, wires every port                                         |
| `apps/cli`                 | 2.9k                        | `commander`, `@af/client`                                        |
| `apps/mcp-server`          | 1.0k                        | `@modelcontextprotocol/sdk`                                      |
| `packages/client`          | 2.4k                        | shared with the UI through `@af/client/browser`                  |

Altogether that is about 44k lines in 196 files.

## Constraints

1. **The UI imports backend types.** `apps/web` imports `@af/core/api-contract` (57 places), `@af/core/domain`, `@af/core/jira` and `@af/client/browser`. Those modules must stay in TypeScript or be generated from Rust (for example with `ts-rs` or `specta`). Otherwise the UI breaks.
2. **The agent loop depends on TypeScript-only SDKs.** `packages/core/src/agent` and `packages/models` use the pi coding agent SDK and the Vercel AI SDK. Rust has no equivalent for either. Porting them means writing the tool loop and the provider clients (Anthropic, Gemini, Vertex) again. Alternatively, a small Node sidecar could keep running the agent while Rust calls it.
3. **The checks are pnpm and Vitest.** `pnpm run lint`, `typecheck` and `test` don't cover Rust. CI needs `cargo fmt --check`, `cargo clippy` and `cargo test`. The Dockerfile and `deploy/` images also need a Rust build stage.
4. **Behaviour is pinned by Vitest suites**, including the pipeline, protocol, database and API tests. Each port needs the same coverage in Rust before its TypeScript is deleted.

## Proposed order

Each step is one pull request. The TypeScript package is deleted only once its Rust version passes the same tests.

1. **Scaffold.** Add a Cargo workspace (`crates/`) and a Rust CI job (done). Add a Rust stage to the Dockerfile once a binary ships. Generate TypeScript from Rust types and check that generated `api-contract` types match the current ones.
2. **Leaf adapters.** Port `scm-git` (done), `sandbox-docker`, `sandbox-process` and `scm-gitlab`. They are mostly process and HTTP calls behind the `ports/` interfaces in core.
3. **Database.** Port `packages/db` with `sqlx`, reusing the existing SQL migrations unchanged so both versions can run against the same schema.
4. **Domain and protocol.** Port `domain`, `config`, `review/protocol`, `pipeline/*` helpers (titles, PR body, conventional commits), keeping fixture-based tests identical.
5. **Agent runtime.** Pick one of the options under constraint 2, then port `agent/` and `models`.
6. **Orchestrator and worker.** Port `pipeline/orchestrator.ts` and `apps/worker`.
7. **API and MCP.** Port `apps/api` (for example with `axum`) and the MCP server. Keep the HTTP and SSE contract byte-compatible so `@af/client` and the UI keep working.
8. **CLI.** Port `apps/cli` (for example with `clap`), or keep it on `@af/client` if it should stay in TypeScript.

## Decisions still open

- Agent runtime: rewrite the loop and provider clients in Rust, or keep a Node sidecar for the agent.
- How the UI gets types: generate them from Rust, or keep `api-contract.ts` hand-written as the source of truth.
- Whether `apps/cli`, `apps/mcp-server` and `packages/client` count as backend for this migration.
- The company GitLab copy (`igor-dev`): private code that imports these packages needs a Hydrogen review before any TypeScript package is removed.
