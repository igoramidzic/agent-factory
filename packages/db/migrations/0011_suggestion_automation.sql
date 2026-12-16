CREATE TABLE suggestion_automation (
  user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  kinds text[] NOT NULL CHECK (kinds <@ ARRAY['comment','conflict','security']),
  next_check timestamptz NOT NULL DEFAULT now()
);

-- Keep attempts separate from dismissals so manual retries remain available.
CREATE TABLE suggestion_starts (
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  project text NOT NULL,
  mr_number bigint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('comment','conflict','security')),
  revision text NOT NULL,
  PRIMARY KEY (user_id, project, mr_number, kind, revision)
);
