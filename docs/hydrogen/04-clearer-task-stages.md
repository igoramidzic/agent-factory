# 04 — Task stages and timeline

Use the [source comparison guide](update-the-code.md). Do company event consumers or layout overrides depend on the old task page?

- Compare private event producers and parsers with the startup events and timing logic in `apps/web/src/lib/activity.ts`. Look for renamed steps, discarded timestamps or assumptions that queue time and implementation time are the same.
- Trace custom app shells, navigation heights, scroll containers and task wrappers against `apps/web/src/pages/task.tsx`. Identify dependencies on the former sidebar or layout rules that would obscure the progress toolbar, timeline or message box.
- Inspect overrides of task details and actions for a web deletion control or missing requester checks. Deletion remains available through the API, CLI and MCP.

Report the specific dependency or override, if any, that requires a company edit. Preserve company branding and navigation.
