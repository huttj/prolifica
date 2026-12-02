-- How a comment was made: NULL when a person typed it, 'page' when the isle's page made it with
-- prolifica.chat(text) (a button the viewer clicked, for example "Do it"), as a request for an agent.
ALTER TABLE marks ADD COLUMN via TEXT;
