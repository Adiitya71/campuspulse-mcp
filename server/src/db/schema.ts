/**
 * SQLite schema. Timestamps are ISO-8601 UTC strings (`YYYY-MM-DDTHH:mm:ss.sssZ`),
 * which sort lexicographically in time order, so range queries work on plain text columns.
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  name          TEXT    NOT NULL,
  email         TEXT    NOT NULL UNIQUE,
  role          TEXT    NOT NULL CHECK (role IN ('student','organizer','admin')),
  api_key_hash  TEXT    NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS venues (
  id        INTEGER PRIMARY KEY,
  name      TEXT    NOT NULL UNIQUE,
  indoor    INTEGER NOT NULL CHECK (indoor IN (0,1)),
  capacity  INTEGER NOT NULL CHECK (capacity > 0),
  lat       REAL    NOT NULL,
  lon       REAL    NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id            INTEGER PRIMARY KEY,
  title         TEXT    NOT NULL,
  description   TEXT    NOT NULL DEFAULT '',
  category      TEXT    NOT NULL CHECK (category IN ('tech','cultural','sports','workshop','placement')),
  venue_id      INTEGER NOT NULL REFERENCES venues(id) ON DELETE RESTRICT,
  starts_at     TEXT    NOT NULL,
  ends_at       TEXT    NOT NULL,
  capacity      INTEGER NOT NULL CHECK (capacity > 0),
  organizer_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  outdoor       INTEGER NOT NULL CHECK (outdoor IN (0,1)),
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS idx_events_starts_at ON events(starts_at);
CREATE INDEX IF NOT EXISTS idx_events_venue_time ON events(venue_id, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_events_organizer ON events(organizer_id);
CREATE INDEX IF NOT EXISTS idx_events_category ON events(category);

CREATE TABLE IF NOT EXISTS registrations (
  id          INTEGER PRIMARY KEY,
  event_id    INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TEXT    NOT NULL,
  UNIQUE (event_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_registrations_user ON registrations(user_id);

CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY,
  ts         TEXT    NOT NULL,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  tool       TEXT    NOT NULL,
  args_json  TEXT    NOT NULL,
  outcome    TEXT    NOT NULL,
  request_id TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts);
`;
