-- One shared demo project. Sample teammates have no factory identity or credentials.
CREATE TABLE jira_people (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  sample_name text,
  CHECK ((user_id IS NULL) <> (sample_name IS NULL))
);

CREATE TABLE jira_issues (
  id integer GENERATED ALWAYS AS IDENTITY (START WITH 101) PRIMARY KEY,
  summary text NOT NULL,
  label text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  kind text NOT NULL DEFAULT 'Task' CHECK (kind IN ('Story','Bug','Task')),
  priority text NOT NULL DEFAULT 'Medium' CHECK (priority IN ('High','Medium','Low')),
  status text NOT NULL CHECK (status IN ('New','Refinement ready','In refinement','Ready','In progress','In review','In validation','Done')),
  assignee uuid REFERENCES jira_people(id) ON DELETE SET NULL,
  reporter uuid REFERENCES jira_people(id) ON DELETE SET NULL,
  revision integer NOT NULL DEFAULT 1,
  rank numeric NOT NULL DEFAULT 0
);

CREATE TABLE jira_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issue_id integer NOT NULL REFERENCES jira_issues(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  author uuid REFERENCES jira_people(id) ON DELETE SET NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  nonce uuid,
  UNIQUE(author, nonce),
  reply_to uuid UNIQUE REFERENCES jira_comments(id),
  -- Retain the receipt even after a factory task is deleted.
  task_id uuid UNIQUE
);
CREATE INDEX jira_comments_issue ON jira_comments(issue_id, created_at);

INSERT INTO jira_people(sample_name) VALUES ('Maya Chen'), ('Eli Brooks'), ('Sam Rivera'), ('Priya Shah');
INSERT INTO jira_issues(summary, description, status, kind, priority, assignee)
SELECT title, details, stage, kind, urgency, (SELECT id FROM jira_people WHERE sample_name=seed.owner) FROM (VALUES
 ('Remember the last workspace','Restore the most recently opened workspace after sign-in. Fall back to the workspace list when access changes.','Ready','Story','Medium','Maya Chen'),
 ('Fix duplicate email alerts','Deliver one email per event, even when the notification worker retries. Add a regression test.','Ready','Bug','High',NULL),
 ('Add keyboard shortcuts to search','Open search with Cmd+K or Ctrl+K and return focus on Escape.','Ready','Task','Low','Priya Shah'),
 ('Build a project activity feed','Show the latest changes first and include the actor and timestamp for each entry.','In progress','Story','High','Eli Brooks'),
 ('Keep filters when navigating back','Preserve the previous selection after opening an item and returning to the list.','In progress','Bug','Medium','Sam Rivera'),
 ('Export usage reports as CSV','Include the date range in the file name and quote cells containing commas.','In progress','Task','Medium',NULL),
 ('Show upload progress for attachments','Show a progress bar for each file and allow cancelling a pending upload.','In review','Story','Medium','Priya Shah'),
 ('Update navigation labels','Use consistent workspace names in the sidebar and page titles.','In review','Task','Low','Maya Chen'),
 ('Resolve timezone offset in reports','Check date boundaries in UTC and local time, including daylight saving changes.','In validation','Bug','High','Eli Brooks'),
 ('Add an empty state for saved views','Explain how to save the first view when the list is empty.','In validation','Task','Medium','Sam Rivera'),
 ('Archive inactive projects','Hide archived projects from the default list and allow restoring them.','Done','Story','Medium','Maya Chen'),
 ('Improve sign-in error messages','Offer a retry for temporary failures without showing internal errors.','Done','Task','Low','Eli Brooks'),
 ('Support bulk issue updates','Define the fields that can change together and how to report partial failures.','In refinement','Story','Medium','Sam Rivera'),
 ('Add a weekly digest','Let people choose which updates to receive.','In refinement','Task','Low',NULL),
 ('Investigate slow dashboard loads','Measure the first load and document the slowest queries.','Refinement ready','Task','High',NULL),
 ('Design a directory of teams','Include search and membership information.','Refinement ready','Story','Medium','Priya Shah'),
 ('Pin favorite projects','Let people pin a project to the top of their list.','New','Story','Low',NULL),
 ('Fix clipped tooltips on small screens','Reposition tooltips near the edge of the viewport.','New','Bug','Medium',NULL),
 ('Document local setup','Add a quick start with prerequisites and a verification step.','New','Task','Medium','Maya Chen')
) AS seed(title,details,stage,kind,urgency,owner);

UPDATE jira_issues SET label=CASE
  WHEN id IN (101,105,108,111,117) THEN 'Workspace'
  WHEN id IN (102,114) THEN 'Notifications'
  WHEN id IN (104,106,109,115) THEN 'Reporting'
  WHEN id IN (103,107,110,118) THEN 'Experience'
  ELSE 'Platform' END;
-- Backfill and signups use the same mapping. Read display names from users so
-- sign-in changes never create a second persona or reset assigned work.
CREATE FUNCTION jira_add_person() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
  INSERT INTO jira_people(id,user_id) VALUES (NEW.id,NEW.id);
  INSERT INTO jira_issues(summary,description,status,assignee,reporter,rank)
  VALUES ('Review onboarding for ' || NEW.display_name,
          'Check the getting started guide and clarify the first setup step. Verify all examples against the repository.',
          'Ready',NEW.id,NEW.id,-extract(epoch FROM clock_timestamp()));
  RETURN NEW;
END;
$$;
CREATE TRIGGER jira_signup AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION jira_add_person();
INSERT INTO jira_people(id,user_id) SELECT id,id FROM users;
INSERT INTO jira_issues(summary,description,status,assignee,reporter)
SELECT 'Review onboarding for ' || display_name,
       'Check the getting started guide and clarify the first setup step. Verify all examples against the repository.',
       'Ready',id,id FROM users;
UPDATE jira_issues SET rank=id;
