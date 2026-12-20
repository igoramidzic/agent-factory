-- Requester-reviewed notes for the agent. Never evaluate these as a setup script.
ALTER TABLE workspace_environments ADD COLUMN instructions text
    CHECK (char_length(btrim(instructions)) BETWEEN 1 AND 2000);
