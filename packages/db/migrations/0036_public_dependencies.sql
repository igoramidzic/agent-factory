-- Keep existing policies, including legacy NULL (approved mirror only).
ALTER TABLE workspace_environments
    DROP CONSTRAINT workspace_environments_dependency_access_check,
    ADD CONSTRAINT workspace_environments_dependency_access_check
        CHECK (dependency_access IN ('offline', 'approved', 'public'));
