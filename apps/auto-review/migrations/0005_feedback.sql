-- What people made of the findings, and what became of these once their request was merged. All of it
-- is for reports: no review reads any of it.

-- How the request ended, as it was read an hour after that. Null: it is open, or was not read yet.
ALTER TABLE reviews ADD COLUMN ended text CHECK (ended IN ('merged', 'closed'));
-- Its last commit then.
ALTER TABLE reviews ADD COLUMN final_sha text;

-- What wrote it: the model, and what identifies the instructions that it had.
ALTER TABLE findings ADD COLUMN model text;
ALTER TABLE findings ADD COLUMN reviewer text;
-- The last commit at which a review found it still open.
ALTER TABLE findings ADD COLUMN seen_sha text;
-- Who took it out of 'open': a review that looked at the code, or a person who resolved its thread.
ALTER TABLE findings ADD COLUMN settled_by text CHECK (settled_by IN ('review', 'person'));
-- All reactions to its comment, such as {"thumbsup": 2}, and how often people answered below it.
ALTER TABLE findings ADD COLUMN reactions jsonb NOT NULL DEFAULT '{}';
ALTER TABLE findings ADD COLUMN replies integer NOT NULL DEFAULT 0;
-- What the merged code did about it: it took the suggested lines, solved it in another way, or did
-- nothing. Null: nobody looked, or a review had settled it before.
ALTER TABLE findings ADD COLUMN solved text CHECK (solved IN ('suggestion', 'code', 'no'));
-- What people said about it. Null: nobody answered, or nobody had to look.
ALTER TABLE findings ADD COLUMN answer text
  CHECK (answer IN ('agreed', 'later', 'wrong', 'intended', 'minor', 'other'));
-- What decided the last two, in a model's words. Null: no model had to look.
ALTER TABLE findings ADD COLUMN because text;

UPDATE findings SET settled_by='review' WHERE state='fixed';
UPDATE findings f SET seen_sha=coalesce(
    CASE WHEN f.state='open' THEN r.reviewed_sha END, f.place->'diff'->>'head')
  FROM reviews r WHERE r.id=f.review_id;
-- Requests that have ended are read once more, for how they did.
UPDATE reviews SET feedback_at=now() WHERE closed_at IS NOT NULL AND reviewed_at IS NOT NULL;
