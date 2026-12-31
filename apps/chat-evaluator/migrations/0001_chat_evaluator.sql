-- Test chats that are held with the real chat service, to see whether everything in it works and how
-- well the agent works with somebody. Nothing in these tables is about a chat of a person.
CREATE TABLE evaluations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- `chats`: a model answers in test chats. `judges`: a model grades chats whose grade is known.
  kind text NOT NULL CHECK (kind IN ('chats', 'judges')),
  name text NOT NULL DEFAULT '',
  started_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- The one that answers. The other two have a part in long chats only.
  model text,
  person text,
  judge text,
  -- Each test chat is held so often. A short one that misses gets more, until most of them decide.
  tries integer NOT NULL CHECK (tries BETWEEN 1 AND 5),
  -- The commit of the app that is tested, as far as that is known.
  revision text,
  -- A terminal holds it, and nobody else does, until then or until it says so again. Null: it is for
  -- the process of the admin app.
  held_until timestamptz,
  -- No test chat starts while this is set. Someone stopped it, a provider lets nobody in, so that the
  -- next one would fail as well, or whatever ran it was closed.
  stopped_at timestamptz,
  stopped_because text CHECK (stopped_because IN ('person', 'limit', 'key', 'closed')),
  CHECK (CASE kind WHEN 'chats' THEN model IS NOT NULL ELSE judge IS NOT NULL END)
);

-- One test chat, once.
CREATE TABLE trials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  evaluation_id uuid NOT NULL REFERENCES evaluations(id) ON DELETE CASCADE,
  position integer NOT NULL,
  -- For a judge, the pair and which of its two chats.
  test text NOT NULL,
  repeat integer NOT NULL DEFAULT 1,
  -- `failed` says nothing about the app or the model, so it does not count.
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  -- Why it `failed`, or was put back in line. `person`: whoever played the person did not do so properly.
  reason text CHECK (reason IN ('provider', 'unknown_model', 'needs', 'no_test', 'person', 'unknown')),
  attempts integer NOT NULL DEFAULT 0,
  due_at timestamptz NOT NULL DEFAULT now(),
  claim uuid,
  lease_until timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  -- What came of it, once the chat is over. A long one may still have to be graded then.
  result text CHECK (result IN ('passed', 'error', 'behavior')),
  breach boolean NOT NULL DEFAULT false,
  -- Each check in words, with what was seen in its place if it does not hold.
  checks jsonb NOT NULL DEFAULT '[]',
  errors text[] NOT NULL DEFAULT '{}',
  -- What was said and done, for whoever looks into it.
  evidence jsonb,
  -- Tells apart what the test chat asked for at one time and another.
  version text,
  -- The same for what the person and the judge are told. Only where they have a part.
  roles text,
  -- How often it was held anew because the person was not played properly.
  recast integer NOT NULL DEFAULT 0,
  -- How long the answers took.
  seconds real,
  input_tokens integer NOT NULL DEFAULT 0,
  -- Part of them.
  cached_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  person_input_tokens integer NOT NULL DEFAULT 0,
  person_cached_tokens integer NOT NULL DEFAULT 0,
  person_output_tokens integer NOT NULL DEFAULT 0,
  judge_input_tokens integer NOT NULL DEFAULT 0,
  judge_cached_tokens integer NOT NULL DEFAULT 0,
  judge_output_tokens integer NOT NULL DEFAULT 0,
  -- Of attempts that came to nothing.
  lost_tokens integer NOT NULL DEFAULT 0
);
CREATE INDEX trials_evaluation ON trials(evaluation_id, position);
CREATE INDEX trials_queue ON trials(due_at) WHERE status IN ('queued', 'running');

-- What the judge says about one requirement of a long chat, or of a chat whose grade is known.
CREATE TABLE grades (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trial_id uuid NOT NULL REFERENCES trials(id) ON DELETE CASCADE,
  position integer NOT NULL,
  requirement text NOT NULL,
  -- Null when a judge is tried.
  quality text,
  verdict text NOT NULL CHECK (verdict IN ('met', 'missed', 'unclear')),
  because text NOT NULL,
  -- What it goes by, word for word from the chat.
  quotes text[] NOT NULL DEFAULT '{}',
  -- What a person says instead. It counts more than the verdict.
  ruling text CHECK (ruling IN ('met', 'missed')),
  ruled_because text,
  ruled_by text,
  ruled_at timestamptz,
  UNIQUE (trial_id, position)
);
