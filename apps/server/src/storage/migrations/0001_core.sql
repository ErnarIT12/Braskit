CREATE TABLE events (
  position INTEGER PRIMARY KEY,
  stream TEXT NOT NULL,
  type TEXT NOT NULL,
  version INTEGER NOT NULL,
  data TEXT NOT NULL,
  command_id TEXT NOT NULL,
  occurred_at INTEGER NOT NULL
);
CREATE INDEX events_stream ON events(stream);

CREATE TABLE command_receipts (
  command_id TEXT PRIMARY KEY NOT NULL,
  type TEXT NOT NULL,
  outcome TEXT NOT NULL,
  position INTEGER,
  result TEXT,
  code TEXT,
  message TEXT,
  received_at INTEGER NOT NULL
);

CREATE TABLE outbox (
  id INTEGER PRIMARY KEY,
  lane TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  next_attempt_at INTEGER NOT NULL,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX outbox_due ON outbox(status, next_attempt_at);
CREATE INDEX outbox_lane ON outbox(lane, id);

CREATE TABLE projection_rows (
  row_id INTEGER PRIMARY KEY,
  collection TEXT NOT NULL,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  UNIQUE(collection, id)
);

CREATE TABLE server_instance(id INTEGER PRIMARY KEY CHECK(id = 1), pid INTEGER NOT NULL, started_at INTEGER NOT NULL);
