CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  lon REAL NOT NULL,
  lat REAL NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('smoking','smell')),
  frequency TEXT NOT NULL CHECK (frequency IN ('often','sometimes')),
  observed TEXT NOT NULL,
  periods TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 120),
  author TEXT NOT NULL,
  created INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX reports_observed ON reports (observed, created);
CREATE INDEX reports_author ON reports (author, created);
CREATE TABLE votes (
  report_id TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  voter TEXT NOT NULL,
  PRIMARY KEY (report_id, voter)
);
