-- Runners are kept for good now, so the Containers page can go back as far as there
-- are any, and a task's page can list every container that worked on it. Their
-- reports (runner_samples) are the bulk: those still go after 30 days.
--
-- A task's containers: the one started for it (runners.task_id), and any that took
-- it from the queue while draining it (runner_samples.task_id).
CREATE INDEX runners_task_idx ON runners (task_id);
CREATE INDEX runner_samples_task_idx ON runner_samples (task_id, runner_id);
