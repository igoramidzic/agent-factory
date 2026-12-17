# 12 — Cloud SQL service and job configuration

Follow the [snapshot guide](update-the-code.md). Do the company deployment definitions support [the Cloud SQL layout](../cloud-sql.md) without giving a task runner the service identity, database settings or secrets?

Compare the private service, job and release templates with the three examples in `deploy/cloud-sql`. Check inherited environment blocks, the embedded database override, separate migration command and grants, IAM bindings for job overrides, private routing and forwarding of the runner headers. Identify any company-only wrapper that strips the per-execution grant or assumes a shared database login. Keep company names, approved network paths and secret references private.

Report the controlling definitions and any incompatibility visible in source. This review concerns versioned configuration only.
