ALTER TABLE workspace_environments
  DROP CONSTRAINT workspace_environments_profile_check,
  ADD CONSTRAINT workspace_environments_profile_check
    CHECK (profile IN ('auto','node','dotnet','python','rust','go','universal'));
