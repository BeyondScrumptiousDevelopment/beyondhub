// Where each booking is, worked out from its quote, invoices, agreement and prep sheet.

export const STAGES = [
  'Enquiry', 'Quoted', 'Accepted', 'Deposit paid', 'Agreement signed', 'Prepped', 'Event done', 'Paid in full', 'Declined',
] as const;
export type Stage = (typeof STAGES)[number];

export interface PipelineQuote {
  id: number;
  reference: string;
  status: string;
  client_name: string;
  client_email: string;
  event_type: string;
  event_date: string;
  total_pence: number;
  paid_pence: number;
  agreement_signed: number;
  prepped: number;
  updated_at: string;
}

/** One row per quote, with what's been paid and whether the agreement and prep sheet are done. */
export const PIPELINE_SQL = `
  SELECT q.id, q.reference, q.status, q.client_name, q.client_email, q.event_type, q.event_date, q.total_pence, q.updated_at,
    COALESCE((SELECT SUM(paid_pence) FROM invoices WHERE quote_id = q.id AND status <> 'void'), 0) AS paid_pence,
    EXISTS (SELECT 1 FROM agreements WHERE quote_id = q.id AND status = 'signed') AS agreement_signed,
    EXISTS (SELECT 1 FROM prep_sheets WHERE quote_id = q.id AND data NOT IN ('', '{}')) AS prepped
  FROM quotes q`;

export function stageOf(q: PipelineQuote, today: string): Stage {
  if (q.status === 'declined') return 'Declined';
  if (q.status === 'draft') return 'Enquiry';
  if (q.status === 'sent') return 'Quoted';
  const paidInFull = q.total_pence > 0 && q.paid_pence >= q.total_pence;
  if (q.event_date && q.event_date < today) return paidInFull ? 'Paid in full' : 'Event done';
  if (q.prepped) return 'Prepped';
  if (q.agreement_signed) return 'Agreement signed';
  if (q.paid_pence > 0) return 'Deposit paid';
  return 'Accepted';
}

/** Today's date in the UK, as YYYY-MM-DD. */
export function ukToday(now = new Date()): string {
  return ukParts(now).date;
}

let ukFormat: Intl.DateTimeFormat | null = null;

export function ukParts(now: Date): { date: string; hour: number; minute: number; weekday: number } {
  ukFormat ??= new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  });
  const parts = Object.fromEntries(
    ukFormat
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) % 24, minute: Number(parts.minute), weekday };
}
