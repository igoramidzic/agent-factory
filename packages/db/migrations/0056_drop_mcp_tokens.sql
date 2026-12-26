-- Other agents no longer connect over MCP. Their tokens go first, so that none is left
-- to pass for a full API token once nothing tells the two apart.
DELETE FROM api_tokens WHERE mcp_expires_at IS NOT NULL;
ALTER TABLE api_tokens
  DROP CONSTRAINT IF EXISTS analyst_grant_pair,
  DROP COLUMN IF EXISTS mcp_expires_at,
  ADD CONSTRAINT analyst_grant_pair CHECK (
    (analyst_grant IS NULL) = (analyst_expires_at IS NULL)
    AND (analyst_grant IS NULL OR gitlab_session)
  );
