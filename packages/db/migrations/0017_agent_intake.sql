-- Existing API and sign-in credentials remain distinct from expiring MCP credentials.
ALTER TABLE api_tokens ADD COLUMN mcp_expires_at timestamptz;

-- Keep one receipt while the corresponding task exists. Never copy the prompt here.
CREATE TABLE task_submissions (
  requester_id uuid NOT NULL REFERENCES users(id),
  request_id uuid NOT NULL,
  task_id uuid NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  PRIMARY KEY (requester_id, request_id)
);
