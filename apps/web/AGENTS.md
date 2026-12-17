# Web app

- Use `@af/client/browser` for API access and `@af/core/api-contract` for shared types. Reuse the session in `src/lib/session.tsx` and query keys in `src/hooks`.
- For new task events, check history replay and live updates in `src/hooks/use-task-events.ts`. Update `TASK_CHANGED` if the event changes the task row. Keep activity calculations in `src/lib/activity.ts` and test them in `test/activity.test.ts`.
- Compose pages from `src/components` and the primitives in `src/components/ui`. Reuse theme variables in `src/index.css`. Check narrow and wide layouts, light and dark themes, keyboard focus and long task names.
- For interactions, use `// @vitest-environment jsdom`, `renderPage` from `test/render.tsx` and Testing Library. Query by role and accessible name, drive controls with `userEvent` and stub only the client calls the scenario needs.
- Run `pnpm --filter @af/web test` and `pnpm --filter @af/web build`. For interactive changes, use `pnpm dev:web` with the API running. Check loading, empty and error states as well as populated data.
