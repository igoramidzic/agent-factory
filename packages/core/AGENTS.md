# Core pipeline

- Trace phase changes in `src/pipeline/orchestrator.ts` alongside persisted schemas in `src/pipeline/state.ts`. Keep existing checkpoints readable when adding fields. Test resuming after a pause and retrying after interruption, especially around publication.
- Resolve verification commands from trusted configuration or the base commit. A proposed change must not be able to weaken its own checks. Preserve the distinction between new failures and failures already present on the base.
- Check both the in-process model loop and the sandbox CLI when changing agent behavior. For publication, cover both merge requests and plain git branch pushes. Follow-up turns reuse the published branch.
- Keep external operations behind `src/ports`. Use test doubles from `src/testing` where possible. Run `pnpm --filter @af/core test` and typecheck consumers with `pnpm typecheck` after changing exported types.
