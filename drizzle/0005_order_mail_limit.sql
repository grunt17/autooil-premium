CREATE TABLE order_mail_limit (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  window INTEGER NOT NULL,
  hits INTEGER NOT NULL
);
