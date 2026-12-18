ALTER TABLE input_requests DROP CONSTRAINT input_requests_kind_check;
ALTER TABLE input_requests ADD CONSTRAINT input_requests_kind_check
  CHECK (kind IN ('repo_confirmation', 'pr_confirmation', 'escalation', 'clarification'));
