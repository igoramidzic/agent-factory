# 09 — Kaniko memory and SDK layers

Use the [source comparison guide](update-the-code.md). Would private build definitions defeat the upstream Dockerfile changes for the Kaniko out-of-memory failure?

The failure occurred during a filesystem snapshot after .NET installation. Upstream separates the SDK installation steps and puts them before Go and Rust to reduce the files present during those snapshots.

- Trace the company `.gitlab-ci.yml` includes to the Kaniko template. Identify the Dockerfile, target stage, build arguments and flags such as `--single-snapshot` that could combine the SDK layers.
- Compare company Dockerfile overrides with the upstream installation order. Look for changes to the `node` user's SDK directory permissions, the switch back to root for Go and Rust, or the `8.0 10.0` SDK channels. Preserve the private base image, certificates, mirrors, proxy and agent installer.
- If relevant, inspect declared cache options, memory limits and runner override rules. Identify where the company configuration controls them. Source alone cannot establish peak memory use or justify a specific limit increase.

Report whether a company code or CI change is needed. Identify any missing private definition that prevents a conclusion. Keep both SDKs, Go and Rust.
