import type { Env } from './env';
import type { QuoteRow } from './db';
import type { PrepData } from './prep';
import { longDate } from './agreements';
import { esc, page } from './signpage';
import { UserError } from './security';

// Venue documents: each confirmed booking gets one private link, e.g.
// docs.beyondscrumptious.com/Q-2026-0012-k7f3x9abmn, that shows the venue the event details and the
// documents they may ask for (the personalised risk assessment, PAT certificate, insurance, food hygiene).
// The quote reference makes the link easy to match to a booking; the random code makes it unguessable.

export const DOC_KINDS: Record<string, string> = {
  risk_assessment: 'Risk assessment',
  method_statement: 'Method statement',
  pat: 'PAT test certificate',
  insurance: 'Public liability insurance',
  hygiene: 'Food hygiene certificate',
  allergens: 'Allergen information',
  other: 'Other document',
};
const KIND_ORDER = Object.keys(DOC_KINDS);

export const MAX_DOC_BYTES = 10 * 1024 * 1024;
const CHUNK_BYTES = 900_000; // a D1 value can't be bigger than 2 MB
/** How long a booking's link keeps working after the event. */
const DAYS_AFTER_EVENT = 60;

export interface VenueDocRow {
  id: number;
  quote_id: number | null;
  kind: string;
  title: string;
  file_name: string;
  content_type: string;
  size: number;
  expires_on: string;
  uploaded_by: string | null;
  created_at: string;
  updated_at: string;
}

const DOC_COLUMNS = 'id, quote_id, kind, title, file_name, content_type, size, expires_on, uploaded_by, created_at, updated_at';

/** Only PDFs and photos (JPEG, PNG), recognised from the file itself rather than its name. */
export function detectType(bytes: Uint8Array): string | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return 'application/pdf';
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  return null;
}

const EXTENSION: Record<string, string> = { 'application/pdf': '.pdf', 'image/png': '.png', 'image/jpeg': '.jpg' };

/** A tidy file name with the right extension for its real type. */
export function cleanFileName(name: string, type: string): string {
  const base = name.replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[^\w .()&'-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Document';
  return `${base}${EXTENSION[type]}`;
}

export async function storeDoc(
  db: D1Database,
  meta: { quote_id: number | null; kind: string; title: string; file_name: string; expires_on: string; by: string },
  bytes: Uint8Array,
): Promise<number> {
  const type = detectType(bytes);
  if (!type) throw new UserError('Upload a PDF, or a photo (JPEG or PNG).');
  if (bytes.length > MAX_DOC_BYTES) throw new UserError('That file is over 10 MB. Save it smaller and try again.', 413);
  const row = await db.prepare(
    `INSERT INTO venue_docs (quote_id, kind, title, file_name, content_type, size, expires_on, uploaded_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(meta.quote_id, meta.kind, meta.title, cleanFileName(meta.file_name, type), type, bytes.length, meta.expires_on, meta.by)
    .first<{ id: number }>();
  const id = row!.id;
  try {
    for (let seq = 0; seq * CHUNK_BYTES < bytes.length; seq++) {
      const part = bytes.subarray(seq * CHUNK_BYTES, (seq + 1) * CHUNK_BYTES);
      await db.prepare('INSERT INTO venue_doc_chunks (doc_id, seq, data) VALUES (?, ?, ?)').bind(id, seq, part).run();
    }
  } catch (err) {
    await deleteDoc(db, id);
    throw err;
  }
  return id;
}

export async function deleteDoc(db: D1Database, id: number): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM venue_doc_chunks WHERE doc_id = ?').bind(id),
    db.prepare('DELETE FROM venue_docs WHERE id = ?').bind(id),
  ]);
}

export async function getDoc(db: D1Database, id: number): Promise<VenueDocRow | null> {
  return db.prepare(`SELECT ${DOC_COLUMNS} FROM venue_docs WHERE id = ?`).bind(id).first<VenueDocRow>();
}

/** The file, as a response the browser shows inline (PDF viewer or image). */
export async function fileResponse(db: D1Database, doc: VenueDocRow, download = false): Promise<Response> {
  const { results } = await db.prepare('SELECT data FROM venue_doc_chunks WHERE doc_id = ? ORDER BY seq').bind(doc.id).all<{ data: ArrayBuffer | number[] }>();
  const parts = results.map((r) => (r.data instanceof ArrayBuffer ? new Uint8Array(r.data) : Uint8Array.from(r.data)));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  const ascii = doc.file_name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return new Response(out, {
    headers: {
      'Content-Type': doc.content_type,
      'Content-Length': String(out.length),
      'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(doc.file_name)}`,
      'Cache-Control': 'private, no-store',
    },
  });
}

/** Business documents (on every booking) plus this booking's own, in a sensible order. */
export async function docsForBooking(db: D1Database, quoteId: number): Promise<VenueDocRow[]> {
  const { results } = await db.prepare(
    `SELECT ${DOC_COLUMNS} FROM venue_docs WHERE quote_id = ? OR quote_id IS NULL ORDER BY created_at`,
  ).bind(quoteId).all<VenueDocRow>();
  return sortDocs(results);
}

export async function businessDocs(db: D1Database): Promise<VenueDocRow[]> {
  const { results } = await db.prepare(`SELECT ${DOC_COLUMNS} FROM venue_docs WHERE quote_id IS NULL ORDER BY created_at`).all<VenueDocRow>();
  return sortDocs(results);
}

function sortDocs(docs: VenueDocRow[]): VenueDocRow[] {
  const rank = (k: string) => (KIND_ORDER.includes(k) ? KIND_ORDER.indexOf(k) : KIND_ORDER.length);
  return docs.sort((a, b) => rank(a.kind) - rank(b.kind) || Number(a.quote_id === null) - Number(b.quote_id === null) || a.id - b.id);
}

export const isExpired = (doc: Pick<VenueDocRow, 'expires_on'>, today: string) => Boolean(doc.expires_on) && doc.expires_on < today;

// ---- Links

const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o, 1/l/i to misread
const CODE_LENGTH = 10;

export function newVenueToken(): string {
  let out = '';
  while (out.length < CODE_LENGTH) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < 248 && out.length < CODE_LENGTH) out += CODE_ALPHABET[b % 31]; // 248 = 8 × 31, so every letter is equally likely
    }
  }
  return out;
}

export const docsHost = (env: Env) => env.DOCS_HOST || 'docs.beyondscrumptious.com';
export const venueLink = (env: Env, reference: string, token: string) => `https://${docsHost(env)}/${reference}-${token}`;

/** "Q-2026-0012-k7f3x9abmn" → the reference and the code. */
export function parseSlug(slug: string): { reference: string; token: string } | null {
  const m = /^([A-Za-z0-9-]{1,40})-([a-z2-9]{10})$/.exec(slug);
  return m ? { reference: m[1], token: m[2] } : null;
}

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The last day the link works: 60 days after the event (no end date if the event date isn't set). */
export function linkExpiresOn(q: Pick<QuoteRow, 'event_date'>): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(q.event_date) ? addDays(q.event_date, DAYS_AFTER_EVENT) : '';
}

/** Why a booking's link doesn't work, or null if it does. */
export function linkProblem(q: Pick<QuoteRow, 'status' | 'event_date'>, today: string): string | null {
  if (q.status !== 'accepted') return 'This booking is not confirmed.';
  const until = linkExpiresOn(q);
  if (until && today > until) return 'This event has passed.';
  return null;
}

// ---- What the services are, for the page and the risk assessment

export function servicesOf(lineItems: { description?: string }[]): string[] {
  const text = lineItems.map((i) => String(i.description ?? '')).join(' \n ').toLowerCase();
  const out: string[] = [];
  if (/pancake/.test(text)) out.push('Live Mini Pancake Station');
  if (/croffle/.test(text)) out.push('Live Croffle Station');
  if (/\bcakes?\b/.test(text.replace(/pancakes?/g, ''))) out.push('Celebration cake');
  return out;
}

// ---- The public page

const PAGE_STYLE = `<style>
.docs { list-style:none; padding:0; margin:0; }
.docs li { display:flex; gap:12px; align-items:center; justify-content:space-between; padding:14px 0; border-bottom:1px solid var(--tint); }
.docs li:last-child { border-bottom:0; }
.docs li > div { flex:1; min-width:0; }
.docs .t { font-weight:600; }
.docs .m { font-size:13px; color:var(--slate); }
.docs a.btn { display:inline-block; padding:10px 18px; border-radius:8px; background:var(--navy); color:var(--mist); text-decoration:none; font-weight:600; white-space:nowrap; }
.contact { white-space:pre-line; }
@media print { .docs a.btn { display:none; } }
</style>`;

const sizeLabel = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const typeLabel = (type: string) => (type === 'application/pdf' ? 'PDF' : 'Image');

export function venuePage(
  slug: string,
  q: QuoteRow,
  prep: Pick<PrepData, 'arrival_time' | 'service_time'>,
  docs: VenueDocRow[],
  contact: { lines: string; email: string },
): string {
  const services = servicesOf(JSON.parse(q.line_items || '[]'));
  const rows: [string, string][] = [
    ['Event', q.event_type],
    ['Date', q.event_date ? longDate(q.event_date) : ''],
    ['Venue', q.venue],
    ['We arrive', prep.arrival_time],
    ['Service', prep.service_time || q.event_time],
    ['Supplier', services.length ? `Beyond Scrumptious: ${services.join(', ')}` : 'Beyond Scrumptious'],
  ];
  const docList = docs.length
    ? `<ul class="docs">${docs.map((d) => `<li><div><div class="t">${esc(d.title)}</div>
        <div class="m">${esc(DOC_KINDS[d.kind] && DOC_KINDS[d.kind] !== d.title ? `${DOC_KINDS[d.kind]} · ` : '')}${typeLabel(d.content_type)}, ${sizeLabel(d.size)}${d.expires_on ? ` · valid until ${esc(longDate(d.expires_on))}` : ''}</div></div>
        <a class="btn" href="/${esc(slug)}/${d.id}/${encodeURIComponent(d.file_name)}" target="_blank" rel="noopener">View</a></li>`).join('')}</ul>`
    : '<p>The documents for this event are being prepared. Please check back soon, or contact us.</p>';
  return page(`Event documents ${q.reference}`, `${PAGE_STYLE}
    <div class="band"><div class="kind">${esc(q.event_type || 'Event')} · ${esc(q.reference)}</div><h1>EVENT <em>documents</em></h1></div>
    <div class="card"><dl>${rows.filter(([, v]) => String(v || '').trim()).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></div>
    <h2>Documents</h2>
    <div class="card">${docList}</div>
    <h2>Contact</h2>
    <div class="card"><p class="contact">${esc(contact.lines)}</p>
      ${contact.email ? `<p class="note">Questions about these documents: <a href="mailto:${esc(contact.email)}">${esc(contact.email)}</a></p>` : ''}</div>`, 'Event documents');
}
