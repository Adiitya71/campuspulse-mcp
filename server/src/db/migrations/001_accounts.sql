-- M1: real accounts. Each account belongs to one row of `users` (so every MCP tool keeps working
-- unchanged); `accounts` holds the login data. Secrets are never stored in clear: passwords are
-- argon2id hashes, OTPs and refresh tokens are stored as hashes, the TOTP secret is AES-GCM encrypted.
CREATE TABLE accounts (
  id               INTEGER PRIMARY KEY,
  user_id          INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  email            TEXT    NOT NULL UNIQUE,
  phone            TEXT,
  password_hash    TEXT    NOT NULL,
  requested_role   TEXT    NOT NULL DEFAULT 'student' CHECK (requested_role IN ('student','organizer')),
  email_verified   INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0,1)),
  phone_verified   INTEGER NOT NULL DEFAULT 0 CHECK (phone_verified IN (0,1)),
  status           TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  failed_logins    INTEGER NOT NULL DEFAULT 0,
  locked_until     TEXT,
  totp_secret_enc  TEXT,
  totp_enabled     INTEGER NOT NULL DEFAULT 0 CHECK (totp_enabled IN (0,1)),
  created_at       TEXT    NOT NULL,
  updated_at       TEXT    NOT NULL
);

-- One-time codes (email / phone verification, password reset). Only an HMAC of the code is stored.
CREATE TABLE otp_codes (
  id          INTEGER PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  purpose     TEXT    NOT NULL CHECK (purpose IN ('verify_email','verify_phone','reset_password')),
  code_hash   TEXT    NOT NULL,
  expires_at  TEXT    NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  consumed_at TEXT,
  created_at  TEXT    NOT NULL
);
CREATE INDEX idx_otp_lookup ON otp_codes(account_id, purpose, created_at);

-- Rotating refresh tokens. All tokens issued from one login share a family_id; reusing an old one
-- (used_at set) means theft, and the whole family is revoked.
CREATE TABLE refresh_tokens (
  id          INTEGER PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  family_id   TEXT    NOT NULL,
  token_hash  TEXT    NOT NULL UNIQUE,
  expires_at  TEXT    NOT NULL,
  used_at     TEXT,
  revoked_at  TEXT,
  created_at  TEXT    NOT NULL
);
CREATE INDEX idx_refresh_family ON refresh_tokens(family_id);

-- Every login attempt (for lockout, auditing and per-IP limits). Emails are stored hashed.
CREATE TABLE login_attempts (
  id          INTEGER PRIMARY KEY,
  email_hash  TEXT    NOT NULL,
  ip          TEXT    NOT NULL,
  ok          INTEGER NOT NULL CHECK (ok IN (0,1)),
  ts          TEXT    NOT NULL
);
CREATE INDEX idx_attempts_ip ON login_attempts(ip, ts);
CREATE INDEX idx_attempts_email ON login_attempts(email_hash, ts);

-- One row per login session ("device") so users can see and revoke where they are signed in.
CREATE TABLE devices (
  id          INTEGER PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  family_id   TEXT    NOT NULL UNIQUE,
  label       TEXT    NOT NULL,
  ip_masked   TEXT    NOT NULL,
  created_at  TEXT    NOT NULL,
  last_seen   TEXT    NOT NULL
);

CREATE TABLE totp_backup_codes (
  id          INTEGER PRIMARY KEY,
  account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  code_hash   TEXT    NOT NULL,
  used_at     TEXT
);
CREATE INDEX idx_backup_account ON totp_backup_codes(account_id);
