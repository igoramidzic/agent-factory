# Fastify API

- Define public request schemas and response types in `packages/core/src/api-contract.ts`. Register routes in `src/app.ts` and use `src/dto.ts` for public projections. Keep stored secrets and internal fields out of responses and errors.
- Follow adjacent routes for authentication and access checks. Test both allowed access and a different principal attempting the same operation, including event streams.
- For SSE, replay persisted events from the cursor. Treat `EventHub` notifications as wakeups. Check reconnects for gaps or duplicates and clean up subscriptions on disconnect.
- Runner calls use a separate contract in `packages/core/src/runner-contract.ts`. Keep `src/runner-api.ts` aligned with `apps/worker/src/remote-store.ts`. Preserve runner authentication and task ownership checks.
- Run `pnpm --filter @af/api test` with the test database configured. For runner protocol changes, also run `pnpm test apps/worker/test/remote-store.test.ts`.
