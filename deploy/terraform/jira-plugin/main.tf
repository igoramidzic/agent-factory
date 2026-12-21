variable "jira_plugin_mode" {
  description = "Jira provider for chat. Use demo for the shared CODI board or cloud for personal Atlassian OAuth."
  type        = string
  default     = "cloud"
  nullable    = false

  validation {
    condition     = contains(["cloud", "demo"], var.jira_plugin_mode)
    error_message = "jira_plugin_mode must be cloud or demo."
  }
}

output "api_environment" {
  description = "Merge into the API service environment. Cloud credentials are configured separately."
  value = {
    AF_JIRA_PLUGIN_MODE = var.jira_plugin_mode
    AF_JIRA_DEMO        = tostring(var.jira_plugin_mode == "demo")
  }
}
