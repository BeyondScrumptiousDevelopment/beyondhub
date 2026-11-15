-- Gmail connection (stored in the integrations table as id 'google') and reminders.
ALTER TABLE integrations ADD COLUMN account_email TEXT;

-- Sync position and other running state for the Gmail connection (one row).
CREATE TABLE gmail_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  history_id TEXT,                 -- Gmail's change pointer; new mail is read from here on
  labels TEXT NOT NULL DEFAULT '{}', -- JSON: pipeline stage -> Gmail label id
  last_sync_at TEXT,
  last_error TEXT,
  last_digest_on TEXT              -- UK date the morning summary was last sent
);
INSERT INTO gmail_state (id) VALUES (1);

-- Messages waiting to be read (new mail is queued, then read a few dozen at a time).
CREATE TABLE gmail_pending (
  message_id TEXT PRIMARY KEY,
  queued_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Only the headers and Gmail's short preview are kept, never the full email.
CREATE TABLE email_messages (
  id TEXT PRIMARY KEY,             -- Gmail message id
  thread_id TEXT NOT NULL,
  direction TEXT NOT NULL,         -- 'in' (from a client) | 'out' (from us)
  from_addr TEXT NOT NULL,
  from_name TEXT NOT NULL DEFAULT '',
  to_addrs TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  snippet TEXT NOT NULL DEFAULT '',
  sent_at TEXT NOT NULL,           -- UTC, 'YYYY-MM-DD HH:MM:SS'
  notified INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX email_messages_thread ON email_messages(thread_id, sent_at);

CREATE TABLE email_threads (
  id TEXT PRIMARY KEY,             -- Gmail thread id
  client_email TEXT NOT NULL,      -- the other party
  client_name TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  quote_id INTEGER REFERENCES quotes(id),
  last_message_at TEXT NOT NULL,
  last_direction TEXT NOT NULL,
  last_snippet TEXT NOT NULL DEFAULT '',
  no_reply_needed_at TEXT,         -- staff said the latest message needs no reply
  overdue_notified_at TEXT,        -- a "still waiting" notification was sent for the latest message
  label_stage TEXT                 -- the pipeline label currently on the thread in Gmail
);
CREATE INDEX email_threads_client ON email_threads(client_email);
CREATE INDEX email_threads_quote ON email_threads(quote_id);
CREATE INDEX email_threads_waiting ON email_threads(last_direction, last_message_at);

-- Phone and browser notifications.
CREATE TABLE push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_email TEXT NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- The key that signs notifications (generated on first use). It can only be used to send
-- notifications to devices that signed up here, so it isn't a login secret.
CREATE TABLE app_keys (
  id TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

ALTER TABLE settings ADD COLUMN reply_hours INTEGER NOT NULL DEFAULT 24;
ALTER TABLE settings ADD COLUMN reply_count_weekends INTEGER NOT NULL DEFAULT 1;
ALTER TABLE settings ADD COLUMN digest_hour INTEGER NOT NULL DEFAULT 8;
ALTER TABLE settings ADD COLUMN quiet_start_hour INTEGER NOT NULL DEFAULT 22;
ALTER TABLE settings ADD COLUMN quiet_end_hour INTEGER NOT NULL DEFAULT 7;
ALTER TABLE settings ADD COLUMN reminder_recipients TEXT NOT NULL DEFAULT 'naavyen@beyondscrumptious.com';
ALTER TABLE settings ADD COLUMN gmail_labels INTEGER NOT NULL DEFAULT 1;
