-- Venue documents: one private link per confirmed booking (docs.beyondscrumptious.com/<quote ref>-<code>)
-- showing the personalised risk assessment, PAT certificate, insurance and the other documents a venue asks for.

-- The random part of the booking's venue link. A new code makes the old link stop working.
ALTER TABLE quotes ADD COLUMN venue_token TEXT;
CREATE UNIQUE INDEX quotes_venue_token ON quotes(venue_token);

-- Files are kept in the database in pieces under 1 MB (a D1 value can't be bigger than 2 MB).
CREATE TABLE venue_docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quote_id INTEGER REFERENCES quotes(id),  -- NULL: a business document shown on every booking's link
  kind TEXT NOT NULL DEFAULT 'other',      -- 'risk_assessment' | 'pat' | 'insurance' | 'hygiene' | 'allergens' | 'other'
  title TEXT NOT NULL,
  file_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  expires_on TEXT NOT NULL DEFAULT '',     -- YYYY-MM-DD; expired documents are hidden from venues
  uploaded_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX venue_docs_quote ON venue_docs(quote_id);

CREATE TABLE venue_doc_chunks (
  doc_id INTEGER NOT NULL REFERENCES venue_docs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (doc_id, seq)
);

-- The hazards in the risk assessment, one per line: Applies to | Hazard | Who might be harmed | Control measures | Risk
-- "Applies to" is All, Pancake, Croffle, Cake or Outdoor (several separated by commas); rows for services
-- the booking doesn't include are left out.
ALTER TABLE settings ADD COLUMN risk_assessment_rows TEXT NOT NULL DEFAULT 'All | Manual handling: carrying equipment and stock in and out | Staff | Trolleys used where possible; heavy items split into smaller loads or carried by two people; loading route and parking agreed with the venue in advance | Low
All | Slips, trips and falls: cables, spills and boxes | Staff, guests, venue staff | Cables run behind the stand or under cable covers and taped down; spills cleaned up straight away; stock and boxes kept behind or under the stand; walkways kept clear | Low
All | Electrical equipment: shock or fire | Staff, guests | All electrical equipment is PAT tested (certificate provided with this risk assessment); checked visually before use; plugged into venue sockets on RCD protection where available; no daisy-chained extension leads; cables and plugs kept away from liquids | Low
All | Food allergens | Guests | Allergen information for every item is available at the stand and on request; dietary requirements confirmed with the client before the event; staff trained in allergen awareness; separate, cleaned utensils for allergy orders; if in doubt, staff do not serve | Medium
All | Food safety: contamination or spoilage | Guests | Staff hold food hygiene certificates; chilled ingredients kept in cool boxes or fridges and used within safe times; food covered; hand sanitiser and gloves at the stand; surfaces cleaned before and during service | Low
All | Crowding and queues at the stand | Guests, staff | Queue space agreed with the venue; staff manage the queue; the stand is set up so it does not block exits or walkways | Low
All | Fire and emergencies | Everyone | Electric equipment only: no gas or naked flames; staff told the venue''s fire exits, assembly point and first aider on arrival; first aid kit at the stand | Low
All | Staff welfare: long shifts and lone working | Staff | At least two staff for live stations where possible; breaks and water; a named contact at the venue and at Beyond Scrumptious | Low
Pancake, Croffle | Burns from hot plates, griddles and croffle irons | Staff, guests (especially children) | Hot equipment set back from the front of the counter so guests cannot reach it; only trained staff cook; heat-resistant gloves; equipment never left switched on and unattended; left to cool before packing away | Medium
Pancake, Croffle | Hot sauces and toppings | Guests, staff | Sauces kept warm, not hot; served by staff only; containers on stable trays away from the counter edge | Low
Cake | Knives and cake cutting | Staff, venue staff | Knives kept in a sheath when not in use; cutting done on a stable board by staff or venue staff as agreed | Low
Cake | Cake or stand toppling | Guests | Cake set up on a sturdy, level table away from walkways; tiers supported with internal dowels; table not moved once the cake is set up | Low
Outdoor | Weather: wind, rain and heat | Staff, guests | Gazebo weighted on every leg; electrics kept under cover and off the ground; chilled food kept shaded; service paused in high winds or heavy rain | Medium';
