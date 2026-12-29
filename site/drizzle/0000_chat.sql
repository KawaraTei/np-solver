CREATE TABLE chat_usage (
  visitor TEXT PRIMARY KEY NOT NULL,
  day TEXT NOT NULL,
  used INTEGER NOT NULL CHECK (used >= 0)
);
