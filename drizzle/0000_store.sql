CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  price INTEGER NOT NULL CHECK(price > 0),
  stock INTEGER NOT NULL CHECK(stock >= 0)
);
--> statement-breakpoint
CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  account TEXT NOT NULL,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',
  customer TEXT NOT NULL,
  phone TEXT NOT NULL,
  city TEXT NOT NULL,
  address TEXT NOT NULL,
  delivery TEXT NOT NULL,
  payment TEXT NOT NULL,
  comment TEXT NOT NULL,
  items TEXT NOT NULL,
  total INTEGER NOT NULL CHECK(total > 0)
);
--> statement-breakpoint
CREATE INDEX orders_account ON orders(account, created_at);
--> statement-breakpoint
CREATE TABLE requests (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',
  customer TEXT NOT NULL,
  phone TEXT NOT NULL,
  category TEXT NOT NULL,
  comment TEXT NOT NULL
);
