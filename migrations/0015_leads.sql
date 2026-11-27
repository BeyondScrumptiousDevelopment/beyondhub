-- People still to quote, added by hand on the Pipeline page.
CREATE TABLE leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT '',       -- where the conversation is: WhatsApp, Instagram, Email…
  contact TEXT NOT NULL DEFAULT '',       -- phone, email or @handle
  link TEXT NOT NULL DEFAULT '',          -- optional https link to the conversation
  event_type TEXT NOT NULL DEFAULT '',
  event_date TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',    -- 'open' | 'quoted' | 'dropped'
  quote_id INTEGER REFERENCES quotes(id),
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX leads_open ON leads(status, event_date);
