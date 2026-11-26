-- Whether the quote's notes for the client are printed on the invoice (and sent to FreeAgent).
ALTER TABLE invoices ADD COLUMN show_notes INTEGER NOT NULL DEFAULT 0;
