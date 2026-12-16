# 03 — Container history and notifications

Use the [source comparison guide](update-the-code.md). Do private retention rules or consumers conflict with upstream runner history and notifications?

- Compare company migrations and cleanup jobs with `packages/db/migrations/0008_runner_history.sql`. Look for a migration number collision or code that still deletes runner records after seven days. The separate 30-day limit on samples is intentional.
- Trace company route filters, response parsers and container views for `/v1/runners/history`. Look for assumptions that exclude past runs, ignore task filtering or discard `nextCursor`.
- Inspect company account menus and notification handlers for overrides that remove the preference or send another user's task notifications.

Report only conflicts traceable to company code. Managed browser permissions are outside this review.
