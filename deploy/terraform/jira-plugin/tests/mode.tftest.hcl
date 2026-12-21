run "cloud_is_default" {
  command = plan

  assert {
    condition = output.api_environment == {
      AF_JIRA_PLUGIN_MODE = "cloud"
      AF_JIRA_DEMO        = "false"
    }
    error_message = "Cloud deployments must keep the shared board disabled by default."
  }
}

run "demo_uses_the_shared_board" {
  command = plan

  variables {
    jira_plugin_mode = "demo"
  }

  assert {
    condition = output.api_environment == {
      AF_JIRA_PLUGIN_MODE = "demo"
      AF_JIRA_DEMO        = "true"
    }
    error_message = "The chat plugin and the board must be enabled together."
  }
}

run "reject_unknown_modes" {
  command = plan

  variables {
    jira_plugin_mode = "other"
  }

  expect_failures = [var.jira_plugin_mode]
}
