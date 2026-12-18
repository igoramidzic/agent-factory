# Rust backend

The backend is moving from TypeScript to Rust in phases. The UI (`apps/web`) stays unchanged, and the TypeScript backend stays live until the Rust side reaches parity for each phase.

1. API and database: `crates/af-api` replaces `apps/api`, and `crates/af-db` replaces `packages/db`.
2. Worker and agent loop, including native LLM provider clients: these replace `apps/worker` and the pipeline in `packages/core`.
3. CLI and MCP server: these replace `apps/cli` and `apps/mcp-server`.

## Conventions

- Keep responses identical to `packages/core/src/api-contract.ts` until the web app consumes generated types. Document every ported route and body in `af_api::openapi()` with utoipa. The TypeScript types and zod schemas will be generated from that document (`cargo run -p af-api -- openapi`). UI constants and helpers stay in a small TypeScript package.
- `crates/af-db` reads the shared `packages/db/migrations` files. It records them in the same `schema_migrations` table under the same advisory lock as `packages/db/src/migrate.ts`. Keep the two migrators compatible while both exist.
- Port the Vitest tests along with the code they cover. Database tests skip without `TEST_DATABASE_URL` and fail when `REQUIRE_DB_TESTS` is set.
- `pnpm lint`, `pnpm typecheck` and `pnpm test` also run `cargo fmt --check`, `clippy -D warnings`, `cargo check` and `cargo test`. Run `pnpm lint:rust` or `pnpm test:rust` for the Rust side alone.
