-- Keep a user's GitLab workspace intact when they also connect GitHub.
DROP INDEX IF EXISTS tlas_owner_key;
CREATE UNIQUE INDEX IF NOT EXISTS tlas_owner_provider_key
  ON tlas (owner_user_id, (settings->>'scmProvider')) WHERE owner_user_id IS NOT NULL;
