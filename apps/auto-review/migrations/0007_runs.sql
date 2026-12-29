-- Every try to review a request. `reviews` only has how the latest one stands, and the next push takes
-- its place. All of it is for reports: no review reads any of it.
CREATE TABLE runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  -- `done`: its findings are on the request. `unchanged`: there was nothing new to read, such as after
  -- a rebase. `failed`: no other try comes before the next push. `retried`: one does. `superseded`: the
  -- request moved on while it ran.
  outcome text NOT NULL CHECK (outcome IN ('done', 'unchanged', 'failed', 'retried', 'superseded')),
  -- Why it is `failed` or `retried`, as in `reviews`.
  reason text,
  -- When its request got in line. The tries of one push share it.
  queued_at timestamptz NOT NULL,
  -- Null: it was before auto review kept this.
  started_at timestamptz,
  ended_at timestamptz NOT NULL DEFAULT now(),
  model text,
  -- The findings that it posted.
  findings integer NOT NULL DEFAULT 0,
  -- What the model used, also where nothing came of it. Null: it was before auto review kept this.
  input_tokens integer,
  -- Part of them.
  cached_tokens integer,
  output_tokens integer
);
CREATE INDEX runs_ended ON runs(ended_at);
CREATE INDEX runs_review ON runs(review_id);

-- What is still known of the time before: how the latest review of each request ended.
INSERT INTO runs(review_id,outcome,reason,queued_at,started_at,ended_at,model,findings)
SELECT r.id,r.status,r.reason,r.queued_at,r.started_at,
  CASE r.status WHEN 'done' THEN r.reviewed_at ELSE r.due_at END,r.model,
  CASE r.status WHEN 'done' THEN (SELECT count(*) FROM findings f WHERE f.review_id=r.id
    AND f.thread IS NOT NULL
    AND f.created_at>=coalesce(r.started_at,r.reviewed_at-interval '20 minutes')) ELSE 0 END
FROM reviews r WHERE r.status='failed' OR r.status='done' AND r.reviewed_at IS NOT NULL;
