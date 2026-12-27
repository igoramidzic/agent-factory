-- What the repositories of a group are, what is in them and which names they share. The job in
-- apps/codebase-index writes these tables, and the chats only read them. They hold names, words and
-- places, and no source text. They are in a schema of their own, which the connection names.
CREATE TABLE repositories (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider text NOT NULL CHECK (provider IN ('github', 'gitlab')),
  -- The host's ID of the repository stays when it moves. Its path does not, so for a moment two
  -- of them can have the same one.
  host_id text NOT NULL,
  slug text NOT NULL,
  description text NOT NULL DEFAULT '',
  topics text[] NOT NULL DEFAULT '{}',
  -- The default branch and its commit when the host last listed it. Null: it is empty.
  branch text,
  head text,
  listed_at timestamptz NOT NULL,

  -- What was read: the listed commit, the one that was fetched for it, and by which analysis.
  read_head text,
  sha text,
  version integer,
  read_at timestamptz,
  -- The job that reads it now, and how often it was tried without success.
  claim uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  attempted_at timestamptz,
  failure text,

  -- Its readme, owners, languages and the like.
  facts jsonb NOT NULL DEFAULT '{}',
  -- What a model says about it, what it went by, and what had been read when it was last asked.
  summary text NOT NULL DEFAULT '',
  summary_key text,
  summary_of timestamptz,
  -- A: its name. B: its description and topics. C: its summary. D: its readme.
  about tsvector NOT NULL DEFAULT '',
  -- Every word of its files. How many repositories have a word says how much it tells.
  words tsvector NOT NULL DEFAULT '',
  UNIQUE (provider, host_id)
);
CREATE INDEX repositories_slug ON repositories(lower(slug));
CREATE INDEX repositories_about ON repositories USING gin(about);
CREATE INDEX repositories_words ON repositories USING gin(words);

CREATE TABLE files (
  repository_id bigint NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  path text NOT NULL,
  -- The types and functions that it declares, and the line of each.
  names text[] NOT NULL DEFAULT '{}',
  lines integer[] NOT NULL DEFAULT '{}',
  -- How much it counts that something is found here: least in a test, of which only the names are.
  weight real NOT NULL DEFAULT 1,
  -- A: what it is called and declares. B: its folders. D: the other words of its text.
  words tsvector NOT NULL
);
CREATE INDEX files_repository ON files(repository_id);
CREATE INDEX files_words ON files USING gin(words);

-- The names that a repository provides or uses. Two repositories are linked where one uses what
-- the other provides. That is looked up and never stored, so reading one changes no other.
CREATE TABLE links (
  repository_id bigint NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('provides', 'uses')),
  kind text NOT NULL CHECK (kind IN ('package', 'service', 'endpoint', 'topic', 'table', 'image',
    'project')),
  -- The form that all spellings of the name have in common. Byte by byte, so that the start of a
  -- key finds a range of the index.
  key text COLLATE "C" NOT NULL,
  -- As it is written there.
  name text NOT NULL,
  -- Such as the version of a package.
  detail text NOT NULL DEFAULT '',
  -- The first files that say so, with a line each, and how many there are.
  places jsonb NOT NULL DEFAULT '[]',
  files integer NOT NULL DEFAULT 0,
  words tsvector NOT NULL
);
CREATE INDEX links_repository ON links(repository_id);
CREATE INDEX links_key ON links(kind, key, role);
CREATE INDEX links_words ON links USING gin(words);

-- One row for each time the job ran.
CREATE TABLE runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at timestamptz NOT NULL DEFAULT now(),
  -- Its last sign of life. One without an end that has been silent for minutes was killed.
  seen_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  -- How many repositories the hosts listed, and how many of them were read, could not be read, are
  -- gone and were summed up. They count up while it runs.
  listed integer NOT NULL DEFAULT 0,
  read integer NOT NULL DEFAULT 0,
  failed integer NOT NULL DEFAULT 0,
  removed integer NOT NULL DEFAULT 0,
  summarized integer NOT NULL DEFAULT 0,
  -- Still to be read.
  waiting integer NOT NULL DEFAULT 0,
  problem text
);
