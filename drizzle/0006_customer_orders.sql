CREATE TABLE customers (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  verified_at INTEGER
);
--> statement-breakpoint
CREATE TABLE customer_sessions (
  token_hash TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX customer_sessions_customer ON customer_sessions(customer_id);
--> statement-breakpoint
CREATE TABLE customer_tokens (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('verify','reset')),
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  consumption_id TEXT
);
--> statement-breakpoint
CREATE INDEX customer_tokens_customer ON customer_tokens(customer_id,kind);
--> statement-breakpoint
CREATE TABLE customer_rate (
  scope TEXT NOT NULL,
  bucket TEXT NOT NULL,
  window INTEGER NOT NULL,
  hits INTEGER NOT NULL,
  PRIMARY KEY(scope,bucket)
);
--> statement-breakpoint
ALTER TABLE orders ADD COLUMN viewed_at TEXT;
--> statement-breakpoint
ALTER TABLE requests ADD COLUMN account TEXT;
--> statement-breakpoint
ALTER TABLE requests ADD COLUMN viewed_at TEXT;
--> statement-breakpoint
CREATE INDEX requests_account ON requests(account,created_at);
--> statement-breakpoint
CREATE INDEX orders_created_at ON orders(created_at);
--> statement-breakpoint
CREATE INDEX requests_created_at ON requests(created_at);
--> statement-breakpoint
CREATE TABLE order_history (
  id INTEGER PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  status TEXT NOT NULL,
  changed_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX order_history_order ON order_history(order_id,id);
--> statement-breakpoint
CREATE TABLE mail_outbox (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('order','request','receipt','verify','reset')),
  record_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  next_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sent','error')),
  lease_id TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  provider_id TEXT,
  last_error TEXT
);
--> statement-breakpoint
CREATE INDEX mail_outbox_due ON mail_outbox(state,next_at,lease_until);
