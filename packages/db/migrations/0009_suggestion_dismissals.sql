-- A suggestion can precede connecting the project or creating a task. Store
-- only the GitLab identifiers, one row per dismissal so undo is independent.
CREATE TABLE suggestion_dismissals (
  user_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  project   text NOT NULL,
  mr_number bigint NOT NULL CHECK (mr_number > 0),
  note_id   bigint NOT NULL CHECK (note_id > 0),
  PRIMARY KEY (user_id, project, mr_number, note_id)
);
