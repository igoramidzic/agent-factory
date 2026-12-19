# 37 — External PostgreSQL and the runtime image

Follow the [source comparison guide](update-the-code.md) first. The snapshot must include the [Dockerfile](../../Dockerfile) without the PostgreSQL server package and the [launcher](../../scripts/start.mjs) that passes through external database settings.

**Do any private image overrides, startup commands or deployment checks rely on PostgreSQL binaries or a database startup message from the application image?**

Inspect the service and runner image definitions, entrypoint wrappers and pipeline checks in source. Identify any dependency on a local server, its readiness log or utilities previously installed by the server package, such as `psql` or `pg_isready`. Preserve the existing Cloud SQL configuration and any intentional runner API access. An unused environment flag set to false does not require a compatibility change.

Report the component and dependency if one exists. Keep the review read-only.
