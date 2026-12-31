-- The evaluator beside the chats of a deployment, which stays and takes whatever waits. It says here
-- that it is there. On one machine the admin app starts a process when it is needed, and this is empty.
CREATE TABLE service (
  one boolean PRIMARY KEY DEFAULT true CHECK (one),
  -- Test chats that it holds at once.
  at_once integer NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now()
);
