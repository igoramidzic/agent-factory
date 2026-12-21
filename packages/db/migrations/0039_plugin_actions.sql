-- Only proposals from successfully completed turns can be confirmed.
CREATE TABLE plugin_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  turn integer NOT NULL,
  plugin text NOT NULL,
  connection_id text NOT NULL,
  site text NOT NULL,
  proposal jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','dismissed','sending','completed','rejected','uncertain')),
  claimed_at timestamptz,
  result jsonb,
  CHECK ((status = 'completed') = (result IS NOT NULL))
);
CREATE INDEX plugin_actions_task ON plugin_actions(task_id,turn);
