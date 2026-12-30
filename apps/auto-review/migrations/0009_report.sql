-- What a version has to reach before it is released. Without a row the usual targets hold.
CREATE TABLE targets (
  one boolean PRIMARY KEY DEFAULT true CHECK (one),
  value jsonb NOT NULL,
  set_by text,
  set_at timestamptz NOT NULL DEFAULT now()
);

-- All that the models are told and given, by the versions that trials and findings name.
CREATE TABLE instructions (
  version text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('reviewer','judge')),
  -- The prompts, the tools and the limits: [{"kind", "name", "text"}].
  parts jsonb NOT NULL,
  -- When auto review first ran with them.
  since timestamptz NOT NULL DEFAULT now()
);

-- What auto review tells its models now.
ALTER TABLE settings ADD COLUMN reviewer_version text, ADD COLUMN judge_version text;

-- A version now stands for the tools and the limits as well, so the same judge has another number.
-- What it graded before can be compared with what it grades from now on.
UPDATE trials SET judge_version='cce8ec060409' WHERE judge_version='1cf40f134661';
