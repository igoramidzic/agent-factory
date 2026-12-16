# Task 09 — Check Kaniko memory use during the service build

Read [README.md](README.md) first. No earlier task is required. The failed build reported exit 137 and `OOMKilled` during a filesystem snapshot after .NET installation. The missing image artifact was a later error. Keep Go, Rust and both .NET SDKs throughout this task.

## 1. Check the failed job before changing anything

In `<GITLAB_FOLDER>`, follow the service project's `.gitlab-ci.yml` includes to the shared Kaniko job at the revision used by the failed pipeline. Compare GitLab's merged configuration, the job trace and any available Kubernetes events or metrics. Keep private values on the laptop.

- Confirm which container was killed, the last successful command, the snapshot in progress and any cache hit. Record the build container's memory request, limit and peak usage where visible.
- Check the effective executor version, `--cache`, `--compressed-caching`, `--snapshot-mode` and `--single-snapshot`. A single final snapshot can defeat the split. Record omitted or unknown settings explicitly.
- Find the exact supported way, if any, to pass extra flags, raise the build memory limit or select a larger runner. Check whether the runner permits project overrides and what caps apply. If caching is on, check whether a project can try `--compressed-caching=false`.

This is a settings review. Leave CI, shared templates, runner settings and Cloud Run resources unchanged. Report unavailable metrics or permissions. STOP if the job used a different Dockerfile or the evidence points to a different failure.

## 2. Verify the upstream change

Wait until upstream `main` has separate SDK installation steps before Go and Rust. Follow [update-the-code.md](update-the-code.md) on `igor-dev`. At step 5, before pushing, also check the merged Dockerfile and effective build arguments for company edits. Preserve the base image, certificates, mirrors, proxy, agent installer and pipeline. Confirm the installer runs as `node`, switches back to root for Go and Rust, and still receives `8.0 10.0`. STOP on any mismatch. Do not use task 01's fallback that drops .NET.

At step 7, look for separate SDK steps and snapshots or cache hits. Check that the login-shell test passes for both SDKs, writable SDK directory, Go, Rust, Cargo, rustfmt and Clippy. Confirm image publication, the image artifact, the service and downstream runner using the same image version, and a healthy service. A cache hit alone cannot verify peak memory on a fresh build.

If the build fails, STOP. Capture the first failure, last completed layer and available memory evidence. For another OOM, propose one supported follow-up experiment, such as disabling compressed caching when enabled or increasing the build limit. Leave changes for review.

## 3. Report to Igor

Include the snapshot report, effective settings and override options, memory measurements or gaps, which SDK steps ran versus used cache, tool checks, image and deployment results, and any remaining blocker. Redact secrets and private infrastructure details.
