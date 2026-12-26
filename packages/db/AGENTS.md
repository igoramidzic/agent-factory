# PostgreSQL store

- Add the next zero-padded `migrations/NNNN_name.sql` file. Leave applied migrations unchanged. `src/migrate.ts` records versions by filename and wraps each file in a transaction under an advisory lock.
- Respect the connection search path for `AF_DB_SCHEMA`. Keep SQL parameterized and update row conversions in `src/rows.ts` alongside changes to stored fields.
- Put what a feature reads and writes in a module of its own, as functions that take the pool or the connection of a transaction. `PgStore` passes its pool on to them. The shared parts are in `src/tasks.ts` (row locks and leases), `src/events.ts` and `src/repositories.ts` (who may use what).
- Keep related task mutations and event writes atomic. Preserve lease ownership checks in queue operations and make event history readable even when a notification is missed.
- Use the helpers in `src/testing.ts` for isolated databases. With `TEST_DATABASE_URL` set, run `REQUIRE_DB_TESTS=1 pnpm --filter @af/db test`. For migrations, verify fresh installation and upgrade from the previous schema with existing rows. Run the affected API tests for shared store changes.
