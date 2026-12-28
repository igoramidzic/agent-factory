-- The model that last read the request. A finding keeps its own, but a review without any says nothing
-- of it. Null: it was reviewed before this was kept, or never.
ALTER TABLE reviews ADD COLUMN model text;
