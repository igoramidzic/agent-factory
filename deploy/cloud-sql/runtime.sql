-- As migration identity after migrations. Review this allowlist with each schema change.
-- psql -X -v ON_ERROR_STOP=1 -v app_schema=... -v runtime=... -f runtime.sql
BEGIN;
SET LOCAL search_path TO :"app_schema";
GRANT SELECT ON schema_migrations TO :"runtime";
GRANT SELECT, INSERT ON task_events, runner_event_requests, suggestion_starts TO :"runtime";
GRANT SELECT, INSERT, UPDATE ON users, api_tokens, tlas, repos, scm_accounts,
  task_checkpoints, task_transcripts, input_requests, runners, suggestion_automation TO :"runtime";
GRANT SELECT, INSERT, DELETE ON tla_members, runner_samples, suggestion_dismissals,
  suggestion_check_dismissals TO :"runtime";
GRANT SELECT, INSERT, UPDATE, DELETE ON tasks, runner_assignments TO :"runtime";
GRANT USAGE ON SEQUENCE task_events_seq_seq TO :"runtime";
COMMIT;
