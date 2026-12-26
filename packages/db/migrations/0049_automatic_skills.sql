-- Whether an agent may use the skill where it fits, or only once its owner names it.
ALTER TABLE skills ADD COLUMN automatic boolean NOT NULL DEFAULT true;

-- The turns that used a skill. A turn that starts again finds here what it was working by.
CREATE TABLE skill_uses (
  task_id uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  turn integer NOT NULL,
  skill_id uuid NOT NULL REFERENCES skills (id) ON DELETE CASCADE,
  -- The agent chose it. Otherwise the message named it.
  automatic boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, turn, skill_id)
);
CREATE INDEX skill_uses_skill ON skill_uses (skill_id, created_at);
