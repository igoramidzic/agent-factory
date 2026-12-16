# 09 — Kaniko memory and Rust installation

Use the [source comparison guide](update-the-code.md). Does the private GitLab build template need a change to reduce Kaniko memory use during the Rust installation?

The retry completed both .NET snapshots and cache pushes. Kubernetes killed the build container after rustup reported downloading five components, before the next snapshot. The log shows `--cache=true` without an explicit `--compressed-caching=false`. It does not identify which process exhausted memory.

- Compare the company Dockerfile and installer with upstream. Go and Rust now have separate installation steps. Only the Rust step sets `RUSTUP_IO_THREADS=1` and `RUSTUP_UNPACK_RAM=220200960`. Identify private overrides that bypass these settings or combine the layers. Preserve the private base image, certificates, mirrors, proxy and agent installer.
- Trace the company GitLab includes to the Kaniko executor command. Does the template expose a project setting for [disabling compressed caching](https://github.com/GoogleContainerTools/kaniko#flag---compressed-caching) while retaining layer caching, or would that require a shared template change?
- Identify any versioned build-container memory limit and permitted runner overrides. Distinguish these from service runtime limits. Source alone cannot establish peak usage or the required limit.

Report whether a company change is needed and where it belongs. Name any missing private definition that prevents a conclusion.
