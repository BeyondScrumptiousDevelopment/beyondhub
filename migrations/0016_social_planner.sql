-- Social media planner: planned posts and a bank of ideas (an idea is a post with no date yet).
CREATE TABLE social_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',        -- e.g. Client order, Behind the scenes, Seasonal
  platforms TEXT NOT NULL DEFAULT '',       -- comma-separated: Instagram, Instagram Story, TikTok, Facebook
  status TEXT NOT NULL DEFAULT 'idea',      -- 'idea' | 'planned' | 'ready' | 'posted' | 'skipped'
  post_date TEXT NOT NULL DEFAULT '',       -- UK date, YYYY-MM-DD
  post_time TEXT NOT NULL DEFAULT '',       -- UK time, HH:MM
  caption TEXT NOT NULL DEFAULT '',
  hashtags TEXT NOT NULL DEFAULT '',
  media_links TEXT NOT NULL DEFAULT '',     -- Google Drive (or other https) links, one per line
  notes TEXT NOT NULL DEFAULT '',
  posted_at TEXT,
  posted_url TEXT NOT NULL DEFAULT '',
  reminded_at TEXT,                         -- the "time to post" notification was sent
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX social_posts_when ON social_posts(status, post_date, post_time);

-- A few ideas to start the bank with.
INSERT INTO social_posts (title, category, platforms, notes) VALUES
  ('Pancake station in action (Reel)', 'Behind the scenes', 'Instagram,TikTok', 'Short clip of the batter going on and the flip. Trending audio.'),
  ('Before and after: cake from sketch to finished', 'Client order', 'Instagram', 'Carousel: sketch, sponge, decorating, final photo.'),
  ('Meet the team', 'Behind the scenes', 'Instagram,Facebook', 'Photo of the team at an event, a line about each person.'),
  ('Eggless and vegan options explained', 'Tips', 'Instagram', 'Answer the most common question we get. Save-worthy carousel.'),
  ('How to book a live station (step by step)', 'Promo', 'Instagram,Facebook', 'Enquiry → quote → deposit → agreement → event day.'),
  ('Client review of the week', 'Review', 'Instagram Story,Facebook', 'Screenshot of a lovely message (with permission) and the event photo.'),
  ('Croffle toppings poll', 'Engagement', 'Instagram Story', 'Story poll: Biscoff or Nutella?'),
  ('Wedding season: book your date', 'Seasonal', 'Instagram,Facebook', 'Post in January to catch wedding planners.'),
  ('Valentine''s Day mini cakes', 'Seasonal', 'Instagram,TikTok', 'Post around 1 February with an order deadline.'),
  ('Mother''s Day cakes', 'Seasonal', 'Instagram,Facebook', 'UK Mother''s Day is in March. Post 2-3 weeks before.'),
  ('Eid and Diwali dessert tables', 'Seasonal', 'Instagram,Facebook', 'Post 3-4 weeks before each date.'),
  ('A day in the life on an event day', 'Behind the scenes', 'TikTok,Instagram', 'Loading the van, setting up, service, pack down.');
