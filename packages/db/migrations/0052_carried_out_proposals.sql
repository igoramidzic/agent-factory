-- The turn in which the agent did what it had proposed, so that a turn that starts again knows
-- what it did already. The person asks for it with a message, so nothing is decided on a card.
ALTER TABLE plugin_actions ADD COLUMN IF NOT EXISTS acted_turn integer;
ALTER TABLE skill_drafts ADD COLUMN IF NOT EXISTS acted_turn integer;
-- Until now a proposal lapsed when the chat went on. It stays open from here, so end those.
UPDATE plugin_actions a SET status='dismissed' FROM tasks t
WHERE t.id=a.task_id AND a.status='pending' AND a.awaits IS NULL
  AND t.state->>'turn' IS DISTINCT FROM a.turn::text;
