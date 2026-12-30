-- Test chats that are held with the real chat service, to see whether everything in it works. Nothing
-- in these tables is about a chat of a person.
CREATE TABLE runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  started_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- One that fails is tried again, up to this often in all.
  tries integer NOT NULL CHECK (tries BETWEEN 1 AND 5),
  -- The commit of the app that is tested, as far as that is known.
  revision text,
  -- A terminal holds it, and nobody else does, until then or until it says so again. Null: it is for
  -- the process of the admin app.
  held_until timestamptz,
  -- No test chat starts while this is set. Someone stopped it, a provider lets nobody in, so that the
  -- next one would fail as well, or whatever ran it was closed.
  stopped_at timestamptz,
  stopped_because text CHECK (stopped_because IN ('person', 'limit', 'key', 'closed'))
);

-- One model in one test chat, once.
CREATE TABLE trials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  position integer NOT NULL,
  model text NOT NULL,
  test text NOT NULL,
  repeat integer NOT NULL DEFAULT 1,
  -- `failed` says nothing about the app or the model, so it does not count.
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  -- Why it `failed`, or was put back in line.
  reason text CHECK (reason IN ('provider', 'unknown_model', 'needs', 'no_test', 'unknown')),
  attempts integer NOT NULL DEFAULT 0,
  due_at timestamptz NOT NULL DEFAULT now(),
  claim uuid,
  lease_until timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  -- Of a test chat that is `done`.
  result text CHECK (result IN ('passed', 'error', 'behavior')),
  breach boolean NOT NULL DEFAULT false,
  -- Each check in words, with what was seen in its place if it does not hold.
  checks jsonb NOT NULL DEFAULT '[]',
  errors text[] NOT NULL DEFAULT '{}',
  -- What was said and done, for whoever looks into it.
  evidence jsonb,
  -- Tells apart what the test chat asked for at one time and another.
  version text,
  seconds real,
  input_tokens integer NOT NULL DEFAULT 0,
  -- Part of them.
  cached_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  -- Of attempts that came to nothing.
  lost_tokens integer NOT NULL DEFAULT 0
);
CREATE INDEX trials_run ON trials(run_id, position);
CREATE INDEX trials_queue ON trials(due_at) WHERE status IN ('queued', 'running');
