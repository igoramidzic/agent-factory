-- The machines tasks run on when each has its own (AF_WORKER_MODE=dispatch), for
-- people to look at: nothing decides anything by this table. The dispatcher adds a
-- row when it starts a runner; the runner itself then reports what it is doing.
CREATE TABLE runners (
  -- The platform's name for it: on Cloud Run, the job execution.
  id           text PRIMARY KEY,
  -- The task it was started for, then the one it last worked on. Not a reference:
  -- a runner can outlive its task.
  task_id      uuid,
  started_at   timestamptz NOT NULL DEFAULT now(),
  seen_at      timestamptz,
  ended_at     timestamptz,
  cpus         real,
  cpu_percent  real,
  mem_used_mb  integer,
  mem_limit_mb integer,
  mem_peak_mb  integer
);
CREATE INDEX runners_started_idx ON runners (started_at DESC);
