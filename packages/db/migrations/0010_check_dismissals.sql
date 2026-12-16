-- A conflict or security check belongs to one specific revision. Retain the
-- original note table so older clients can still dismiss and undo feedback.
CREATE TABLE suggestion_check_dismissals (
  user_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  project   text NOT NULL,
  mr_number bigint NOT NULL CHECK (mr_number > 0),
  kind      text NOT NULL CHECK (kind IN ('conflict', 'security')),
  revision  text NOT NULL CHECK (char_length(revision) BETWEEN 1 AND 256),
  PRIMARY KEY (user_id, project, mr_number, kind, revision)
);
