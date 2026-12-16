# 01 — Python and .NET in the task image

Use the [source comparison guide](update-the-code.md). Do private image customizations prevent the upstream toolchain from being included in the image used by tasks?

- Compare the company Dockerfile, build arguments and runner image references with upstream `Dockerfile`. Look for a different final stage, package list or path that drops Python 3, virtual environments, GCC or the default .NET 10 SDK.
- Upstream now preinstalls only .NET 10 to reduce Kaniko snapshot size. Does a private `DOTNET_CHANNELS` override still install both SDKs? Distinguish an intentional .NET 8 dependency (for example, tests targeting `net8.0` without a pinned SDK) from a copy of the old default. A `global.json` pin can trigger an SDK download where network policy permits it.
- Trace any private registry, certificate, proxy and mirror rules through the installer arguments. Flag a missing mapping only where the company source establishes a requirement.
- Look for company user or permission overrides that prevent the task user from installing a pinned SDK under `DOTNET_ROOT`.

Report the specific override that needs changing, if any. Preserve intentional package sources and SDK requirements.
