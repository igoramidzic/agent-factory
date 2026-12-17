# Codi Boxes on Cloud SQL

Use this layout for persistent data on Cloud Run. The API and dispatcher run together with a private route to Cloud SQL for PostgreSQL. Repository code runs in a separate Cloud Run job. Each job calls the service over HTTPS for task state, checkpoints, transcripts, events, cancellation and credentials.

```text
user → authenticated ingress → API ────────────────┐
                               ↑                  ├→ private Cloud SQL / codi_boxes
                 /internal/runner                 │
                               ↑                  │
                     one-task job ← dispatcher ───┘

release pipeline → migration job → same database and schema
```

**TODO** Choose a dedicated schema and set `AF_DB_SCHEMA` identically on the service and migration job before deploying. There is no fallback to `public`. Use a lowercase identifier of at most 63 characters. Changing this value later selects a different schema.

## Infrastructure

Use an approved dedicated PostgreSQL 17 instance, or provision one with private services access already configured on the VPC. The following is a sizing example for a **new** instance. It creates billable resources. Size for measured load, and set the maintenance window, backup region, retention, customer-managed encryption key and recovery objectives according to local policy.

```sh
gcloud sql instances create "$INSTANCE" --project="$PROJECT" --region="$REGION" \
  --database-version=POSTGRES_17 --edition=ENTERPRISE --tier=db-custom-2-7680 \
  --availability-type=REGIONAL --storage-type=SSD --storage-auto-increase \
  --network="$VPC_RESOURCE" --no-assign-ip --connector-enforcement=REQUIRED \
  --database-flags=cloudsql.iam_authentication=on --deletion-protection \
  --backup-start-time=03:00 --enable-point-in-time-recovery \
  --retained-backups-count=14 --retained-transaction-log-days=7
gcloud sql databases create codi_boxes --project="$PROJECT" --instance="$INSTANCE"
```

Enable the Cloud SQL Admin API. Connect the service and migration job to the VPC with Direct VPC egress or a connector. Permit TCP 3307 to the instance and HTTPS to Google APIs. The Node connector uses Application Default Credentials, private IP, encrypted transport and automatic IAM database authentication. It needs neither a socket mount nor a password. Keep metadata requests off proxies. The dispatcher also needs the Cloud Run Admin API, and the API needs Google's signing keys.

### Three service accounts per environment

| Identity           | Access                                                                                                                                                                                                      |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codi Boxes service | Cloud SQL Client and Cloud SQL Instance User restricted to the instance. Secret Accessor only on required secrets. `roles/run.jobsExecutorWithOverrides` on the runner job alone.                           |
| Release migrator   | Same two Cloud SQL roles. Schema creation privileges limited as below. Only the release pipeline can run this job.                                                                                          |
| Task runner        | `roles/run.invoker` on the factory service and approved model access. No SQL roles, login, database route, service secrets, job launch, execution inspection, log reading or service account impersonation. |

Use attached identities without JSON keys. Check inherited permissions as well. Create the two IAM database users using the service account addresses **without** the `.gserviceaccount.com` suffix.

```sh
runtime="codi-service@${PROJECT}.iam"
migrator="codi-migrate@${PROJECT}.iam"
for account in "$runtime" "$migrator"; do
  gcloud sql users create "$account" --type=cloud_iam_service_account \
    --project="$PROJECT" --instance="$INSTANCE"
done
```

Run the following in order, with the approved authenticated connector for administrative access. The SQL files use psql identifier quoting. The bootstrap revokes public database privileges and is only for a new dedicated database.

1. As database owner, from the repo root, run
   ```sh
   psql -X -d codi_boxes -v ON_ERROR_STOP=1 -v app_schema="$AF_DB_SCHEMA" \
     -v migrator="$migrator" -v runtime="$runtime" -f deploy/cloud-sql/bootstrap.sql
   ```
2. Run the release job with [migration settings](../deploy/cloud-sql/migrate.example.env) and command `node --import tsx packages/db/src/cli.ts` from the image working directory. This applies the versioned SQL files under an advisory lock. Use the service image digest for all three workloads.
3. As the migration user, apply the [runtime grants](../deploy/cloud-sql/runtime.sql). Review the allowlist alongside new migrations and repeat for new tables.
   ```sh
   psql -X -d codi_boxes -v ON_ERROR_STOP=1 -v app_schema="$AF_DB_SCHEMA" \
     -v runtime="$runtime" -f deploy/cloud-sql/runtime.sql
   ```

The runtime can read migration versions, append events and modify operational data. It cannot create schema objects, modify migration history or read the fallback key table with these grants. The service checks the schema, absence of CREATE and required migrations before starting. It still syncs the catalog.

## Workloads

- **Service** — use [service settings](../deploy/cloud-sql/service.example.env), always allocated CPU, minimum and maximum one instance initially. Preserve [stream concurrency](cloud-run.md#what-the-platform-has-to-provide). Both processes have a bounded pool with a dedicated notification connection drawn from that pool. Budget up to twice `AF_DB_POOL_MAX` per instance (16 by default), overlapping revisions, the migration pool (2) and maintenance headroom. Avoid transaction-mode poolers. Remove `DATABASE_URL`, `AF_DB_HOST` and shared runner tokens. Supply a stable random `AF_SECRET_KEY` of at least 32 bytes from Secret Manager for GitLab sign-in. Retain the required key versions separately for restores.
- **Runner** — use [runner settings](../deploy/cloud-sql/runner.example.env), one container, one task, parallelism one, zero platform retries and a timeout appropriate to the workload. The dispatcher handles lease recovery. Give the runner only its own settings. Assigned jobs reject a shared `GITLAB_TOKEN`. Use the canonical HTTPS service URL as `AF_RUNNER_AUDIENCE` and the reachable HTTPS endpoint including any path prefix as `AF_STORE_URL`. Route internal traffic through approved ingress and firewall rules. Preserve the Cloud Run invocation header and both private runner headers. Keep public traffic away from `/internal/runner`. A private service also needs authenticated ingress for ordinary users.
- **Credentials** — Cloud Run validates the invocation token. The API independently verifies a Google ID token for the configured runner account. A random 256-bit override (`AF_RUNNER_GRANT`) authorizes one queued task for the startup grace period. Never set it statically. Restrict access to execution metadata and audit records containing overrides. Never log authorization headers, runner headers, request bodies or database parameters. At claim, the job establishes a separate in-memory session. PostgreSQL stores hashes. A worker label alone grants no access. The service enforces lease length, task ownership and requester/repository scope. A short release window supports retries, the matching final event and pending-message reconciliation. Requeue invalidates the assignment.
- **Trust boundary** — a process sandbox shares its job's OS identity and metadata access. Treat the entire job as trusted for its assigned task. The existing SCM integration can supply that requester's GitLab token, whose GitLab permissions may extend beyond the selected repository. Restrict SCM credentials and egress separately. For untrusted repositories requiring stronger isolation, broker repository-specific credentials or isolate command execution before rollout.

## Cutover and recovery

Drain work and stop intake before replacing the embedded revision. **Embedded data does not transfer automatically.** If it must survive, capture an approved encrypted export while the original container is alive, preserve its encryption key separately, and rehearse restoring into the chosen schema with correct ownership before switching. Do not run a new and an embedded dispatcher against the same job during cutover.

Apply migrations and grants before routing traffic. Update the job and service together. Verify the service can start, submit and resume a non-sensitive test task across a revision change, and confirm a different execution cannot read it. Roll back only to a compatible image on the same database. Never roll back to embedded storage. Monitor authentication failures, pool waits, lease recoveries, disk growth, backup success and privileged access. Test point-in-time recovery into an isolated instance and reconcile external SCM writes before restarting dispatch. Set retention for prompts, transcripts, patches and logs under the applicable records policy.
