CREATE TABLE admin_credential (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  username TEXT NOT NULL,
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  version TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE admin_session (
  token_hash TEXT PRIMARY KEY,
  credential_version TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX admin_sessions_expiry ON admin_session (expires_at);
--> statement-breakpoint
CREATE TABLE admin_login_attempt (
  slot INTEGER PRIMARY KEY,
  window INTEGER NOT NULL,
  hits INTEGER NOT NULL
);
