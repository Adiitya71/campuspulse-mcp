-- M3: user portal and admin console. In-app notifications, organizer-access requests, runtime settings,
-- and soft-cancelled events (a cancelled event keeps its row so attendees can still see what happened).
-- Account suspension lives in accounts.status (M1); every login, refresh and bearer check already honours it.
CREATE TABLE notifications (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT    NOT NULL,
  title       TEXT    NOT NULL,
  body        TEXT    NOT NULL DEFAULT '',
  link        TEXT,
  read_at     TEXT,
  created_at  TEXT    NOT NULL
);
CREATE INDEX idx_notifications_user ON notifications(user_id, id DESC);

CREATE TABLE role_requests (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason      TEXT    NOT NULL,
  status      TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decided_at  TEXT,
  note        TEXT,
  created_at  TEXT    NOT NULL
);
-- One pending request per user, enforced by the database itself.
CREATE UNIQUE INDEX uq_role_requests_pending ON role_requests(user_id) WHERE status = 'pending';

CREATE TABLE settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

ALTER TABLE events ADD COLUMN cancelled_at TEXT;
