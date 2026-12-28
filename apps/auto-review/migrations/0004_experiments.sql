-- The reviewer with one model or another, on test cases whose bugs are known. Nothing in these tables
-- is about a real request.
CREATE TABLE experiments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  -- `reviews`: models review, and a judge grades what they find. `judges`: models grade findings whose
  -- grade is known, which shows how far each can be trusted with that.
  kind text NOT NULL CHECK (kind IN ('reviews', 'judges')),
  -- The model that grades. Null for `judges`.
  judge text,
  started_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- No trial starts once those before it have used this many tokens.
  token_limit bigint,
  -- No trial runs while this is set. Someone stopped it, its tokens are used up, a provider lets
  -- nobody in, so that the next trial would fail as well, or the app that ran it was closed.
  stopped_at timestamptz,
  stopped_because text CHECK (stopped_because IN ('person', 'tokens', 'limit', 'key', 'closed'))
);

-- One model on one case, once.
CREATE TABLE trials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id uuid NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
  -- They run in this order: each model on each case once, before any does one again.
  position integer NOT NULL,
  model text NOT NULL,
  effort text,
  case_id text NOT NULL,
  repeat integer NOT NULL,
  -- `done` can also be without a result, which counts as one that found nothing. `failed` says
  -- nothing about the model, so it does not count.
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  -- Why it is `done` without a result, or `failed`, or was put back in line.
  reason text CHECK (reason IN ('time', 'steps', 'size', 'refused', 'invalid', 'provider',
    'unknown_model', 'judge', 'no_case', 'unknown')),
  attempts integer NOT NULL DEFAULT 0,
  due_at timestamptz NOT NULL DEFAULT now(),
  claim uuid,
  lease_until timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  -- The case as it was then: its version, lines, size and bugs. It can change afterwards.
  tested jsonb,
  -- What the review said besides its findings. It is kept before anybody grades it.
  review jsonb,
  -- Tells apart what models were told: the reviewer's instructions, and those of the judge.
  reviewer_version text,
  judge_version text,
  seconds real,
  input_tokens integer NOT NULL DEFAULT 0,
  -- Part of them.
  cached_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  -- The same for the judge, whatever model it is.
  judge_input_tokens integer NOT NULL DEFAULT 0,
  judge_cached_tokens integer NOT NULL DEFAULT 0,
  judge_output_tokens integer NOT NULL DEFAULT 0,
  -- Of tries that came to nothing. They only count towards the limit.
  lost_tokens integer NOT NULL DEFAULT 0,
  UNIQUE (experiment_id, position)
);
CREATE INDEX trials_queue ON trials(experiment_id, position) WHERE status IN ('queued', 'running');
CREATE INDEX trials_case ON trials(case_id);

CREATE TABLE trial_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trial_id uuid NOT NULL REFERENCES trials(id) ON DELETE CASCADE,
  position integer NOT NULL,
  severity text CHECK (severity IN ('high', 'medium', 'low')),
  title text NOT NULL,
  problem text NOT NULL,
  fix text,
  path text NOT NULL,
  line integer NOT NULL,
  -- For `judges`: the bug that it reports, or why it is wrong.
  known jsonb,
  -- What the judge made of it. Null: nothing yet.
  verdict text CHECK (verdict IN ('found', 'real', 'false', 'unclear')),
  bugs text[] NOT NULL DEFAULT '{}',
  because text,
  -- What a person made of it, which counts in place of that.
  ruling text CHECK (ruling IN ('found', 'real', 'false')),
  ruled_bugs text[] NOT NULL DEFAULT '{}',
  ruled_because text,
  ruled_by text,
  ruled_at timestamptz,
  UNIQUE (trial_id, position)
);

-- What the service says about itself each minute, for those who cannot read its environment. One row.
CREATE TABLE settings (
  one boolean PRIMARY KEY DEFAULT true CHECK (one),
  -- What it reviews real requests with.
  model text NOT NULL,
  effort text NOT NULL,
  -- Trials that it runs at once. 0: none.
  experiments integer NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now()
);
