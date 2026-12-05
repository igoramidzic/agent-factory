CREATE TABLE users (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email        text NOT NULL,
  display_name text NOT NULL,
  is_admin     boolean NOT NULL DEFAULT false,
  scm_logins   jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE api_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name         text NOT NULL,
  token_hash   text NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);
CREATE INDEX api_tokens_user_idx ON api_tokens (user_id);

CREATE TABLE tlas (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key         text NOT NULL UNIQUE CHECK (key ~ '^[A-Z]{3}$'),
  name        text NOT NULL,
  description text NOT NULL DEFAULT '',
  settings    jsonb NOT NULL DEFAULT '{}'::jsonb,
  active      boolean NOT NULL DEFAULT true
);

CREATE TABLE tla_members (
  tla_id  uuid NOT NULL REFERENCES tlas (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  PRIMARY KEY (tla_id, user_id)
);
CREATE INDEX tla_members_user_idx ON tla_members (user_id);

CREATE TABLE repos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tla_id         uuid NOT NULL REFERENCES tlas (id),
  name           text NOT NULL,
  slug           text NOT NULL,
  scm_provider   text NOT NULL,
  description    text NOT NULL DEFAULT '',
  aliases        text[] NOT NULL DEFAULT '{}',
  default_branch text,
  setup          jsonb,
  verify         jsonb,
  sandbox_image  text,
  read_only      boolean NOT NULL DEFAULT false,
  active         boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX repos_tla_name_key ON repos (tla_id, lower(name));

CREATE TABLE tasks (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id     uuid NOT NULL REFERENCES users (id),
  tla_id           uuid REFERENCES tlas (id),
  repo_id          uuid REFERENCES repos (id),
  prompt           text NOT NULL,
  title            text NOT NULL,
  status           text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'awaiting_input', 'completed', 'failed', 'cancelled')),
  phase            text NOT NULL DEFAULT 'resolve'
    CHECK (phase IN ('resolve', 'implement', 'review', 'publish', 'done')),
  options          jsonb NOT NULL DEFAULT '{}'::jsonb,
  state            jsonb,
  result           jsonb,
  error            text,
  cancel_requested boolean NOT NULL DEFAULT false,
  attempts         integer NOT NULL DEFAULT 0,
  locked_by        text,
  lease_expires_at timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  started_at       timestamptz,
  finished_at      timestamptz
);
CREATE INDEX tasks_claim_idx ON tasks (created_at) WHERE status = 'queued';
CREATE INDEX tasks_lease_idx ON tasks (lease_expires_at) WHERE status = 'running';
CREATE INDEX tasks_requester_idx ON tasks (requester_id, created_at DESC);

CREATE TABLE task_events (
  seq        bigserial PRIMARY KEY,
  task_id    uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  type       text NOT NULL,
  payload    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX task_events_task_idx ON task_events (task_id, seq);

CREATE TABLE input_requests (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id     uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('repo_confirmation', 'escalation')),
  question    text NOT NULL,
  options     jsonb NOT NULL DEFAULT '[]'::jsonb,
  details     jsonb,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'answered', 'cancelled')),
  answer      jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz
);
CREATE UNIQUE INDEX input_requests_one_pending_key ON input_requests (task_id)
  WHERE status = 'pending';
CREATE INDEX input_requests_task_idx ON input_requests (task_id, kind, answered_at DESC);

CREATE TABLE task_checkpoints (
  task_id    uuid PRIMARY KEY REFERENCES tasks (id) ON DELETE CASCADE,
  base_sha   text NOT NULL,
  patch      text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
