# Worker and runners

- Start with `src/main.ts` for role selection and wiring, `src/dispatcher.ts` for starting runners and `src/worker.ts` for claiming work. Keep resumable task state in the store so another process can recover it.
- Keep heartbeats active while work runs. Propagate the abort signal through long operations and preserve distinct handling for user cancellation, shutdown and lease loss. A stale worker must stop writing after losing ownership.
- Check changes to store operations against both PostgreSQL and `src/remote-store.ts`. Update the shared runner contract and API handler together when the wire format changes.
- Run `pnpm --filter @af/worker test` with the test database configured. Cover recovery and interruption in `test/worker.test.ts` and use `test/e2e.test.ts` for behavior spanning API, queue and pipeline.
