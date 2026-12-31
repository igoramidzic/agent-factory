-- An evaluation is about one model now. Any two of them can be compared afterwards.
ALTER TABLE evaluations ADD COLUMN model text, ADD COLUMN effort text;

-- One without a trial has nothing in it, and nobody could say what it was about.
DELETE FROM evaluations e WHERE NOT EXISTS (SELECT FROM trials t WHERE t.evaluation_id=e.id);

UPDATE evaluations e SET model=t.model,effort=t.effort FROM trials t
WHERE t.evaluation_id=e.id
  AND t.position=(SELECT min(position) FROM trials WHERE evaluation_id=e.id);

-- Where several models shared one, each of the others gets its own, which is the same in all else.
WITH others AS MATERIALIZED (
  SELECT gen_random_uuid() AS id,o.* FROM (
    SELECT t.evaluation_id,t.model,t.effort FROM trials t JOIN evaluations e ON e.id=t.evaluation_id
    WHERE (t.model,t.effort) IS DISTINCT FROM (e.model,e.effort)
    GROUP BY 1,2,3) o
), added AS (
  INSERT INTO evaluations(id,name,kind,judge,started_by,created_at,token_limit,stopped_at,
    stopped_because,model,effort)
  SELECT o.id,e.name,e.kind,e.judge,e.started_by,e.created_at,e.token_limit,e.stopped_at,
    e.stopped_because,o.model,o.effort
  FROM others o JOIN evaluations e ON e.id=o.evaluation_id
)
UPDATE trials t SET evaluation_id=o.id FROM others o
WHERE t.evaluation_id=o.evaluation_id AND (t.model,t.effort) IS NOT DISTINCT FROM (o.model,o.effort);

-- What all of them together could use is shared out, or they could use several times as much.
UPDATE evaluations e SET token_limit=greatest(1,e.token_limit/s.models)
FROM (SELECT id,count(*) OVER (PARTITION BY name,kind,judge,started_by,created_at) AS models
  FROM evaluations) s
WHERE s.id=e.id AND s.models>1 AND e.token_limit IS NOT NULL;

ALTER TABLE evaluations ALTER COLUMN model SET NOT NULL;
