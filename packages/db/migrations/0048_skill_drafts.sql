-- Skills an agent wrote for the person to save. A chat's latest one is the one to decide on.
CREATE TABLE skill_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  turn integer NOT NULL,
  name text NOT NULL,
  description text NOT NULL,
  instructions text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'saved', 'dismissed')),
  -- The skill it changes, or the one it was saved as.
  skill_id uuid REFERENCES skills (id) ON DELETE SET NULL,
  -- The version the agent read. Set only on a draft that changes a skill.
  base_version integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id, turn)
);
CREATE INDEX skill_drafts_skill ON skill_drafts (skill_id) WHERE skill_id IS NOT NULL;
