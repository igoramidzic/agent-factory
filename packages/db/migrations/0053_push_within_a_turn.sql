-- An agent can push in the middle of a turn. This is where that turn stopped, and it goes on from
-- there once the push has ended.
ALTER TABLE private_publications ADD COLUMN IF NOT EXISTS resumes jsonb;
-- The agent writes a reply about its change once it saw the push, so none waits for one anymore.
UPDATE plugin_actions SET status='dismissed' WHERE status='pending' AND awaits IS NOT NULL;
-- For a day, the push itself said the replies that had waited for it. They belong to the answer.
UPDATE task_events c SET payload=c.payload||jsonb_build_object(
  'summary',regexp_replace(c.payload->>'summary',E'\\s*Once this is pushed, I’ll show you a reply to [^\\n]*$','')
    ||E'\n\n'||(p.payload#>>'{proposal,text}'),
  'proposalOffer',p.payload#>'{proposal,offer}')
FROM task_events p
WHERE p.type='publication' AND p.payload?'proposal' AND c.task_id=p.task_id AND c.seq=(
  SELECT max(e.seq) FROM task_events e
  WHERE e.task_id=p.task_id AND e.type='task.completed' AND e.seq<p.seq);
UPDATE task_events SET payload=payload-'proposal' WHERE type='publication' AND payload?'proposal';
