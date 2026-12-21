-- Only a login that delegated access may supply Analyst credentials. Existing
-- API tokens, MCP tokens and conversations have no grant.
ALTER TABLE api_tokens
  ADD COLUMN gitlab_session boolean NOT NULL DEFAULT false,
  ADD COLUMN analyst_grant text,
  ADD COLUMN analyst_expires_at timestamptz,
  ADD CONSTRAINT analyst_grant_pair CHECK (
    (analyst_grant IS NULL) = (analyst_expires_at IS NULL)
    AND (analyst_grant IS NULL OR gitlab_session)
    AND (NOT gitlab_session OR mcp_expires_at IS NULL)
  );
CREATE INDEX analyst_grant_expiry ON api_tokens (analyst_expires_at)
  WHERE analyst_expires_at IS NOT NULL;

ALTER TABLE tasks ADD COLUMN analyst_session_id uuid REFERENCES api_tokens(id) ON DELETE SET NULL;
CREATE INDEX analyst_session_tasks ON tasks (analyst_session_id) WHERE analyst_session_id IS NOT NULL;
