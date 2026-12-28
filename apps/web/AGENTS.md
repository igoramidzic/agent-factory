# Web app

- Use `@af/client/browser` for API access and `@af/core/api-contract` for shared types. Reuse the session in `src/lib/session.tsx` and query keys in `src/hooks`.
- For new task events, check history replay and live updates in `src/hooks/use-task-events.ts`. Rows in lists come from the shared feed in `src/hooks/use-task-updates.ts`. What a chat shows of its events is worked out in `src/lib`: `timeline.ts` makes items of them, `thread.ts` makes the rows and `tool-labels.ts` has the words. Test it in `test/thread.test.ts`. `older-events.ts` is only for tasks from before chats.
- Compose pages from `src/components` and the primitives in `src/components/ui`. Reuse theme variables in `src/index.css`. Check narrow and wide layouts, light and dark themes, keyboard focus and long task names.
- Follow the [styling rules](#styling) for anything on screen.
- For release notes, see [Changelog](#changelog).
- For interactions, use `// @vitest-environment jsdom`, `renderPage` from `test/render.tsx` and Testing Library. Query by role and accessible name, drive controls with `userEvent` and stub only the client calls the scenario needs.
- Run `pnpm --filter @af/web test` and `pnpm --filter @af/web build`. For interactive changes, use `pnpm dev:web` with the API running at `AF_API_URL`, by default `http://127.0.0.1:8080`. Check loading, empty and error states as well as populated data.

## Styling

Black and white with true grays, square corners and Geist. Color is for status only. For how a control or page should behave, look at the same one in the Claude desktop app first.

- **A list is plain rows.** Never put a box around a list of things to open or manage, a card around each of its rows, or lines between them. Space separates rows, and only the row pointed at is filled. Use `Rows` and `Row` from `src/components/layout/rows.tsx`, also in settings and wherever a page offers a list view.
- **A card is for something that stands by itself:** a tile in a grid with a picture or summary of its own, a file in a conversation, a form or a dialog. If it has one line of text and an icon, it is a row.
- Lines are for tables, diffs, logs and the steps of a run, where the eye follows columns or a sequence, and for the edge between a header and what scrolls under it.
- Keep what is secondary muted: the origin, the type and the age of a thing never compete with its name.

## Analytics

[FullStory](../../docs/analytics.md) records which features people use. Every new feature must be captured, and an event must stay true when its feature changes. All of it goes through `src/lib/analytics.ts`. Import `@fullstory/browser` nowhere else.

- **An action that calls the API:** add it to `REPORTS` in that file. The event is sent when the call succeeds, wherever it is made. A new method of the client does not compile until it has an entry. Use `null` only for reads and for calls that are part of something already recorded.
- **An action in the browser only,** such as an export or opening a panel: call `track("Document Exported", { format })` where it happens, not while rendering.
- **A new page:** add its route to `PAGES`.
- Record what tells whether a feature is used and works. Leave out hovering, typing, scrolling and navigation within a page.
- Name events as an object and a past verb in title case, such as `Project Created`, and properties in `snake_case`. Keep published names, because reports depend on them.
- **Never send content:** no messages, titles, names, email addresses, file paths, repositories, URLs or error messages. IDs, counts, booleans, fixed choices and model names are fine. Keep `fs-exclude` on the page in `index.html`.
- Update the table in `docs/analytics.md`, and test events with conditions in `test/analytics.test.tsx`.

## Changelog

The new chat page has a "What's new" button at the top right that counts unread updates and opens the changelog in a dialog. It is also available from the account menu and the command palette. Reserve entries for major user-facing features and significant bug fixes across all packages. Add the entry in the same commit only when users gain a substantial new capability or a fix resolves a problem that materially affected their work. When in doubt, leave it out.

Skip wording and branding changes, navigation rearrangements, moving existing actions into menus or the command palette, and other small UI changes. Renaming containers to boxes and moving task tabs into the header are examples to skip. Leave these changes out of existing entries too. Skip minor fixes, refactors, tests, docs, builds and deployment changes.

- Add one file, `src/changelog/entries/YYYY-MM-DD-short-name.tsx`, exporting `entry: ChangelogNote`. The folder is read at build time, so there is no list to update. Use today's date. Never rename a published file: browsers remember the name as seen.
- Set `sequence` to 1 for the day's first release, then one higher than the largest number for that date across all kinds. The newest update appears first. Keep the original sequence when editing a published entry.
- If today's entries already cover the same feature, extend that entry instead. Group related changes that qualify for an entry. Aim for what someone would mention to a colleague, not one entry per commit.
- Write for the people using the app: what they can do now, in plain words. Keep `title` under 50 characters, `summary` to one sentence under 100, and `points` to two or three. Leave out internals, package names and company values, since the repository is public.
- Add a `Demo` when the feature can be seen or tried. Make it a small working piece built from the app's own components with made-up data, so it follows every theme and never goes stale like a screenshot. It must not call the API or change anything real without saying so.
- Add an `action` when there is somewhere to go and use it.
- Check the entry in the dialog, expanded, and on a narrow screen. `test/changelog.test.tsx` checks every entry's format and renders its demo.
