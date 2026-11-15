import type { Env } from './env';
import { PIPELINE_SQL, STAGES, stageOf, ukToday, type PipelineQuote, type Stage } from './pipeline';
import { UserError } from './security';
import { seal, toBase64Url, unseal } from './seal';

// Reads the connected Gmail inbox through Google's Gmail API. Only the headers and Gmail's short
// preview of each email are stored, and only for emails with clients or new enquiries; internal
// mail, newsletters and notifications are skipped.

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
// Read mail, add labels and send the morning summary. No access to anything outside Gmail.
const SCOPE = 'https://www.googleapis.com/auth/gmail.modify';
const TOKEN_PURPOSE = 'beyondhub-google-tokens';
const LABEL_PARENT = 'Beyond Hub';

// Cloudflare's free plan allows 50 outside requests per run, so each run does a limited amount.
const MESSAGES_PER_RUN = 15;
const LABEL_UPDATES_PER_RUN = 6;
const BACKFILL_DAYS = 30;
const BACKFILL_MAX = 300;

/** A local test server stands in for Google during development only. */
function urls(env: Env) {
  const test = env.GOOGLE_TEST_BASE;
  if (test && env.DEV_USER_EMAIL && test.startsWith('http://localhost')) {
    return { auth: `${test}/auth`, token: `${test}/token`, api: `${test}/gmail/v1/users/me` };
  }
  return { auth: GOOGLE_AUTH, token: GOOGLE_TOKEN, api: GMAIL_API };
}

const clientId = (env: Env) => (env.GOOGLE_CLIENT_ID ?? '').trim();
const clientSecret = (env: Env) => (env.GOOGLE_CLIENT_SECRET ?? '').trim();

export function isConfigured(env: Env): boolean {
  return Boolean(clientId(env) && clientSecret(env));
}

async function tokenRequest(env: Env, params: Record<string, string>) {
  const res = await fetch(urls(env).token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId(env), client_secret: clientSecret(env), ...params }).toString(),
  });
  const text = await res.text();
  if (!res.ok) {
    if (text.includes('invalid_grant')) throw new UserError('The Gmail connection has expired. Go to Settings, Disconnect Gmail, then connect it again.', 409);
    throw new UserError(`Google sign-in failed (${res.status}): ${text.slice(0, 300)}`, 502);
  }
  return JSON.parse(text) as { access_token: string; refresh_token?: string; expires_in: number };
}

// --- Connecting ---------------------------------------------------------------------------

export async function authoriseUrl(env: Env, redirectUri: string): Promise<string> {
  const state = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO integrations (id, pending_state, pending_state_expires_at) VALUES ('google', ?, ?)
     ON CONFLICT (id) DO UPDATE SET pending_state = excluded.pending_state, pending_state_expires_at = excluded.pending_state_expires_at`,
  )
    .bind(state, Date.now() + 10 * 60_000)
    .run();
  const url = new URL(urls(env).auth);
  url.searchParams.set('client_id', clientId(env));
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', SCOPE);
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('hd', env.ALLOWED_DOMAIN);
  url.searchParams.set('state', state);
  return url.toString();
}

export async function completeConnection(env: Env, code: string, state: string, redirectUri: string, by: string): Promise<void> {
  const row = await env.DB.prepare("SELECT pending_state, pending_state_expires_at FROM integrations WHERE id = 'google'")
    .first<{ pending_state: string | null; pending_state_expires_at: number | null }>();
  if (!row?.pending_state || row.pending_state !== state || Date.now() > (row.pending_state_expires_at ?? 0)) {
    throw new UserError('That Google sign-in link has expired. Click Connect Gmail again.');
  }
  const tokens = await tokenRequest(env, { grant_type: 'authorization_code', code, redirect_uri: redirectUri });
  if (!tokens.refresh_token) throw new UserError('Google did not return a refresh token. Click Connect Gmail again.');
  const profile = await gmailFetch<{ emailAddress: string; historyId: string }>(env, tokens.access_token, 'GET', '/profile');
  const account = profile.emailAddress.toLowerCase();
  if (!account.endsWith(`@${env.ALLOWED_DOMAIN.toLowerCase()}`)) {
    throw new UserError(`Connect a @${env.ALLOWED_DOMAIN} Gmail account, not ${account}.`);
  }
  await env.DB.prepare(
    `UPDATE integrations SET access_token = ?, refresh_token = ?, expires_at = ?, account_email = ?, connected_by = ?,
       connected_at = datetime('now'), pending_state = NULL, pending_state_expires_at = NULL WHERE id = 'google'`,
  )
    .bind(
      await seal(clientSecret(env), TOKEN_PURPOSE, tokens.access_token),
      await seal(clientSecret(env), TOKEN_PURPOSE, tokens.refresh_token),
      Date.now() + tokens.expires_in * 1000, account, by,
    )
    .run();
  // New mail is read from this point on; the last month is queued so timelines start with some history.
  await env.DB.prepare('UPDATE gmail_state SET history_id = ?, last_error = NULL WHERE id = 1').bind(profile.historyId).run();
  await queueRecent(env, tokens.access_token, BACKFILL_DAYS, BACKFILL_MAX);
}

export async function connectionStatus(env: Env) {
  const [row, state, pending] = await Promise.all([
    env.DB.prepare("SELECT account_email, connected_by, connected_at FROM integrations WHERE id = 'google' AND refresh_token IS NOT NULL")
      .first<{ account_email: string; connected_by: string; connected_at: string }>(),
    env.DB.prepare('SELECT last_sync_at, last_error FROM gmail_state WHERE id = 1').first<{ last_sync_at: string | null; last_error: string | null }>(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM gmail_pending').first<{ n: number }>(),
  ]);
  const missing = [...(clientId(env) ? [] : ['GOOGLE_CLIENT_ID']), ...(clientSecret(env) ? [] : ['GOOGLE_CLIENT_SECRET'])];
  return { configured: isConfigured(env), missing, connected: Boolean(row), ...row, ...state, pending: pending?.n ?? 0 };
}

export async function disconnect(env: Env): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM integrations WHERE id = 'google'"),
    env.DB.prepare("UPDATE gmail_state SET history_id = NULL, labels = '{}', last_error = NULL WHERE id = 1"),
    env.DB.prepare('DELETE FROM gmail_pending'),
  ]);
}

export async function accountEmail(env: Env): Promise<string | null> {
  const row = await env.DB.prepare("SELECT account_email FROM integrations WHERE id = 'google' AND refresh_token IS NOT NULL")
    .first<{ account_email: string }>();
  return row?.account_email ?? null;
}

/** A working access token (Google's last an hour), or null when Gmail isn't connected. */
async function accessToken(env: Env): Promise<string | null> {
  const row = await env.DB.prepare(
    "SELECT access_token, refresh_token, expires_at FROM integrations WHERE id = 'google' AND refresh_token IS NOT NULL",
  ).first<{ access_token: string; refresh_token: string; expires_at: number }>();
  if (!row) return null;
  if (Date.now() < row.expires_at - 60_000) {
    const current = await unseal(clientSecret(env), TOKEN_PURPOSE, row.access_token);
    if (current) return current;
  }
  const refresh = await unseal(clientSecret(env), TOKEN_PURPOSE, row.refresh_token);
  if (!refresh) throw new UserError('The Gmail connection needs renewing. Go to Settings, Disconnect Gmail, then connect it again.', 409);
  const tokens = await tokenRequest(env, { grant_type: 'refresh_token', refresh_token: refresh });
  await env.DB.prepare("UPDATE integrations SET access_token = ?, expires_at = ? WHERE id = 'google'")
    .bind(await seal(clientSecret(env), TOKEN_PURPOSE, tokens.access_token), Date.now() + tokens.expires_in * 1000)
    .run();
  return tokens.access_token;
}

class NotFound extends Error {}

async function gmailFetch<T>(env: Env, token: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${urls(env).api}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status === 404) throw new NotFound(path);
  if (!res.ok) throw new UserError(`Gmail said no (${res.status} on ${method} ${path.split('?')[0]}): ${text.slice(0, 300)}`, 502);
  return (text ? JSON.parse(text) : {}) as T;
}

// --- Reading new mail ---------------------------------------------------------------------

async function queueRecent(env: Env, token: string, days: number, max: number): Promise<void> {
  const ids: string[] = [];
  let pageToken = '';
  while (ids.length < max) {
    const q = encodeURIComponent(`newer_than:${days}d -in:chats -in:spam -in:trash -in:drafts`);
    const page = await gmailFetch<{ messages?: { id: string }[]; nextPageToken?: string }>(
      env, token, 'GET', `/messages?q=${q}&maxResults=${Math.min(100, max - ids.length)}${pageToken ? `&pageToken=${pageToken}` : ''}`,
    );
    ids.push(...(page.messages ?? []).map((m) => m.id));
    if (!page.nextPageToken) break;
    pageToken = encodeURIComponent(page.nextPageToken);
  }
  await queue(env, ids);
}

async function queue(env: Env, ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += 50) {
    await env.DB.batch(ids.slice(i, i + 50).map((id) => env.DB.prepare('INSERT OR IGNORE INTO gmail_pending (message_id) VALUES (?)').bind(id)));
  }
}

interface GmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: { headers?: { name: string; value: string }[] };
}

interface Address { email: string; name: string }

/** Splits an address header ("Jo Bloggs" <jo@x.com>, sam@y.com) into addresses. */
export function parseAddresses(header: string): Address[] {
  const out: Address[] = [];
  // Commas inside quoted names don't separate addresses.
  const parts = header.match(/("[^"]*"|[^,])+/g) ?? [];
  for (const part of parts) {
    const angle = /<([^>]+)>/.exec(part);
    const email = (angle ? angle[1] : part).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;
    const name = angle ? part.slice(0, angle.index).trim().replace(/^"|"$/g, '').trim() : '';
    out.push({ email, name });
  }
  return out;
}

const AUTOMATED_SENDER = /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|notifications?|alerts?|bounce[s]?)([+.-].*)?@/i;
const SKIP_LABELS = new Set(['SPAM', 'TRASH', 'DRAFT', 'CHAT']);
const BULK_LABELS = ['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS'];

function toDbTime(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

/** Stores one email if it's with a client or looks like a new enquiry. Returns true if it was kept. */
async function storeMessage(env: Env, m: GmailMessage): Promise<boolean> {
  const labels = m.labelIds ?? [];
  if (labels.some((l) => SKIP_LABELS.has(l))) return false;
  const header = (name: string) => m.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';
  const domain = `@${env.ALLOWED_DOMAIN.toLowerCase()}`;
  const isOurs = (a: Address) => a.email.endsWith(domain);
  const from = parseAddresses(header('From'))[0];
  if (!from) return false;
  const direction = isOurs(from) ? 'out' : 'in';
  const recipients = [...parseAddresses(header('To')), ...parseAddresses(header('Cc'))];
  const other = direction === 'in' ? from : recipients.find((a) => !isOurs(a));
  if (!other) return false; // internal mail

  const thread = await env.DB.prepare('SELECT id, quote_id, last_message_at FROM email_threads WHERE id = ?')
    .bind(m.threadId)
    .first<{ id: string; quote_id: number | null; last_message_at: string }>();
  const quote = thread?.quote_id
    ? { id: thread.quote_id }
    : await env.DB.prepare(
        `SELECT id FROM quotes WHERE lower(client_email) = ? AND client_email <> ''
         ORDER BY status IN ('draft', 'sent', 'accepted') DESC, id DESC LIMIT 1`,
      )
        .bind(other.email)
        .first<{ id: number }>();

  if (!thread && !quote) {
    // Not a known client: keep it only if it's a real person writing in to the inbox (a possible
    // enquiry), not something we sent, a newsletter or an automatic notification.
    if (direction === 'out' || !labels.includes('INBOX')) return false;
    if (labels.some((l) => BULK_LABELS.includes(l))) return false;
    if (header('List-Unsubscribe') || header('List-Id') || AUTOMATED_SENDER.test(other.email)) return false;
    const auto = header('Auto-Submitted').toLowerCase();
    if (auto && auto !== 'no') return false;
    if (/^(bulk|list|junk)$/i.test(header('Precedence').trim())) return false;
  }

  const sentAt = toDbTime(Number(m.internalDate) || Date.now());
  const subject = header('Subject').slice(0, 300);
  const snippet = decodeEntities(m.snippet ?? '').slice(0, 300);
  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO email_messages (id, thread_id, direction, from_addr, from_name, to_addrs, subject, snippet, sent_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(m.id, m.threadId, direction, from.email, from.name.slice(0, 200), recipients.map((a) => a.email).join(', ').slice(0, 1000), subject, snippet, sentAt)
    .run();
  if (!inserted.meta.changes) return true;

  if (!thread) {
    await env.DB.prepare(
      `INSERT INTO email_threads (id, client_email, client_name, subject, quote_id, last_message_at, last_direction, last_snippet)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(m.threadId, other.email, other.name.slice(0, 200), subject, quote?.id ?? null, sentAt, direction, snippet)
      .run();
  } else if (sentAt >= thread.last_message_at) {
    // A newer message: a client writing again needs a fresh reply; one of ours answers the thread.
    await env.DB.prepare(
      `UPDATE email_threads SET last_message_at = ?, last_direction = ?, last_snippet = ?, quote_id = COALESCE(quote_id, ?),
         client_name = CASE WHEN client_name = '' THEN ? ELSE client_name END,
         no_reply_needed_at = NULL, overdue_notified_at = NULL WHERE id = ?`,
    )
      .bind(sentAt, direction, snippet, quote?.id ?? null, direction === 'in' ? other.name.slice(0, 200) : '', m.threadId)
      .run();
  }
  return true;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

const METADATA_HEADERS = ['From', 'To', 'Cc', 'Subject', 'List-Unsubscribe', 'List-Id', 'Auto-Submitted', 'Precedence']
  .map((h) => `metadataHeaders=${encodeURIComponent(h)}`)
  .join('&');

/** Reads new mail, files it against bookings and updates the pipeline labels. Safe to run often. */
export async function sync(env: Env): Promise<{ read: number; kept: number; waiting: number } | null> {
  const token = await accessToken(env);
  if (!token) return null;
  try {
    const state = await env.DB.prepare('SELECT history_id, labels FROM gmail_state WHERE id = 1')
      .first<{ history_id: string | null; labels: string }>();

    // 1. Find what's new since last time.
    if (state?.history_id) {
      let pageToken = '';
      let latest = state.history_id;
      try {
        for (let page = 0; page < 3; page++) {
          const res = await gmailFetch<{
            history?: { messagesAdded?: { message: { id: string; labelIds?: string[] } }[] }[];
            historyId: string;
            nextPageToken?: string;
          }>(env, token, 'GET', `/history?startHistoryId=${encodeURIComponent(state.history_id)}&historyTypes=messageAdded&maxResults=500${pageToken ? `&pageToken=${pageToken}` : ''}`);
          const ids = (res.history ?? [])
            .flatMap((h) => h.messagesAdded ?? [])
            .filter((a) => !(a.message.labelIds ?? []).some((l) => SKIP_LABELS.has(l)))
            .map((a) => a.message.id);
          await queue(env, ids);
          latest = res.historyId || latest;
          if (!res.nextPageToken) break;
          pageToken = encodeURIComponent(res.nextPageToken);
        }
      } catch (err) {
        // Gmail forgets change history after about a week; start again from the last two days.
        if (!(err instanceof NotFound)) throw err;
        const profile = await gmailFetch<{ historyId: string }>(env, token, 'GET', '/profile');
        latest = profile.historyId;
        await queueRecent(env, token, 2, 100);
      }
      await env.DB.prepare('UPDATE gmail_state SET history_id = ? WHERE id = 1').bind(latest).run();
    } else {
      const profile = await gmailFetch<{ historyId: string }>(env, token, 'GET', '/profile');
      await env.DB.prepare('UPDATE gmail_state SET history_id = ? WHERE id = 1').bind(profile.historyId).run();
    }

    // 2. Read a batch of queued messages, oldest first.
    const { results: pending } = await env.DB.prepare('SELECT message_id FROM gmail_pending ORDER BY queued_at, message_id LIMIT ?')
      .bind(MESSAGES_PER_RUN)
      .all<{ message_id: string }>();
    let kept = 0;
    for (const { message_id } of pending) {
      try {
        const m = await gmailFetch<GmailMessage>(env, token, 'GET', `/messages/${encodeURIComponent(message_id)}?format=metadata&${METADATA_HEADERS}`);
        if (await storeMessage(env, m)) kept++;
      } catch (err) {
        if (!(err instanceof NotFound)) throw err; // deleted since: nothing to do
      }
      await env.DB.prepare('DELETE FROM gmail_pending WHERE message_id = ?').bind(message_id).run();
    }

    // 3. Threads with someone who has since become a client get linked to their quote.
    await linkThreadsToQuotes(env);

    // 4. Keep the pipeline labels in Gmail up to date.
    const settings = await env.DB.prepare('SELECT gmail_labels FROM settings WHERE id = 1').first<{ gmail_labels: number }>();
    if (settings?.gmail_labels) await updateLabels(env, token, state?.labels ?? '{}');

    const remaining = await env.DB.prepare('SELECT COUNT(*) AS n FROM gmail_pending').first<{ n: number }>();
    await env.DB.prepare("UPDATE gmail_state SET last_sync_at = datetime('now'), last_error = NULL WHERE id = 1").run();
    return { read: pending.length, kept, waiting: remaining?.n ?? 0 };
  } catch (err) {
    const message = err instanceof UserError ? err.message : 'Reading Gmail failed. It will try again in a few minutes.';
    console.error('Gmail sync failed', err);
    await env.DB.prepare('UPDATE gmail_state SET last_error = ? WHERE id = 1').bind(message.slice(0, 500)).run();
    throw err;
  }
}

export async function linkThreadsToQuotes(env: Env): Promise<void> {
  await env.DB.prepare(
    `UPDATE email_threads SET quote_id = (
       SELECT q.id FROM quotes q WHERE lower(q.client_email) = email_threads.client_email AND q.client_email <> ''
       ORDER BY q.status IN ('draft', 'sent', 'accepted') DESC, q.id DESC LIMIT 1)
     WHERE quote_id IS NULL AND EXISTS (
       SELECT 1 FROM quotes q WHERE lower(q.client_email) = email_threads.client_email AND q.client_email <> '')`,
  ).run();
}

/** Creates the "Beyond Hub/<stage>" labels the first time, then moves threads between them. */
async function updateLabels(env: Env, token: string, storedLabels: string): Promise<void> {
  const labels = JSON.parse(storedLabels || '{}') as Record<string, string>;
  // Creating the labels takes about ten requests, so threads are labelled from the next run.
  if (!STAGES.every((s) => labels[s])) {
    await ensureLabels(env, token);
    return;
  }

  const { results } = await env.DB.prepare(
    `SELECT t.id AS thread_id, t.label_stage, p.* FROM email_threads t JOIN (${PIPELINE_SQL}) p ON p.id = t.quote_id
     ORDER BY t.last_message_at DESC LIMIT 200`,
  ).all<PipelineQuote & { thread_id: string; label_stage: string | null }>();
  const today = ukToday();
  let updates = 0;
  for (const row of results) {
    const stage = stageOf(row, today);
    if (row.label_stage === stage) continue;
    if (updates++ >= LABEL_UPDATES_PER_RUN) break;
    const remove = row.label_stage && labels[row.label_stage] ? [labels[row.label_stage]] : [];
    try {
      await gmailFetch(env, token, 'POST', `/threads/${encodeURIComponent(row.thread_id)}/modify`, { addLabelIds: [labels[stage]], removeLabelIds: remove });
    } catch (err) {
      if (!(err instanceof NotFound)) throw err;
    }
    await env.DB.prepare('UPDATE email_threads SET label_stage = ? WHERE id = ?').bind(stage, row.thread_id).run();
  }
}

async function ensureLabels(env: Env, token: string): Promise<Record<string, string>> {
  const existing = await gmailFetch<{ labels?: { id: string; name: string }[] }>(env, token, 'GET', '/labels');
  const byName = new Map((existing.labels ?? []).map((l) => [l.name, l.id]));
  const create = async (name: string) => {
    const made = await gmailFetch<{ id: string }>(env, token, 'POST', '/labels', {
      name, labelListVisibility: 'labelShow', messageListVisibility: 'show',
    });
    byName.set(name, made.id);
  };
  if (!byName.has(LABEL_PARENT)) await create(LABEL_PARENT);
  const labels: Record<string, string> = {};
  for (const stage of STAGES) {
    const name = `${LABEL_PARENT}/${stage}`;
    if (!byName.has(name)) await create(name);
    labels[stage] = byName.get(name)!;
  }
  await env.DB.prepare('UPDATE gmail_state SET labels = ? WHERE id = 1').bind(JSON.stringify(labels)).run();
  return labels;
}

// --- Sending (the morning summary) ------------------------------------------------------------

function encodeHeader(value: string): string {
  return /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${btoa(String.fromCharCode(...new TextEncoder().encode(value)))}?=`;
}

function base64Lines(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return (btoa(s).match(/.{1,76}/g) ?? []).join('\r\n');
}

/** Sends an email from the connected account (used for reminders to staff only). */
export async function sendEmail(env: Env, to: string[], subject: string, text: string, html: string): Promise<boolean> {
  const token = await accessToken(env);
  const from = await accountEmail(env);
  if (!token || !from || !to.length) return false;
  const boundary = `bh-${crypto.randomUUID()}`;
  const raw = [
    `From: Beyond Hub <${from}>`,
    `To: ${to.join(', ')}`,
    `Subject: ${encodeHeader(subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(text),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(html),
    `--${boundary}--`,
    '',
  ].join('\r\n');
  await gmailFetch(env, token, 'POST', '/messages/send', { raw: toBase64Url(new TextEncoder().encode(raw)) });
  return true;
}

export type { Stage };
