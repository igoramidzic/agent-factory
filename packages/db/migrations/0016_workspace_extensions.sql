-- The budget belongs to one idle window, shared by every tab.
ALTER TABLE tasks
  ADD COLUMN warm_extensions smallint NOT NULL DEFAULT 0 CHECK (warm_extensions BETWEEN 0 AND 3),
  ADD COLUMN warm_runner_id text;
