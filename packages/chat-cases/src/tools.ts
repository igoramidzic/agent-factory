/** The tools that the agent of a chat can have, so that a run can say which of them it reached. */

export const TOOL_GROUPS: Record<string, readonly string[]> = {
  "Reading code": [
    "list_files",
    "read_file",
    "search_files",
    "search_code",
    "resolve_revision",
    "read_diff",
    "read_instructions",
    "search_repositories",
    "propose_repository",
    "ask_for_repository",
  ],
  "Codebase index": ["search_codebase_index", "describe_repository", "find_references"],
  GitLab: [
    "gitlab_merge_requests",
    "gitlab_merge_request",
    "gitlab_merge_request_changes",
    "connect_gitlab",
    "propose_reply",
  ],
  Jira: [
    "jira_search",
    "jira_issue",
    "jira_comments",
    "jira_transitions",
    "jira_projects",
    "jira_issue_types",
    "jira_users",
    "jira_propose_comment",
    "jira_propose_transition",
    "jira_propose_create",
    "jira_propose_update",
  ],
  "Changing code": [
    "edit_files",
    "run_command",
    "compare_base",
    "present_plan",
    "update_checklist",
    "offer_publication",
    "prepare_publication",
  ],
  "Documents, skills and memory": [
    "write_document",
    "edit_document",
    "read_document",
    "use_skill",
    "read_skill",
    "propose_skill",
    "update_memory",
    "carry_out",
  ],
  "Sub-agents": ["spawn_agent", "message_agent", "message_parent", "combine_changes"],
  Others: ["web_fetch", "ask_codebase_analyst"],
};

/** Tools that no test chat insists on, and why. */
export const NOT_COVERED: Record<string, string> = {
  ask_codebase_analyst: "It needs a person to sign in to the company's own service.",
  prepare_publication: "Only the button in the app gives it to the agent.",
  read_document: "The agent has the document it wrote before it, so it rarely reads it again.",
  read_instructions: "A file that it reads brings the rules that apply to it along.",
  search_files: "The agent may list the files as well.",
  update_checklist: "The agent decides itself when work is long enough for one.",
};
