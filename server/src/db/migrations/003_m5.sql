-- M5: waitlist, check-in, notification preferences + outbox queue, idempotency keys, optimistic locking,
-- calendar feed tokens, weather-alert de-duplication, and soft account deletion.
CREATE TABLE waitlist (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id    INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TEXT    NOT NULL,
  UNIQUE (event_id, user_id)
);

CREATE TABLE checkins (
  event_id    INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  checked_at  TEXT    NOT NULL,
  by_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (event_id, user_id)
);

CREATE TABLE notification_prefs (
  user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  in_app       INTEGER NOT NULL DEFAULT 1 CHECK (in_app IN (0,1)),
  email        INTEGER NOT NULL DEFAULT 1 CHECK (email IN (0,1)),
  sms          INTEGER NOT NULL DEFAULT 0 CHECK (sms IN (0,1)),
  quiet_start  TEXT,
  quiet_end    TEXT
);

-- Persistent delivery queue: a message survives a restart and is retried with back-off.
CREATE TABLE outbox (
  id               INTEGER PRIMARY KEY,
  channel          TEXT    NOT NULL CHECK (channel IN ('email','sms')),
  user_id          INTEGER REFERENCES users(id) ON DELETE SET NULL,
  subject          TEXT    NOT NULL DEFAULT '',
  body             TEXT    NOT NULL,
  status           TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','dead')),
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  TEXT    NOT NULL,
  last_error       TEXT,
  created_at       TEXT    NOT NULL,
  sent_at          TEXT
);
CREATE INDEX idx_outbox_due ON outbox(status, next_attempt_at);

CREATE TABLE idempotency (
  user_id      INTEGER NOT NULL,
  tool         TEXT    NOT NULL,
  key          TEXT    NOT NULL,
  args_hash    TEXT    NOT NULL,
  result_json  TEXT    NOT NULL,
  created_at   TEXT    NOT NULL,
  PRIMARY KEY (user_id, tool, key)
);

ALTER TABLE events ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

CREATE TABLE calendar_tokens (
  user_id     INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT    NOT NULL UNIQUE,
  created_at  TEXT    NOT NULL
);

CREATE TABLE weather_alerts (
  event_id  INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  day       TEXT    NOT NULL,
  PRIMARY KEY (event_id, day)
);

ALTER TABLE accounts ADD COLUMN deleted_at TEXT;
