-- Review content has a stricter read boundary than ordinary task history.
-- The task owns the lease and event sequence. Only Reviews can hydrate a turn.
CREATE TABLE private_reviews (
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  turn integer NOT NULL,
  requester_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  scope jsonb NOT NULL,
  pin jsonb NOT NULL,
  question text NOT NULL,
  answer jsonb,
  PRIMARY KEY(task_id,turn),
  UNIQUE(requester_id,request_id)
);
CREATE INDEX private_review_scope ON private_reviews(requester_id,scope);
