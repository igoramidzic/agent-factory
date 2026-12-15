# Task 02: one copy of the service after a deploy

Read [README.md](README.md) first.

**Why:** the service keeps its database inside its container. Its minimum of one instance is set on each revision, and Cloud Run keeps a revision's minimum instances up even when that revision gets no traffic. So after every deploy the old container goes on running: its own database, and its own dispatcher, which starts runners for tasks only it knows about. Those runners reach the new container, find nothing to do and exit, every three minutes. The fix: the minimum of one instance belongs to the service, not to each revision. No code changes.

**Values used:** `<RESOURCES_FOLDER>`, `<GCP_PROJECT>`, `<REGION>`, `<SERVICE_NAME>`. If `<GCP_PROJECT>`, `<REGION>` or `<SERVICE_NAME>` is not in the values file, take it from the `AF_RUNNER_CLOUD_RUN_JOB` line of the service's Terraform (`projects/<GCP_PROJECT>/locations/<REGION>/...`) and the service's `name`, and have Igor confirm.

## 1. Find the setting

In `<RESOURCES_FOLDER>`, on the branch `igor-dev`, open `terraform/codi_boxes.tf` and find the resource of the service (not the job). Report its first line, and every line in it that has `min_instance`, `max_instance`, `minScale` or `maxScale`.

| What you find                                                                        | What to do |
| ------------------------------------------------------------------------------------ | ---------- |
| `resource "google_cloud_run_v2_service"` with `min_instance_count` inside `template` | Step 2     |
| Anything else: a `module`, `google_cloud_run_service`, annotations                   | STOP       |

## 2. Move the minimum to the service

Inside `template { scaling { ... } }`, change `min_instance_count = 1` to `min_instance_count = 0`. Leave `max_instance_count` as it is.

Then add this block directly inside the resource, next to `template`, not inside it:

```hcl
  # One instance of the service, kept up. Not per revision: a revision's
  # minimum stays up after a deploy, with its own database.
  scaling {
    min_instance_count = 1
  }
```

If the resource already has a `scaling` block outside `template`, put the line in that one instead.

```sh
pwd
git diff
git add terraform/codi_boxes.tf
git commit -m "fix: the service's minimum instance belongs to the service, not each revision"
git remote get-url origin
git push origin igor-dev
```

Expected: the two changes only. A push to `igor-dev` applies to dev. Wait for the pipeline. If it fails with `Unsupported block type` or `An argument named "scaling"`, the provider is too old for this: STOP, with the error.

## 3. Check the service

```sh
gcloud run services describe <SERVICE_NAME> --region=<REGION> --project=<GCP_PROJECT> --format="yaml(metadata.annotations,spec.template.metadata.annotations)"
```

Expected: under `metadata.annotations` (the service's own), `run.googleapis.com/minScale: '1'`. Under `spec.template`, `autoscaling.knative.dev/maxScale: '1'` and no minimum of 1.

## 4. Check it after the next deploy

Ask Igor to deploy the service the usual way, through its pipeline. Then:

```sh
gcloud run revisions list --service=<SERVICE_NAME> --region=<REGION> --project=<GCP_PROJECT> --limit=3 --format="table(metadata.name,metadata.creationTimestamp,metadata.annotations.'autoscaling.knative.dev/minScale':label=MIN)"
```

Expected: the newest revision has no MIN of 1. If it has `1`, the pipeline's deploy command sets it: STOP, and report the deploy command's options (`--min-instances` or similar), without company values.

Twenty minutes after the deploy, ask Igor to run `scripts/debug-runners.sh revisions`. Expected: under "Which revisions and instances logged", only the newest revision.

## If it has to be undone

Put both lines back as they were, commit and push to `igor-dev`.

## Report

- Step 1: the first line of the resource and the lines found.
- Steps 2 and 3: the commit, whether the pipeline was green, and what step 3 printed.
- Step 4: the MIN column, and which revisions were still logging.
