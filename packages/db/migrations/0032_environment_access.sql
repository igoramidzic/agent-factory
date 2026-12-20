-- NULL preserves the worker's approved dependency policy on existing environments.
ALTER TABLE workspace_environments ADD COLUMN dependency_access text
    CHECK (dependency_access IN ('offline', 'approved'));
