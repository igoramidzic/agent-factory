CREATE TABLE workspace_environments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  profile text NOT NULL CHECK (profile IN ('auto','node','dotnet','python','universal')),
  repositories jsonb NOT NULL CHECK (
    jsonb_typeof(repositories) = 'array' AND jsonb_array_length(repositories) BETWEEN 1 AND 5
  ),
  -- Detect replacements of a catalog entry under the same name.
  binding text NOT NULL
);
CREATE UNIQUE INDEX workspace_environment_name ON workspace_environments (requester_id, lower(name));

-- Each chat retains its launch settings after the template changes or disappears.
ALTER TABLE tasks ADD COLUMN environment jsonb;
