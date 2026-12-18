import type { Env } from './env';
import * as gmail from './gmail';
import { NEXT_DUE_SQL } from './invoices';
import { ukParts, ukToday } from './pipeline';
import { pushTo } from './webpush';
import { remindDuePosts, socialDigest } from './social';

export interface ReminderSettings {
  reply_hours: number;
  reply_count_weekends: number;
  digest_hour: number;
  quiet_start_hour: number;
  quiet_end_hour: number;
  reminder_recipients: string;
  gmail_labels: number;
}

export async function getReminderSettings(db: D1Database): Promise<ReminderSettings> {
  const row = await db
    .prepare(`SELECT reply_hours, reply_count_weekends, digest_hour, quiet_start_hour, quiet_end_hour, reminder_recipients, gmail_labels
      FROM settings WHERE id = 1`)
    .first<ReminderSettings>();
  return row ?? { reply_hours: 24, reply_count_weekends: 1, digest_hour: 8, quiet_start_hour: 22, quiet_end_hour: 7, reminder_recipients: '', gmail_labels: 1 };
}

/** Staff addresses only: reminders contain client details, so they never go outside the business. */
export function recipients(s: ReminderSettings, domain: string): string[] {
  return s.reminder_recipients
    .split(/[\s,;]+/)
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.endsWith(`@${domain.toLowerCase()}`) && /^[^\s@]+@[^\s@]+$/.test(e));
}

const fromDb = (t: string) => new Date(t.replace(' ', 'T') + 'Z');

/** Hours someone has been waiting. With weekends switched off, Saturday and Sunday (UK time) don't count. */
export function hoursWaiting(since: string, now: Date, countWeekends: boolean): number {
  const start = fromDb(since).getTime();
  if (countWeekends) return Math.max(0, (now.getTime() - start) / 3_600_000);
  // UK time is UTC or UTC+1; today's offset is used throughout (close enough for a reminder).
  const offset = ((ukParts(now).hour - now.getUTCHours() + 24) % 24) * 3_600_000;
  let hours = 0;
  // Counted in half-hour steps, up to 30 days back, which is plenty for a reminder.
  for (let t = Math.max(start, now.getTime() - 30 * 86_400_000); t < now.getTime(); t += 1_800_000) {
    const day = new Date(t + offset).getUTCDay();
    if (day !== 0 && day !== 6) hours += 0.5;
  }
  return hours;
}

export function isQuiet(hour: number, start: number, end: number): boolean {
  if (start === end) return false;
  return start > end ? hour >= start || hour < end : hour >= start && hour < end;
}

export interface WaitingThread {
  id: string;
  client_email: string;
  client_name: string;
  subject: string;
  last_snippet: string;
  last_message_at: string;
  quote_id: number | null;
  quote_reference: string | null;
  overdue_notified_at: string | null;
  hours: number;
  overdue: boolean;
}

/** Email threads where the client wrote last and nobody has replied (or said no reply is needed). */
export async function waitingThreads(env: Env, s?: ReminderSettings, now = new Date()): Promise<WaitingThread[]> {
  const settings = s ?? (await getReminderSettings(env.DB));
  const { results } = await env.DB.prepare(
    `SELECT t.id, t.client_email, t.client_name, t.subject, t.last_snippet, t.last_message_at, t.quote_id, t.overdue_notified_at,
       q.reference AS quote_reference
     FROM email_threads t LEFT JOIN quotes q ON q.id = t.quote_id
     WHERE t.last_direction = 'in' AND t.no_reply_needed_at IS NULL AND t.last_message_at >= datetime('now', '-60 days')
     ORDER BY t.last_message_at`,
  ).all<Omit<WaitingThread, 'hours' | 'overdue'>>();
  return results.map((t) => {
    const hours = hoursWaiting(t.last_message_at, now, Boolean(settings.reply_count_weekends));
    return { ...t, hours, overdue: hours >= settings.reply_hours };
  });
}

const who = (t: { client_name: string; client_email: string }) => t.client_name || t.client_email;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
export function waitedFor(hours: number): string {
  if (hours < 1) return 'under an hour';
  if (hours < 48) return plural(Math.floor(hours), 'hour');
  return plural(Math.floor(hours / 24), 'day');
}

/** Runs every few minutes: reads Gmail, then sends any notifications and the morning summary. */
export async function runScheduled(env: Env, now = new Date()): Promise<void> {
  try {
    await gmail.sync(env);
  } catch {
    // Recorded on the Settings page; reminders still run from what's already been read.
  }
  const s = await getReminderSettings(env.DB);
  const to = recipients(s, env.ALLOWED_DOMAIN);
  if (!to.length) return;
  const uk = ukParts(now);
  // Post reminders go at the time you chose, even inside quiet hours.
  try {
    await remindDuePosts(env, to, now);
  } catch (err) {
    console.error('Post reminders failed', err);
  }
  if (!isQuiet(uk.hour, s.quiet_start_hour, s.quiet_end_hour)) await sendNotifications(env, s, to, now);
  await maybeSendDigest(env, s, to, now);
}

async function sendNotifications(env: Env, s: ReminderSettings, to: string[], now: Date): Promise<void> {
  // New emails from clients or enquirers. Ones that arrived overnight are summed up in the morning.
  const { results: fresh } = await env.DB.prepare(
    `SELECT m.id, m.thread_id, m.from_addr, m.from_name, m.subject, t.quote_id
     FROM email_messages m JOIN email_threads t ON t.id = m.thread_id
     WHERE m.direction = 'in' AND m.notified = 0 AND m.sent_at >= datetime('now', '-1 day')
       AND m.sent_at >= COALESCE((SELECT connected_at FROM integrations WHERE id = 'google'), datetime('now'))
     ORDER BY m.sent_at`,
  ).all<{ id: string; thread_id: string; from_addr: string; from_name: string; subject: string; quote_id: number | null }>();
  if (fresh.length) {
    const first = fresh[0];
    const names = [...new Set(fresh.map((m) => m.from_name || m.from_addr))];
    await pushTo(env, to, fresh.length === 1
      ? {
          title: `New email from ${names[0]}`,
          body: first.subject || '(no subject)',
          url: first.quote_id ? `#/quote/${first.quote_id}` : '#/emails',
          tag: `new-${first.thread_id}`,
        }
      : { title: `${fresh.length} new emails`, body: `From ${names.slice(0, 4).join(', ')}${names.length > 4 ? '…' : ''}`, url: '#/emails', tag: 'new-emails' });
  }
  // Mark everything unnotified as done, including older ones, so nothing is announced twice.
  await env.DB.prepare("UPDATE email_messages SET notified = 1 WHERE notified = 0 AND direction = 'in'").run();

  // Clients still waiting for a reply after the set time: one reminder per message.
  const overdue = (await waitingThreads(env, s, now)).filter((t) => t.overdue && !t.overdue_notified_at);
  if (overdue.length) {
    const t = overdue[0];
    await pushTo(env, to, overdue.length === 1
      ? {
          title: `${who(t)} is waiting for a reply`,
          body: `${t.subject || '(no subject)'} · ${waitedFor(t.hours)}`,
          url: t.quote_id ? `#/quote/${t.quote_id}` : '#/emails',
          tag: `wait-${t.id}`,
        }
      : { title: `${overdue.length} emails waiting for a reply`, body: overdue.slice(0, 4).map(who).join(', '), url: '#/emails', tag: 'waiting' });
    await env.DB.batch(overdue.map((o) => env.DB.prepare("UPDATE email_threads SET overdue_notified_at = datetime('now') WHERE id = ?").bind(o.id)));
  }
}

const escHtml = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
const money = (pence: number) => `£${(pence / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ukDate = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
};

interface DigestSection { title: string; items: { text: string; link: string }[] }

export async function buildDigest(env: Env, s: ReminderSettings, now = new Date()): Promise<DigestSection[]> {
  const today = ukToday(now);
  const [waiting, overdueInvoices, dueSoon, agreements, prep, leads] = await Promise.all([
    waitingThreads(env, s, now),
    env.DB.prepare(
      `SELECT i.id, i.number, i.amount_due_pence - i.paid_pence AS left_pence, ${NEXT_DUE_SQL} AS next_due, q.client_name
       FROM invoices i JOIN quotes q ON q.id = i.quote_id
       WHERE i.status IN ('issued', 'part_paid') AND ${NEXT_DUE_SQL} <> '' AND ${NEXT_DUE_SQL} < ? ORDER BY next_due`,
    ).bind(today).all<{ id: number; number: string; left_pence: number; next_due: string; client_name: string }>(),
    env.DB.prepare(
      `SELECT i.id, i.number, i.amount_due_pence - i.paid_pence AS left_pence, ${NEXT_DUE_SQL} AS next_due, q.client_name
       FROM invoices i JOIN quotes q ON q.id = i.quote_id
       WHERE i.status IN ('issued', 'part_paid') AND ${NEXT_DUE_SQL} BETWEEN ? AND date(?, '+7 days') ORDER BY next_due`,
    ).bind(today, today).all<{ id: number; number: string; left_pence: number; next_due: string; client_name: string }>(),
    env.DB.prepare(
      `SELECT q.id, q.reference, q.client_name, q.event_date,
         (SELECT a.created_at FROM agreements a WHERE a.quote_id = q.id AND a.status = 'sent' ORDER BY a.id DESC LIMIT 1) AS sent_at
       FROM quotes q
       WHERE q.status = 'accepted' AND q.event_date >= ? AND q.event_date <= date(?, '+60 days')
         AND NOT EXISTS (SELECT 1 FROM agreements a WHERE a.quote_id = q.id AND a.status = 'signed')
       ORDER BY q.event_date`,
    ).bind(today, today).all<{ id: number; reference: string; client_name: string; event_date: string; sent_at: string | null }>(),
    env.DB.prepare(
      `SELECT q.id, q.reference, q.client_name, q.event_date FROM quotes q
       WHERE q.status = 'accepted' AND q.event_date BETWEEN ? AND date(?, '+7 days')
         AND NOT EXISTS (SELECT 1 FROM prep_sheets p WHERE p.quote_id = q.id AND p.data NOT IN ('', '{}'))
       ORDER BY q.event_date`,
    ).bind(today, today).all<{ id: number; reference: string; client_name: string; event_date: string }>(),
    env.DB.prepare(
      "SELECT name, channel, event_type, event_date FROM leads WHERE status = 'open' ORDER BY event_date = '', event_date, id LIMIT 20",
    ).all<{ name: string; channel: string; event_type: string; event_date: string }>(),
  ]);
  const sections: DigestSection[] = [];
  const posts = await socialDigest(env, today);
  if (posts.today.length || (posts.inUse && !posts.nextThreeDays)) {
    sections.push({
      title: posts.today.length ? `To post today (${posts.today.length})` : 'Social media',
      items: [
        ...posts.today.map((p) => ({
          text: `${p.post_time} ${p.title}${p.platforms ? ` (${p.platforms.split(',').join(', ')})` : ''}${p.status === 'ready' ? '' : ', not marked ready yet'}`,
          link: `#/post/${p.id}`,
        })),
        ...(posts.nextThreeDays || !posts.inUse ? [] : [{ text: 'Nothing planned for the next three days. Pick something from the ideas bank.', link: '#/social?tab=ideas' }]),
      ],
    });
  }
  if (leads.results.length) {
    sections.push({
      title: `Still to quote (${leads.results.length})`,
      items: leads.results.map((l) => ({
        text: [l.name, l.event_type, l.event_date ? `event ${ukDate(l.event_date)}` : 'no event date yet', l.channel ? `on ${l.channel}` : ''].filter(Boolean).join(', '),
        link: '#/pipeline',
      })),
    });
  }
  if (waiting.length) {
    const sorted = [...waiting].sort((a, b) => b.hours - a.hours);
    sections.push({
      title: `Emails waiting for a reply (${waiting.length})`,
      items: sorted.map((t) => ({
        text: `${who(t)}: ${t.subject || '(no subject)'}, waiting ${waitedFor(t.hours)}${t.overdue ? ' (overdue)' : ''}`,
        link: t.quote_id ? `#/quote/${t.quote_id}` : '#/emails',
      })),
    });
  }
  if (overdueInvoices.results.length) {
    sections.push({
      title: 'Payments overdue',
      items: overdueInvoices.results.map((i) => ({ text: `${i.client_name || 'Client'}: ${i.number}, ${money(i.left_pence)} was due ${ukDate(i.next_due)}`, link: `#/invoice/${i.id}` })),
    });
  }
  if (dueSoon.results.length) {
    sections.push({
      title: 'Payments due this week',
      items: dueSoon.results.map((i) => ({ text: `${i.client_name || 'Client'}: ${i.number}, ${money(i.left_pence)} due ${ukDate(i.next_due)}`, link: `#/invoice/${i.id}` })),
    });
  }
  if (agreements.results.length) {
    sections.push({
      title: 'Booking agreements not signed yet',
      items: agreements.results.map((q) => ({
        text: `${q.client_name || 'Client'} (${q.reference}), event ${ukDate(q.event_date)}: ${q.sent_at ? 'sent, not marked signed' : 'not generated yet'}`,
        link: `#/quote/${q.id}`,
      })),
    });
  }
  if (prep.results.length) {
    sections.push({
      title: 'Events this week without a prep sheet',
      items: prep.results.map((q) => ({ text: `${q.client_name || 'Client'} (${q.reference}), ${ukDate(q.event_date)}`, link: `#/prep/${q.id}` })),
    });
  }
  // Venue documents: certificates running out, and events coming up without a risk assessment.
  const [expiring, noRisk] = await Promise.all([
    env.DB.prepare(
      `SELECT title, expires_on FROM venue_docs WHERE quote_id IS NULL AND expires_on <> '' AND expires_on <= date(?, '+30 days')
       ORDER BY expires_on`,
    ).bind(today).all<{ title: string; expires_on: string }>(),
    env.DB.prepare(
      `SELECT q.id, q.reference, q.client_name, q.event_date FROM quotes q
       WHERE q.status = 'accepted' AND q.event_date BETWEEN ? AND date(?, '+7 days')
         AND NOT EXISTS (SELECT 1 FROM venue_docs d WHERE d.quote_id = q.id AND d.kind = 'risk_assessment')
       ORDER BY q.event_date`,
    ).bind(today, today).all<{ id: number; reference: string; client_name: string; event_date: string }>(),
  ]);
  if (expiring.results.length) {
    sections.push({
      title: 'Venue documents to renew',
      items: expiring.results.map((d) => ({
        text: `${d.title}: ${d.expires_on < today ? 'expired' : 'expires'} ${ukDate(d.expires_on)}${d.expires_on < today ? ', hidden from venues until replaced' : ''}`,
        link: '#/venue-docs',
      })),
    });
  }
  if (noRisk.results.length) {
    sections.push({
      title: 'Events this week without a risk assessment',
      items: noRisk.results.map((q) => ({ text: `${q.client_name || 'Client'} (${q.reference}), ${ukDate(q.event_date)}`, link: `#/quote/${q.id}` })),
    });
  }
  return sections;
}

export function renderDigest(sections: DigestSection[], hubUrl: string, dateLabel: string): { subject: string; text: string; html: string } {
  const waiting = sections.find((s) => s.title.startsWith('Emails waiting'))?.items.length ?? 0;
  const subject = `Beyond Hub: ${waiting ? `${plural(waiting, 'email')} waiting, ` : ''}your day on ${dateLabel}`;
  const text = [
    `Good morning. Here's what needs doing today (${dateLabel}).`,
    '',
    ...sections.flatMap((s) => [s.title, ...s.items.map((i) => `- ${i.text}\n  ${hubUrl}/${i.link}`), '']),
    `Open the hub: ${hubUrl}`,
  ].join('\n');
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#19253f;background:#f3f8fb;margin:0;padding:24px">
    <div style="max-width:600px;margin:0 auto;background:#fff;border:1px solid #c5d7ec;border-radius:10px;padding:24px">
      <h1 style="font-family:Georgia,serif;font-weight:normal;font-size:24px;margin:0 0 4px">Good morning</h1>
      <p style="color:#3f5478;margin:0 0 18px">Here's what needs doing today, ${escHtml(dateLabel)}.</p>
      ${sections.map((s) => `
        <h2 style="font-family:Georgia,serif;font-weight:normal;font-size:18px;margin:20px 0 8px">${escHtml(s.title)}</h2>
        <ul style="padding-left:18px;margin:0">${s.items.map((i) => `<li style="margin:0 0 6px"><a style="color:#19253f" href="${escHtml(`${hubUrl}/${i.link}`)}">${escHtml(i.text)}</a></li>`).join('')}</ul>`).join('')}
      <p style="margin:24px 0 0"><a href="${escHtml(hubUrl)}" style="background:#19253f;color:#f3f8fb;padding:9px 16px;border-radius:6px;text-decoration:none">Open the hub</a></p>
    </div>
    <p style="text-align:center;color:#3f5478;font-size:12px">Sent by Beyond Hub. Change reminders under Settings.</p>
  </body></html>`;
  return { subject, text, html };
}

async function maybeSendDigest(env: Env, s: ReminderSettings, to: string[], now: Date): Promise<void> {
  const uk = ukParts(now);
  // Sent once a day, in the three hours from the chosen time (so a missed run doesn't skip the day).
  if (uk.hour < s.digest_hour || uk.hour >= s.digest_hour + 3) return;
  const state = await env.DB.prepare('SELECT last_digest_on FROM gmail_state WHERE id = 1').first<{ last_digest_on: string | null }>();
  if (state?.last_digest_on === uk.date) return;
  if (!(await gmail.accountEmail(env))) return;
  // Claim today first, so two runs at once can't both send it.
  const claimed = await env.DB.prepare('UPDATE gmail_state SET last_digest_on = ? WHERE id = 1 AND (last_digest_on IS NULL OR last_digest_on <> ?)')
    .bind(uk.date, uk.date)
    .run();
  if (!claimed.meta.changes) return;
  const sections = await buildDigest(env, s, now);
  if (!sections.length) return; // nothing to report: no email
  const hubUrl = `https://${env.HUB_HOST || 'hub.beyondscrumptious.com'}`;
  const label = new Date(`${uk.date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const digest = renderDigest(sections, hubUrl, label);
  try {
    await gmail.sendEmail(env, to, digest.subject, digest.text, digest.html);
  } catch (err) {
    console.error('Morning summary failed', err);
    await env.DB.prepare('UPDATE gmail_state SET last_digest_on = NULL WHERE id = 1').run();
  }
}
