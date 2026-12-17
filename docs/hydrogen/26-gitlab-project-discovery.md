# 26 — GitLab project discovery for agents

Follow the [source comparison guide](update-the-code.md) once upstream `main` includes [GitLab discovery](../../apps/mcp-server/README.md#finding-gitlab-projects) for MCP. After the update, inspect source only.

Does the company [GitLab directory wiring](../../apps/api/src/main.ts) preserve the caller's GitLab identity for discovery and first-time task selection?

The [API](../../apps/api/src/gitlab.ts) treats a directory callback as user-specific. A shared service credential wrapped in a callback could expose the service account's projects as the caller's choices. A private adapter that drops the user ID, substitutes a shared credential or skips the effective Developer check on selection would need a change. A deliberately shared directory that restricts agent access to the saved catalog is compatible.

Report whether the private integration needs a change and the smallest compatible adjustment. Identify any unresolved dependency on settings outside the source.
