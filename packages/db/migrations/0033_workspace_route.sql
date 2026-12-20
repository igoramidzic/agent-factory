-- The conversation ID is its workspace ID. Store the resolved route on that
-- task so every turn, execution and publication uses the same destination.
-- A constant default covers earlier rows and rolling upgrades without
-- rewriting task history. Public box tasks do not consume this field.
ALTER TABLE tasks ADD COLUMN workspace_route jsonb NOT NULL
    DEFAULT '{"target":"managed","strategy":"isolated"}'::jsonb
    CONSTRAINT supported_workspace_route CHECK (
        workspace_route = '{"target":"managed","strategy":"isolated"}'::jsonb
    );
