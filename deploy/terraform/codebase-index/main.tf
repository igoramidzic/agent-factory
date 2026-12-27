# The job of the codebase index on Cloud Run, and the schedule that starts it every night. Copy
# this directory into the configuration that owns the deployment. docs/codebase-index.md says what
# goes into the environment, and which rights the job's account needs.

terraform {
  required_version = ">= 1.3"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = ">= 6.0"
    }
  }
}

variable "project_id" {
  description = "Google Cloud project of the job and its schedule."
  type        = string
}

variable "region" {
  description = "Region of the job, best the one of the database."
  type        = string
}

variable "scheduler_region" {
  description = "Region of the schedule, where Cloud Scheduler is not offered in the job's."
  type        = string
  default     = null
}

variable "name" {
  description = "Name of the job and its schedule."
  type        = string
  default     = "codebase-index"
}

variable "image" {
  description = "Address of the image that apps/codebase-index/Dockerfile builds."
  type        = string
}

variable "service_account" {
  description = "Address of the account that the job runs as. It reaches the database, the secrets and, for summaries, Vertex AI."
  type        = string
}

variable "scheduler_service_account" {
  description = "Address of the account that starts the job. It gets the right to start this job, and needs no other."
  type        = string
}

variable "starter_service_account" {
  description = "Address of the account of the chats' service, if its admin app may start the job and reset the index."
  type        = string
  default     = null
}

variable "environment" {
  description = "Settings of the job, such as AF_CODEBASE_INDEX_GITLAB. Secrets go into secrets."
  type        = map(string)
}

variable "secrets" {
  description = "Settings that Secret Manager holds: the name of the setting, and of its secret."
  type        = map(string)

  validation {
    condition     = contains(keys(var.secrets), "AF_CODEBASE_INDEX_GITLAB_TOKEN")
    error_message = "secrets must name the secret of AF_CODEBASE_INDEX_GITLAB_TOKEN."
  }
}

variable "cloud_sql_instances" {
  description = "Connection names of Cloud SQL instances to reach through /cloudsql, as project:region:instance."
  type        = list(string)
  default     = []
}

variable "vpc_access" {
  description = "How the job reaches a private network: a connector, or a network with a subnetwork."
  type = object({
    connector  = optional(string)
    network    = optional(string)
    subnetwork = optional(string)
    egress     = optional(string, "PRIVATE_RANGES_ONLY")
  })
  default = null
}

variable "schedule" {
  description = "When the job starts, in the format of cron."
  type        = string
  default     = "0 2 * * *"
}

variable "time_zone" {
  description = "Time zone of the schedule."
  type        = string
  default     = "Etc/UTC"
}

variable "cpu" {
  description = "CPUs of the job."
  type        = string
  default     = "2"
}

variable "memory" {
  description = "Memory of the job. What it fetches is in there too, because Cloud Run has no other disk."
  type        = string
  default     = "4Gi"
}

variable "timeout" {
  description = "Seconds until a run is stopped. The next one goes on where it ended."
  type        = string
  default     = "7200s"
}

resource "google_cloud_run_v2_job" "index" {
  project             = var.project_id
  location            = var.region
  name                = var.name
  deletion_protection = false

  template {
    task_count = 1

    template {
      service_account = var.service_account
      timeout         = var.timeout
      max_retries     = 1

      containers {
        image = var.image

        resources {
          limits = {
            cpu    = var.cpu
            memory = var.memory
          }
        }

        dynamic "env" {
          for_each = var.environment
          content {
            name  = env.key
            value = env.value
          }
        }

        dynamic "env" {
          for_each = var.secrets
          content {
            name = env.key
            value_source {
              secret_key_ref {
                secret  = env.value
                version = "latest"
              }
            }
          }
        }

        dynamic "volume_mounts" {
          for_each = length(var.cloud_sql_instances) > 0 ? ["cloudsql"] : []
          content {
            name       = volume_mounts.value
            mount_path = "/cloudsql"
          }
        }
      }

      dynamic "volumes" {
        for_each = length(var.cloud_sql_instances) > 0 ? ["cloudsql"] : []
        content {
          name = volumes.value
          cloud_sql_instance {
            instances = var.cloud_sql_instances
          }
        }
      }

      dynamic "vpc_access" {
        for_each = var.vpc_access == null ? [] : [var.vpc_access]
        content {
          connector = vpc_access.value.connector
          egress    = vpc_access.value.egress

          dynamic "network_interfaces" {
            for_each = vpc_access.value.network == null ? [] : [vpc_access.value]
            content {
              network    = network_interfaces.value.network
              subnetwork = network_interfaces.value.subnetwork
            }
          }
        }
      }
    }
  }
}

resource "google_cloud_run_v2_job_iam_member" "scheduler" {
  project  = var.project_id
  location = google_cloud_run_v2_job.index.location
  name     = google_cloud_run_v2_job.index.name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${var.scheduler_service_account}"
}

# Starting the job as it is needs less. A reset gives the run a setting of its own.
resource "google_cloud_run_v2_job_iam_member" "starter" {
  count    = var.starter_service_account == null ? 0 : 1
  project  = var.project_id
  location = google_cloud_run_v2_job.index.location
  name     = google_cloud_run_v2_job.index.name
  role     = "roles/run.jobsExecutorWithOverrides"
  member   = "serviceAccount:${var.starter_service_account}"
}

resource "google_cloud_scheduler_job" "nightly" {
  project     = var.project_id
  region      = coalesce(var.scheduler_region, var.region)
  name        = var.name
  description = "Brings the codebase index up to date."
  schedule    = var.schedule
  time_zone   = var.time_zone

  http_target {
    http_method = "POST"
    uri         = "https://run.googleapis.com/v2/projects/${var.project_id}/locations/${var.region}/jobs/${google_cloud_run_v2_job.index.name}:run"

    oauth_token {
      service_account_email = var.scheduler_service_account
    }
  }

  depends_on = [google_cloud_run_v2_job_iam_member.scheduler]
}

output "job" {
  description = "Name of the job, for gcloud run jobs execute."
  value       = google_cloud_run_v2_job.index.name
}

output "job_path" {
  description = "Value of AF_CODEBASE_INDEX_JOB on the chats' service."
  value       = "projects/${var.project_id}/locations/${var.region}/jobs/${google_cloud_run_v2_job.index.name}"
}
