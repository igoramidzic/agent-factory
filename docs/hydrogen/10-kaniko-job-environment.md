# 10 — Kaniko job environment

Follow the [snapshot guide](update-the-code.md). Can the company project set `GOGC` for the Kaniko executor alone without replacing the shared job script or changing other jobs?

The retry installed all dependencies and completed the install snapshot. Kubernetes killed the build container during the next full filesystem snapshot, after a no-op agent install. Upstream now runs the agent installer and tool checks first, then installs dependencies and builds the web app in the final RUN instruction. Kaniko itself shares the container's memory. A lower [Go garbage collection target](https://go.dev/doc/gc-guide#GOGC) may reduce the executor's heap overhead at the cost of CPU time.

Trace the project GitLab configuration and shared includes that define the final Kaniko job. Check whether a job-level `variables` entry would reach the executor, whether a wrapper clears or overrides it, and whether any existing Go runtime settings would conflict. Preserve the shared script, cache options, authentication and proxy settings. Keep this setting out of Dockerfile build arguments and service runtime configuration.

Report whether a project-only change is possible, requires a shared template change or cannot be determined from the available source. Identify the controlling definition. Source inspection cannot establish which process caused the kill or what value would prevent it.
