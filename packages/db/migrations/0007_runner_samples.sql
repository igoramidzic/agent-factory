-- What a runner took over its life, for its page on the Containers page: the
-- highest CPU it reported, and every report it made (one each 5 s or so). Rows go
-- with their runner, which is kept 7 days.
ALTER TABLE runners ADD COLUMN cpu_peak_percent real;

CREATE TABLE runner_samples (
  runner_id   text NOT NULL REFERENCES runners (id) ON DELETE CASCADE,
  at          timestamptz NOT NULL DEFAULT now(),
  -- The task in hand at the time: a runner drains the queue, so it can change.
  task_id     uuid,
  cpu_percent real,
  mem_used_mb integer,
  PRIMARY KEY (runner_id, at)
);
