-- A turn can change several repositories of its chat. What it has not finished yet is kept for each.
DROP INDEX private_attempt;
CREATE UNIQUE INDEX private_attempt ON private_drafts(task_id, repo_id) WHERE completed_at IS NULL;
