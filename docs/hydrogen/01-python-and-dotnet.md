# 01 — Python and .NET in the task image

Use the [source comparison guide](update-the-code.md). Do private image customizations prevent the upstream toolchain from being included in the image used by tasks?

- Compare the company Dockerfile, build arguments and runner image references with upstream `Dockerfile`. Look for a different final stage, package list or path that drops Python 3, virtual environments, GCC or the .NET 8 and 10 SDKs.
- Trace any private registry, certificate, proxy and mirror rules through the installer arguments. Flag a missing mapping only where the company source establishes a requirement.
- Look for company user or permission overrides that prevent the task user from installing a pinned SDK under `DOTNET_ROOT`.

Report the specific override that needs changing, if any. Keep intentional package sources and both SDK channels.
