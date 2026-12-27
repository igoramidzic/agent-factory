mock_provider "google" {}

variables {
  project_id                = "example"
  region                    = "europe-west1"
  image                     = "registry.example.com/codebase-index:1"
  service_account           = "index@example.iam.gserviceaccount.com"
  scheduler_service_account = "scheduler@example.iam.gserviceaccount.com"
  environment               = { AF_CODEBASE_INDEX_GITLAB = "acme" }
  secrets                   = { AF_CODEBASE_INDEX_GITLAB_TOKEN = "index-token" }
}

run "starts_the_job_every_night" {
  command = plan

  assert {
    condition     = google_cloud_scheduler_job.nightly.http_target[0].uri == "https://run.googleapis.com/v2/projects/example/locations/europe-west1/jobs/codebase-index:run"
    error_message = "The schedule must start the job."
  }
  assert {
    condition     = google_cloud_scheduler_job.nightly.schedule == "0 2 * * *"
    error_message = "The job must run once a night by default."
  }
  assert {
    condition     = google_cloud_run_v2_job_iam_member.scheduler.role == "roles/run.invoker" && google_cloud_run_v2_job_iam_member.scheduler.member == "serviceAccount:scheduler@example.iam.gserviceaccount.com"
    error_message = "The account of the schedule must be able to start the job, and nothing else."
  }
}

run "keeps_the_token_out_of_the_plain_settings" {
  command = plan

  assert {
    condition     = anytrue([for env in google_cloud_run_v2_job.index.template[0].template[0].containers[0].env : env.name == "AF_CODEBASE_INDEX_GITLAB" && env.value == "acme"])
    error_message = "Settings must arrive as they are."
  }
  assert {
    condition     = anytrue([for env in google_cloud_run_v2_job.index.template[0].template[0].containers[0].env : env.name == "AF_CODEBASE_INDEX_GITLAB_TOKEN" && try(env.value_source[0].secret_key_ref[0].secret, "") == "index-token"])
    error_message = "Secrets must arrive by reference."
  }
}

run "reaches_the_database_through_a_socket" {
  command = plan

  variables {
    cloud_sql_instances = ["example:europe-west1:factory"]
    vpc_access          = { connector = "projects/example/locations/europe-west1/connectors/main" }
  }

  assert {
    condition     = google_cloud_run_v2_job.index.template[0].template[0].containers[0].volume_mounts[0].mount_path == "/cloudsql"
    error_message = "The socket must be where the database settings look for it."
  }
  assert {
    condition     = google_cloud_run_v2_job.index.template[0].template[0].vpc_access[0].egress == "PRIVATE_RANGES_ONLY"
    error_message = "Only private addresses go through the network by default."
  }
}

run "needs_a_token" {
  command = plan

  variables {
    secrets = {}
  }

  expect_failures = [var.secrets]
}
