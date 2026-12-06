-- The isle host serves data by its hash (/d/<hash>) to any isle that binds the same bytes; this finds the datasets with a hash.
CREATE INDEX IF NOT EXISTS datasets_blob ON datasets(blob) WHERE deleted_at IS NULL;
