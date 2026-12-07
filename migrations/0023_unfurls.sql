-- Link previews (GET /api/unfurl): what a web page says about itself (Open Graph tags, else <title> and the
-- meta description), read once and kept. url is the address asked for (no #fragment). A failure keeps error
-- and counts failures; the copy of the page's image is in R2 at unfurl/<sha256 of url>, with image_type and image_at.
CREATE TABLE IF NOT EXISTS unfurls (
  url TEXT PRIMARY KEY,
  final_url TEXT,
  title TEXT,
  description TEXT,
  site_name TEXT,
  image_url TEXT,
  error TEXT,
  failures INTEGER NOT NULL DEFAULT 0,
  fetched_at INTEGER NOT NULL,
  image_type TEXT,
  image_size INTEGER,
  image_error TEXT,
  image_failures INTEGER NOT NULL DEFAULT 0,
  image_at INTEGER
);
