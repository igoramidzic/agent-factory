# 07 — Repository links

Use the [source comparison guide](update-the-code.md). Does company GitLab URL handling require changes for repository links?

- Compare private GitLab configuration and URL builders with `apps/api/src/dto.ts`. Trace how they handle the web base, any installation path prefix, nested groups and project name casing. Flag code that could expose credentials or direct a link to the wrong host.
- Inspect company task response parsers and web wrappers for rejection of the optional, nullable `repoUrl` field or assumptions that every older selection event contains a project path.

Report any incompatible mapping or consumer using placeholders for company URLs and project names.
