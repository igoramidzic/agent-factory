# 23 — Embedded Pi and runner settings

Follow the [source comparison guide](update-the-code.md) first. The fresh snapshot must include the [Pi runtime](../pi-sdk.md) and the removal of the old engine selector. After the snapshot update, inspect source only.

**Will the private image and job definitions start the Pi worker and keep worker credentials out of task configuration?**

Upstream loads Pi through the core package and rejects nonempty `AF_AGENT_*` settings at startup. The worker rejects common credential mounts and sensitive names in `AF_SANDBOX_ENV`. The root image sets `AF_TITLE_MODEL=off` unless explicitly overridden on the service.

Compare private Dockerfile overlays, package mirror rules, build arguments and versioned service and job templates. Identify conflicting CLI settings, excluded Pi dependencies or old credential mounts that would stop startup. Distinguish a process provider sharing the runner identity from a container with its own identity. Preserve intentional title settings, egress limits and approved model routes.

Report the smallest company-only compatibility finding in the [index format](README.md#report). Keep private values on the laptop. Mark unavailable identity or mirror definitions undetermined.
