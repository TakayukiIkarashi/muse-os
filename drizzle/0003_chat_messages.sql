CREATE TABLE chat_messages (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  operations TEXT,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX chat_messages_created ON chat_messages (created_at);
