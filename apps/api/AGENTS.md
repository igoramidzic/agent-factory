# Fastify API

- Define public request schemas and response types in `packages/core/src/api-contract.ts`. Register each group of routes from the module of its feature, call that from `src/app.ts`, and use `src/dto.ts` and `src/task-views.ts` for public projections. Keep stored secrets and internal fields out of responses and errors.
- Follow adjacent routes for authentication and access checks. Test both allowed access and a different principal attempting the same operation, including event streams.
- For SSE, replay persisted events from the cursor. Treat `EventHub` notifications as wakeups. Check reconnects for gaps or duplicates and clean up subscriptions on disconnect.
- Chat commands, edits and publication run here: `src/chat-work.ts` claims them and `ChatWorkspaces` in `packages/core` keeps each chat's checkout. Keep heartbeats active while work runs and stop writing once a lease is lost.
- Run `pnpm --filter @af/api test` with the test database configured.
