CREATE TABLE listing_details (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  brand TEXT NOT NULL,
  category TEXT NOT NULL,
  viscosity TEXT NOT NULL,
  volume REAL NOT NULL CHECK(volume > 0),
  spec TEXT NOT NULL,
  visible INTEGER NOT NULL DEFAULT 1 CHECK(visible IN (0,1))
);
