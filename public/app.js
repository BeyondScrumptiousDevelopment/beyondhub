'use strict';

// ---------- helpers ----------

const app = document.getElementById('app');

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function money(pence) {
  return '£' + (Number(pence || 0) / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function toPence(pounds) {
  const n = Number(String(pounds).replace(/[£,\s]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

function toPounds(pence) {
  return (Number(pence || 0) / 100).toFixed(2);
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? iso + 'T00:00:00' : iso.replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function toast(message, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = 'toast no-print' + (isError ? ' error' : '');
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.hidden = true; }, isError ? 7000 : 2500);
}

async function api(path, options = {}) {
  // The server rejects changes without this header, which other websites can't add.
  const init = { ...options, headers: { 'X-Requested-With': 'beyondhub', ...(options.headers || {}) } };
  if (options.json !== undefined) {
    init.body = JSON.stringify(options.json);
    init.headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, init);
  const type = res.headers.get('Content-Type') || '';
  const data = type.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const err = new Error((data && data.error) || (typeof data === 'string' && data) || `Request failed (${res.status})`);
    err.data = data;
    throw err;
  }
  return data;
}

function badge(status) {
  return `<span class="badge ${esc(status)}">${esc(String(status).replace(/_/g, ' '))}</span>`;
}

// Computes the same totals as the server (src/pricing.ts) so the editor updates live.
function computeTotals(items, discountPence, vatRate, depositPercent, depositFixedPence = null) {
  const lines = items.reduce((sum, i) => sum + Math.round(Number(i.quantity || 0) * Number(i.unit_price_pence || 0)), 0);
  const subtotal = Math.max(0, lines - Math.max(0, discountPence || 0));
  const vat = Math.round((subtotal * (vatRate || 0)) / 100);
  const total = subtotal + vat;
  const deposit = depositFixedPence !== null && depositFixedPence !== undefined
    ? Math.min(depositFixedPence, total)
    : Math.round((total * (depositPercent || 0)) / 100);
  return { lines, subtotal, vat, total, deposit };
}

function depositLabel(t, depositPercent, fixed) {
  if (t.deposit >= t.total) return 'Full payment to confirm the order';
  return fixed !== null && fixed !== undefined ? 'Deposit to secure the date' : `Deposit to secure the date (${depositPercent}%)`;
}

// ---------- payment dates ----------

const PAYMENT_RULES = {
  none: 'No set rule',
  pancake: 'Pancake Station: 1 month before the event',
  cake: 'Cake: 1 week before collection',
  custom: 'Custom date',
};

function isoToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseIso(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  return m ? { y: Number(m[1]), m: Number(m[2]) - 1, d: Number(m[3]) } : null;
}

function toIso(y, m, d) {
  const date = new Date(Date.UTC(y, m, d));
  return date.toISOString().slice(0, 10);
}

/** Same day of the month, n months away; 31 March minus a month is 28/29 February, not 3 March. */
function addMonths(iso, n) {
  const p = parseIso(iso);
  if (!p) return '';
  const target = new Date(Date.UTC(p.y, p.m + n, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return toIso(target.getUTCFullYear(), target.getUTCMonth(), Math.min(p.d, lastDay));
}

function addDays(iso, n) {
  const p = parseIso(iso);
  return p ? toIso(p.y, p.m, p.d + n) : '';
}

function daysBetween(fromIso, toIsoDate) {
  const a = parseIso(fromIso);
  const b = parseIso(toIsoDate);
  if (!a || !b) return null;
  return Math.round((Date.UTC(b.y, b.m, b.d) - Date.UTC(a.y, a.m, a.d)) / 86400000);
}

function detectPaymentRule(items) {
  const text = items.map((i) => i.description).join(' ');
  if (/pancake station/i.test(text)) return 'pancake';
  if (/\bcake\b/i.test(text)) return 'cake';
  return 'none';
}

function dueDateFromRule(rule, eventDate) {
  if (rule === 'pancake') return addMonths(eventDate, -1);
  if (rule === 'cake') return addDays(eventDate, -7);
  return '';
}

function longDate(iso) {
  const p = parseIso(iso);
  if (!p) return '';
  return new Date(Date.UTC(p.y, p.m, p.d)).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

// ---------- router ----------

const routes = {
  home: renderHome,
  'venue-docs': renderVenueDocs,
  pipeline: renderPipeline,
  emails: renderEmails,
  social: renderSocial,
  post: renderPost,
  quotes: renderQuotes,
  new: renderNewEnquiry,
  inbox: renderInbox,
  quote: renderQuote,
  invoices: renderInvoicesList,
  invoice: renderInvoice,
  prep: renderPrep,
  'new-invoice': renderNewInvoice,
  enquiry: renderEnquiry,
  sop: renderSop,
  prices: renderPrices,
  settings: renderSettings,
};

let unsavedChanges = false;
let currentHash = location.hash;

async function route() {
  currentHash = location.hash;
  const [, name = 'home', id] = location.hash.split('?')[0].split('/');
  const section = { post: 'social', quote: 'quotes', invoice: 'invoices', enquiry: 'inbox', prep: 'quotes', 'new-invoice': 'invoices' }[name] || name;
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === section));
  unsavedChanges = false;
  app.innerHTML = '<p class="muted">Loading…</p>';
  try {
    await (routes[name] || renderHome)(id);
  } catch (err) {
    app.innerHTML = `<div class="warn">${esc(err.message)}</div>`;
  }
}

window.addEventListener('hashchange', () => {
  if (unsavedChanges && !confirm('You have unsaved changes. Leave this page anyway?')) {
    history.replaceState(null, '', currentHash);
    return;
  }
  route();
});
window.addEventListener('beforeunload', (e) => { if (unsavedChanges) e.preventDefault(); });

const mePromise = api('/api/me').catch(() => ({ email: '' }));
mePromise.then((me) => {
  document.getElementById('me').textContent = me.email;
  // Hides admin-only buttons; the server refuses those actions for everyone else regardless.
  document.body.classList.toggle('not-admin', me.is_admin === false);
});
route();

// ---------- home ----------

function firstName(email) {
  const local = String(email || '').split('@')[0].split(/[._-]/)[0];
  return local ? local[0].toUpperCase() + local.slice(1) : '';
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

function shortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00:00');
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

async function renderHome() {
  const [me, d] = await Promise.all([mePromise, api('/api/dashboard')]);
  const c = d.counts || {};
  const n = (v) => Number(v || 0);
  const name = firstName(me.email);
  const today = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  const tile = (href, label, value, sub) =>
    `<a class="tile" href="${href}"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${sub}</div></a>`;

  app.innerHTML = `
    <section class="hero">
      <p class="hello">${greeting()}${name ? `, <em>${esc(name)}</em>` : ''}</p>
      <p class="today">${esc(today)}</p>
      <label for="quick-text" class="muted">Paste a WhatsApp chat or enquiry to draft a quote</label>
      <textarea id="quick-text" placeholder="Paste the conversation here…"></textarea>
      <div class="row">
        <button id="quick-go" class="primary">Draft quote</button>
        <a class="button" href="#/new">Upload an export instead</a>
        <button id="quick-manual">Write a quote manually</button>
        <span id="quick-state" class="muted"></span>
      </div>
    </section>

    <div class="tiles">
      ${tile('#/quotes?status=draft', 'Needs checking', n(c.needs_checking), `${n(c.drafts)} draft${n(c.drafts) === 1 ? '' : 's'} in total`)}
      ${tile('#/quotes?status=sent', 'Awaiting reply', n(c.awaiting_reply), 'quotes sent to clients')}
      ${tile('#/quotes?status=accepted', 'Accepted this month', n(c.accepted_this_month), `${money(c.accepted_value_this_month)} booked`)}
      ${tile('#/quotes?status=accepted', 'Events coming up', n(c.events_next_30_days), 'in the next 30 days')}
      ${n(c.gmail_connected) ? tile('#/emails', 'Emails waiting', n(c.emails_waiting), n(c.emails_overdue) ? `${n(c.emails_overdue)} past your reply time` : 'for a reply') : ''}
      ${tile('#/invoices?status=unpaid', 'Unpaid invoices', n(c.unpaid_invoices), `${money(c.unpaid_value)} due${n(c.overdue_invoices) ? ` · ${n(c.overdue_invoices)} overdue` : ''}`)}
    </div>

    <div class="piping" aria-hidden="true"></div>

    <div class="home-cols">
      <section class="panel">
        <h2>Coming up</h2>
        ${d.upcoming.length ? d.upcoming.map((q) => `
          <a class="list-row" href="#/quote/${q.id}">
            <span class="when">${esc(shortDate(q.event_date))}</span>
            <span class="what"><div>${esc(q.client_name) || 'Client'} · ${esc(q.event_type) || 'Event'}</div>
              <div class="muted">${[q.event_time, q.venue, q.guests ? q.guests + ' guests' : ''].filter(Boolean).map(esc).join(' · ')}</div></span>
            <span class="amount">${money(q.total_pence)}</span>
          </a>`).join('') : '<p class="muted">No accepted bookings coming up yet.</p>'}
      </section>
      <section class="panel">
        <h2>Needs your attention</h2>
        ${(d.to_quote || []).map((l) => `
          <a class="list-row" href="#/pipeline">
            <span class="what"><div>${esc(l.name)}${l.event_type ? ' · ' + esc(l.event_type) : ''}</div>
              <div class="muted">To quote${l.event_date ? ' · event ' + esc(shortDate(l.event_date)) : ''}${l.channel ? ' · on ' + esc(l.channel) : ''}</div></span>
            <span class="flag ${eventUrgency(l.event_date).level}">${esc(eventUrgency(l.event_date).text)}</span>
          </a>`).join('')}
        ${(d.waiting_emails || []).map((t) => `
          <a class="list-row" href="${t.quote_id ? `#/quote/${t.quote_id}` : '#/emails'}">
            <span class="what"><div>${esc(t.client_name)}</div>
              <div class="muted">${esc(t.subject) || '(no subject)'} · waiting ${esc(t.waited)}</div></span>
            <span class="flag">Reply</span>
          </a>`).join('')}
        ${(d.payments_due || []).map((q) => `
          <a class="list-row" href="#/quote/${q.id}">
            <span class="what"><div>${esc(q.client_name) || 'Client'} · ${esc(q.reference)}</div>
              <div class="muted">Final payment due ${esc(shortDate(q.final_payment_due))}</div></span>
            <span class="flag">Payment due</span>
          </a>`).join('')}
        ${d.failed.map((e) => `
          <a class="list-row" href="#/enquiry/${e.id}">
            <span class="what"><div>${esc(e.subject) || 'Enquiry'}</div><div class="muted">Couldn't draft: ${esc(e.error)}</div></span>
            <span class="flag">Retry</span>
          </a>`).join('')}
        ${d.attention.length ? d.attention.map((q) => `
          <a class="list-row" href="#/quote/${q.id}">
            <span class="what"><div>${esc(q.client_name) || 'Unknown client'} · ${esc(q.reference)}</div>
              <div class="muted">${q.status === 'sent' ? 'Sent, waiting for a reply' : 'Draft'}${q.event_date ? ' · ' + esc(shortDate(q.event_date)) : ''}</div></span>
            ${q.needs_checking ? '<span class="flag">Check prices</span>' : `<span class="amount">${money(q.total_pence)}</span>`}
          </a>`).join('') : (d.failed.length || (d.payments_due || []).length || (d.waiting_emails || []).length || (d.to_quote || []).length ? '' : '<p class="muted">All caught up.</p>')}
      </section>
    </div>`;

  document.getElementById('quick-manual').addEventListener('click', async () => {
    const { id } = await api('/api/quotes', { method: 'POST' });
    location.hash = `#/quote/${id}`;
  });
  document.getElementById('quick-go').addEventListener('click', async (e) => {
    const text = document.getElementById('quick-text').value.trim();
    if (!text) { toast('Paste a conversation first.', true); return; }
    const form = new FormData();
    form.set('text', text);
    e.target.disabled = true;
    document.getElementById('quick-state').textContent = 'Reading the chat and drafting your quote…';
    try {
      const res = await api('/api/enquiries', { method: 'POST', body: form });
      location.hash = `#/quote/${res.quote_id}`;
    } catch (err) {
      toast(err.message, true);
      if (err.data && err.data.enquiry_id) location.hash = `#/enquiry/${err.data.enquiry_id}`;
    } finally {
      e.target.disabled = false;
      const state = document.getElementById('quick-state');
      if (state) state.textContent = '';
    }
  });
}

// ---------- quotes list ----------

async function renderQuotes() {
  app.innerHTML = `
    <div class="row"><h1>Quotes</h1><span class="spacer"></span>
      <a class="button" href="#/new">New enquiry</a>
      <button id="blank">Write a quote manually</button></div>
    <div class="panel">
      <div class="row">
        <input id="search" placeholder="Search client, reference, venue…" style="flex:1;min-width:200px">
        <select id="status" style="width:auto">
          <option value="">All statuses</option><option>draft</option><option>sent</option><option>accepted</option><option>declined</option>
        </select>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Ref</th><th>Client</th><th>Event</th><th>Date</th><th class="num">Total</th><th>Status</th><th>Updated</th></tr></thead>
        <tbody id="rows"></tbody>
      </table></div>
    </div>`;
  const wantedStatus = new URLSearchParams(location.hash.split('?')[1] || '').get('status');
  if (wantedStatus) document.getElementById('status').value = wantedStatus;
  const load = async () => {
    const q = encodeURIComponent(document.getElementById('search').value);
    const status = encodeURIComponent(document.getElementById('status').value);
    const rows = await api(`/api/quotes?q=${q}&status=${status}`);
    document.getElementById('rows').innerHTML = rows.length
      ? rows.map((r) => `
        <tr class="clickable" data-id="${r.id}">
          <td>${esc(r.reference)}</td><td>${esc(r.client_name) || '<span class="muted">Unknown</span>'}</td>
          <td>${esc(r.event_type)}${r.guests ? ` · ${esc(r.guests)} guests` : ''}</td>
          <td>${esc(formatDate(r.event_date))}</td><td class="num">${money(r.total_pence)}</td>
          <td>${badge(r.status)}</td><td class="muted">${esc(formatDate(r.updated_at))}</td>
        </tr>`).join('')
      : '<tr><td colspan="7" class="muted">No quotes yet. Start with a new enquiry.</td></tr>';
  };
  let timer;
  document.getElementById('search').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 250); });
  document.getElementById('status').addEventListener('change', load);
  document.getElementById('rows').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (tr) location.hash = `#/quote/${tr.dataset.id}`;
  });
  document.getElementById('blank').addEventListener('click', async () => {
    const { id } = await api('/api/quotes', { method: 'POST' });
    location.hash = `#/quote/${id}`;
  });
  await load();
}

// ---------- new enquiry ----------

async function renderNewEnquiry() {
  app.innerHTML = `
    <h1>New enquiry</h1>
    <div class="panel">
      <p class="muted">Paste the conversation, or upload a WhatsApp export (in the chat: ⋮ / contact name → Export chat → Without media).
      You can also email the export to your quotes address and it will appear under Enquiries.</p>
      <label>Label (optional)<input id="subject" placeholder="e.g. Sarah – 40th birthday"></label><br>
      <label>Conversation<textarea id="text" class="tall" placeholder="Paste the WhatsApp chat or email here"></textarea></label><br>
      <label>…or upload a WhatsApp export (.txt or .zip)<input id="file" type="file" accept=".txt,.zip,text/plain,application/zip"></label><br>
      <div class="row"><button id="go" class="primary">Draft quote</button><span id="state" class="muted"></span></div>
    </div>`;
  document.getElementById('go').addEventListener('click', async (e) => {
    const form = new FormData();
    form.set('subject', document.getElementById('subject').value);
    form.set('text', document.getElementById('text').value);
    const file = document.getElementById('file').files[0];
    if (file) form.set('file', file);
    e.target.disabled = true;
    document.getElementById('state').textContent = 'Reading the chat and drafting the quote. This usually takes under a minute…';
    try {
      const res = await api('/api/enquiries', { method: 'POST', body: form });
      location.hash = `#/quote/${res.quote_id}`;
    } catch (err) {
      toast(err.message, true);
      if (err.data && err.data.enquiry_id) location.hash = `#/enquiry/${err.data.enquiry_id}`;
    } finally {
      e.target.disabled = false;
      document.getElementById('state').textContent = '';
    }
  });
}

// ---------- inbox ----------

async function renderInbox() {
  const rows = await api('/api/enquiries');
  app.innerHTML = `
    <div class="row"><h1>Enquiries</h1><span class="spacer"></span><button id="refresh">Refresh</button></div>
    <div class="panel"><div class="table-wrap"><table>
      <thead><tr><th>Received</th><th>From</th><th>Enquiry</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows.length ? rows.map((r) => `
        <tr>
          <td class="muted">${esc(formatDate(r.received_at))}<br>${esc(r.source)}</td>
          <td>${esc(r.submitted_by)}</td>
          <td><a href="#/enquiry/${r.id}">${esc(r.subject) || 'Untitled'}</a><div class="muted">${esc(r.preview.slice(0, 140))}…</div>
            ${r.error ? `<div class="muted" style="color:var(--danger)">${esc(r.error)}</div>` : ''}</td>
          <td>${badge(r.status)}</td>
          <td class="num">${r.quote_id ? `<a class="button" href="#/quote/${r.quote_id}">Open quote</a>` : ''}</td>
        </tr>`).join('') : '<tr><td colspan="5" class="muted">Nothing here yet.</td></tr>'}</tbody>
    </table></div></div>`;
  document.getElementById('refresh').addEventListener('click', route);
}

async function renderEnquiry(id) {
  const e = await api(`/api/enquiries/${id}`);
  app.innerHTML = `
    <div class="row"><h1>${esc(e.subject) || 'Enquiry'}</h1><span class="spacer"></span>${badge(e.status)}</div>
    <div class="panel">
      <p class="muted">${esc(e.source)} · ${esc(e.submitted_by)} · ${esc(formatDate(e.received_at))}</p>
      ${e.error ? `<div class="warn">${esc(e.error)}</div><br>` : ''}
      <pre class="raw">${esc(e.raw_text)}</pre>
      <div class="row">
        <button id="draft" class="primary">${e.status === 'drafted' ? 'Draft another quote' : 'Draft quote'}</button>
        <button id="delete" class="danger admin-only">Delete enquiry</button>
        <span id="state" class="muted"></span>
      </div>
    </div>`;
  document.getElementById('draft').addEventListener('click', async (ev) => {
    ev.target.disabled = true;
    document.getElementById('state').textContent = 'Drafting…';
    try {
      const res = await api(`/api/enquiries/${id}/draft`, { method: 'POST' });
      location.hash = `#/quote/${res.quote_id}`;
    } catch (err) {
      toast(err.message, true);
      route();
    }
  });
  document.getElementById('delete').addEventListener('click', async () => {
    if (!confirm('Delete this enquiry? Any quotes made from it are kept.')) return;
    await api(`/api/enquiries/${id}`, { method: 'DELETE' });
    location.hash = '#/inbox';
  });
}

// ---------- quote editor ----------

async function renderQuote(id) {
  const [quote, prices, settings, fa] = await Promise.all([
    api(`/api/quotes/${id}`), api('/api/prices'), api('/api/settings'), api('/api/freeagent/status'),
  ]);
  const activePrices = prices.filter((p) => p.active);
  const q = quote;

  const field = (key, label, type = 'text') =>
    `<label>${label}<input data-field="${key}" type="${type}" value="${esc(q[key] ?? '')}"></label>`;

  app.innerHTML = `
    <div class="editor">
      <div class="row">
        <h1>${esc(q.reference)}</h1>
        <select data-field="status" style="width:auto">${['draft', 'sent', 'accepted', 'declined']
          .map((s) => `<option ${s === q.status ? 'selected' : ''}>${s}</option>`).join('')}</select>
        <span class="spacer"></span>
        ${q.enquiry_id ? `<a class="button" href="#/enquiry/${q.enquiry_id}">View enquiry</a>` : ''}
        ${/^https:\/\/[a-z0-9-]+\.freeagent\.com\//.test(q.freeagent_url || '') ? `<a class="button" href="${esc(q.freeagent_url)}" target="_blank" rel="noopener noreferrer">Open in FreeAgent</a>` : ''}
        ${fa.connected && !q.freeagent_status ? `<button id="freeagent" ${q.status === 'accepted' ? '' : 'disabled'} title="For accepted quotes">Send to FreeAgent</button>` : ''}
        <button id="pdf">Download PDF</button>
        <button id="duplicate">Duplicate</button>
        <button id="delete" class="danger admin-only">Delete</button>
        <button id="save" class="primary">Save</button>
      </div>
      <p class="muted">Created by ${esc(q.created_by)} · last saved ${esc(formatDate(q.updated_at))} by ${esc(q.updated_by)}
        ${q.freeagent_sent_at ? ` · sent to FreeAgent ${esc(formatDate(q.freeagent_sent_at))}. Later edits here don't update FreeAgent.` : ''}</p>

      <div id="review-warning"></div>

      <div class="panel">
        <h2 style="margin-top:0">Client and event</h2>
        <div class="grid">
          ${field('client_name', 'Client name')}${field('client_phone', 'Phone')}${field('client_email', 'Email', 'email')}
          ${field('event_type', 'Event type')}${field('event_date', 'Event date', 'date')}${field('event_time', 'Time')}
          ${field('venue', 'Venue')}${field('guests', 'Guests', 'number')}
          <label>Billing address<textarea data-field="client_address" rows="2" style="min-height:0">${esc(q.client_address ?? '')}</textarea></label>
        </div><br>
        <label>Summary<textarea data-field="summary">${esc(q.summary)}</textarea></label>
      </div>

      <div class="panel">
        <h2 style="margin-top:0">Line items</h2>
        <div class="table-wrap"><table>
          <thead><tr><th style="width:40%">Description</th><th class="num">Qty</th><th>Unit</th><th class="num">Unit price £</th><th class="num">Line total</th><th></th></tr></thead>
          <tbody id="lines"></tbody>
        </table></div><br>
        <div class="row">
          <select id="add-price" style="width:auto;max-width:100%">
            <option value="">Add from price list…</option>
            ${activePrices.map((p) => `<option value="${p.id}">${esc(p.category ? p.category + ' – ' : '')}${esc(p.name)} (${money(p.price_pence)} / ${esc(p.unit)})</option>`).join('')}
          </select>
          <button id="add-custom">Add custom line</button>
        </div>
        <br>
        <div class="row" style="align-items:flex-start">
          <div class="grid" style="flex:1;min-width:240px">
            <label>Discount £<input id="discount" type="number" step="0.01" min="0" value="${toPounds(q.discount_pence)}"></label>
            <label>VAT %<input id="vat" type="number" step="0.1" min="0" value="${esc(q.vat_rate_percent)}"></label>
            <label>Deposit %<input id="deposit" type="number" step="1" min="0" value="${esc(q.deposit_percent)}"></label>
            <label>…or fixed deposit £<input id="deposit-fixed" type="number" step="0.01" min="0" placeholder="Uses % if empty"
              value="${q.deposit_fixed_pence === null ? '' : toPounds(q.deposit_fixed_pence)}"></label>
          </div>
          <div class="totals" id="totals"></div>
        </div>
      </div>

      <div class="panel">
        <div class="row"><h2 style="margin:0">Booking agreement</h2><span class="spacer"></span>
          <a class="button" href="#/prep/${q.id}">Event prep sheet</a></div>
        <div id="agreement-box" style="margin-top:10px"></div>
      </div>

      <div class="panel" id="venue-panel">
        <div class="row"><h2 style="margin:0">Venue documents</h2><span class="spacer"></span>
          <a class="button" href="#/venue-docs">Business documents</a></div>
        <div id="venue-box" style="margin-top:10px"><p class="muted">Loading…</p></div>
      </div>

      <div class="panel" id="invoices-panel">
        <h2 style="margin-top:0">Invoices</h2>
        <div id="invoice-list"></div>
        <div id="invoice-new"></div>
      </div>

      <div class="panel" id="emails-panel">
        <h2 style="margin-top:0">Emails</h2>
        <div id="email-timeline"><p class="muted">Loading…</p></div>
      </div>

      <div class="panel">
        <h2 style="margin-top:0">Payment dates</h2>
        <div class="grid">
          <label>Final payment rule<select id="pay-rule">${Object.entries(PAYMENT_RULES)
            .map(([value, label]) => `<option value="${value}">${esc(label)}</option>`).join('')}</select></label>
          <label>Final payment due<input id="pay-due" type="date"></label>
          <label>Invoice issue date<input id="pay-issue" type="date" value="${isoToday()}"></label>
        </div>
        <div id="pay-result" style="margin-top:12px"></div>
      </div>

      <div class="panel">
        <h2 style="margin-top:0">Still to ask the client</h2>
        <textarea id="questions" placeholder="One question per line">${esc((q.questions || []).join('\n'))}</textarea>
        <h2>Notes on the quote (client sees these)</h2>
        <textarea data-field="client_notes">${esc(q.client_notes)}</textarea>
        <h2>Internal notes (staff only)</h2>
        <textarea data-field="internal_notes">${esc(q.internal_notes)}</textarea>
      </div>

      <div class="panel">
        <div class="row"><h2 style="margin:0">WhatsApp reply</h2><span class="spacer"></span><button id="copy">Copy</button></div><br>
        <textarea data-field="reply_message" style="min-height:200px">${esc(q.reply_message)}</textarea>
      </div>
    </div>
`;

  const items = (q.line_items || []).map((i) => ({ ...i }));

  function renderLines() {
    document.getElementById('lines').innerHTML = items.length ? items.map((i, idx) => `
      <tr class="${i.needs_review ? 'review' : ''}" data-idx="${idx}">
        <td><input data-k="description" value="${esc(i.description)}">
          ${i.needs_review ? `<div class="muted">⚠ ${esc(i.review_reason || 'Check this line')} <button data-act="ok" style="padding:2px 8px">Checked</button></div>` : ''}
          ${i.price_item_id ? '<div class="muted">From price list</div>' : ''}</td>
        <td class="num"><input data-k="quantity" type="number" step="any" value="${esc(i.quantity)}" style="width:80px"></td>
        <td><input data-k="unit" value="${esc(i.unit)}" style="width:110px"></td>
        <td class="num"><input data-k="unit_price" type="number" step="0.01" value="${toPounds(i.unit_price_pence)}" style="width:100px"></td>
        <td class="num">${money(Math.round(Number(i.quantity || 0) * Number(i.unit_price_pence || 0)))}</td>
        <td class="num"><button data-act="up" title="Move up">↑</button> <button data-act="remove" class="danger" title="Remove">✕</button></td>
      </tr>`).join('') : '<tr><td colspan="6" class="muted">No lines yet.</td></tr>';
    renderTotals();
  }

  function fixedDeposit() {
    const v = document.getElementById('deposit-fixed').value.trim();
    return v === '' ? null : toPence(v);
  }

  const payRule = document.getElementById('pay-rule');
  const payDue = document.getElementById('pay-due');
  const payIssue = document.getElementById('pay-issue');
  const eventDateInput = app.querySelector('[data-field="event_date"]');
  // Until someone picks a rule, suggest one from what's on the quote.
  payRule.value = q.payment_rule || detectPaymentRule(items);
  payDue.value = q.final_payment_due || dueDateFromRule(payRule.value, q.event_date);

  function refreshDueDate() {
    if (payRule.value !== 'custom') payDue.value = dueDateFromRule(payRule.value, eventDateInput.value);
    renderTotals();
  }
  payRule.addEventListener('change', () => { unsavedChanges = true; refreshDueDate(); });
  eventDateInput.addEventListener('change', refreshDueDate);
  payDue.addEventListener('input', () => { unsavedChanges = true; payRule.value = 'custom'; renderTotals(); });
  payIssue.addEventListener('input', () => renderTotals());

  function renderPayment(t) {
    const out = document.getElementById('pay-result');
    const due = payDue.value;
    if (!due) {
      out.innerHTML = `<p class="muted">${payRule.value !== 'none' && !eventDateInput.value ? 'Add the event date to work out the final payment date.' : 'Choose a rule, or set the final payment date yourself.'}</p>`;
      return;
    }
    const balance = t.total - (t.deposit < t.total ? t.deposit : 0);
    const days = daysBetween(payIssue.value, due);
    const terms = days === null ? null : Math.max(0, days);
    out.innerHTML = `
      <div class="row" style="align-items:center">
        <div><div class="muted">Payment terms to enter in FreeAgent</div>
          <div style="font: 400 30px/1.1 var(--font-head)">${terms === null ? '–' : `${terms} day${terms === 1 ? '' : 's'}`}</div></div>
        ${terms === null ? '' : '<button id="copy-terms">Copy</button>'}
      </div>
      <p style="margin:8px 0 0">${t.deposit && t.deposit < t.total ? 'Balance' : 'Payment'} of <strong>${money(balance)}</strong> due on <strong>${esc(longDate(due))}</strong>,
        counted from an invoice issued on ${esc(longDate(payIssue.value))}.</p>
      ${days !== null && days < 0 ? '<div class="warn" style="margin-top:8px">That due date is before the invoice date, so enter 0 days (due on receipt).</div>' : ''}`;
    const copy = document.getElementById('copy-terms');
    if (copy) copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(String(terms)); toast(`Copied ${terms}`); } catch { toast('Copy failed: type it in instead', true); }
    });
  }

  function renderTotals() {
    const t = computeTotals(items, toPence(document.getElementById('discount').value),
      Number(document.getElementById('vat').value), Number(document.getElementById('deposit').value), fixedDeposit());
    document.getElementById('totals').innerHTML = `
      <div><span>Items</span><span>${money(t.lines)}</span></div>
      ${t.lines !== t.subtotal ? `<div><span>Discount</span><span>−${money(t.lines - t.subtotal)}</span></div>` : ''}
      <div><span>Subtotal</span><span>${money(t.subtotal)}</span></div>
      ${t.vat ? `<div><span>VAT</span><span>${money(t.vat)}</span></div>` : ''}
      <div class="grand"><span>Total</span><span>${money(t.total)}</span></div>
      ${t.deposit ? `<div class="muted"><span>${esc(depositLabel(t, document.getElementById('deposit').value, fixedDeposit()))}</span><span>${money(t.deposit)}</span></div>` : ''}`;
    renderPayment(t);
    const flagged = items.filter((i) => i.needs_review).length;
    document.getElementById('review-warning').innerHTML = flagged
      ? `<div class="warn">${flagged} line${flagged > 1 ? 's need' : ' needs'} checking before this quote goes out (highlighted below).</div><br>`
      : '';
  }

  const lines = document.getElementById('lines');
  lines.addEventListener('input', (e) => {
    const tr = e.target.closest('tr[data-idx]');
    if (!tr) return;
    const item = items[Number(tr.dataset.idx)];
    const k = e.target.dataset.k;
    if (k === 'unit_price') {
      item.unit_price_pence = toPence(e.target.value);
      item.price_item_id = null; // a hand-set price is no longer the list price
    } else if (k === 'quantity') {
      item.quantity = Number(e.target.value);
    } else {
      item[k] = e.target.value;
    }
    unsavedChanges = true;
    tr.children[4].textContent = money(Math.round(Number(item.quantity || 0) * Number(item.unit_price_pence || 0)));
    renderTotals();
  });
  lines.addEventListener('click', (e) => {
    const act = e.target.dataset.act;
    const tr = e.target.closest('tr[data-idx]');
    if (!act || !tr) return;
    const idx = Number(tr.dataset.idx);
    if (act === 'remove') items.splice(idx, 1);
    if (act === 'up' && idx > 0) [items[idx - 1], items[idx]] = [items[idx], items[idx - 1]];
    if (act === 'ok') { items[idx].needs_review = false; items[idx].review_reason = ''; }
    unsavedChanges = true;
    renderLines();
  });
  document.getElementById('add-price').addEventListener('change', (e) => {
    const p = activePrices.find((x) => String(x.id) === e.target.value);
    if (!p) return;
    items.push({ description: p.name, quantity: 1, unit: p.unit, unit_price_pence: p.price_pence, price_item_id: p.id, needs_review: false, review_reason: '' });
    e.target.value = '';
    unsavedChanges = true;
    renderLines();
  });
  document.getElementById('add-custom').addEventListener('click', () => {
    items.push({ description: '', quantity: 1, unit: 'each', unit_price_pence: 0, price_item_id: null, needs_review: false, review_reason: '' });
    unsavedChanges = true;
    renderLines();
  });
  ['discount', 'vat', 'deposit', 'deposit-fixed'].forEach((id) => document.getElementById(id).addEventListener('input', () => { unsavedChanges = true; renderTotals(); }));
  app.querySelectorAll('[data-field], #questions').forEach((el) => el.addEventListener('input', () => { unsavedChanges = true; }));

  function collect() {
    const data = { ...q };
    app.querySelectorAll('[data-field]').forEach((el) => { data[el.dataset.field] = el.value; });
    data.guests = data.guests === '' ? null : Number(data.guests);
    data.line_items = items;
    data.discount_pence = toPence(document.getElementById('discount').value);
    data.vat_rate_percent = Number(document.getElementById('vat').value);
    data.deposit_percent = Number(document.getElementById('deposit').value);
    data.deposit_fixed_pence = fixedDeposit();
    data.payment_rule = payRule.value;
    data.final_payment_due = payDue.value;
    data.questions = document.getElementById('questions').value.split('\n').map((s) => s.trim()).filter(Boolean);
    return data;
  }

  async function save() {
    const wasAccepted = q.status === 'accepted';
    await api(`/api/quotes/${id}`, { method: 'PUT', json: collect() });
    unsavedChanges = false;
    q.status = collect().status || q.status;
    // Saving as accepted creates the booking's venue link.
    if ((q.status === 'accepted') !== wasAccepted) renderVenueBox(id, save).catch(() => {});
  }

  document.getElementById('save').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await save(); toast('Saved'); } catch (err) { toast(err.message, true); } finally { e.target.disabled = false; }
  });
  document.getElementById('duplicate').addEventListener('click', async () => {
    if (unsavedChanges) await save();
    const res = await api(`/api/quotes/${id}/duplicate`, { method: 'POST' });
    location.hash = `#/quote/${res.id}`;
  });
  document.getElementById('delete').addEventListener('click', async () => {
    if (!confirm(`Delete quote ${q.reference}? This can't be undone.`)) return;
    await api(`/api/quotes/${id}`, { method: 'DELETE' });
    unsavedChanges = false;
    location.hash = '#/quotes';
  });
  document.getElementById('copy').addEventListener('click', async () => {
    const text = app.querySelector('[data-field="reply_message"]').value;
    try { await navigator.clipboard.writeText(text); toast('Copied – paste it into WhatsApp'); } catch { toast('Copy failed: select the text and copy it manually', true); }
  });
  const faButton = document.getElementById('freeagent');
  app.querySelector('[data-field="status"]').addEventListener('change', (e) => {
    if (faButton) faButton.disabled = e.target.value !== 'accepted';
  });
  if (faButton) faButton.addEventListener('click', async () => {
    if (unsavedChanges || collect().status !== q.status) await save();
    if (collect().status !== 'accepted') { toast('Set the status to accepted first.', true); return; }
    if (items.some((i) => i.needs_review)) { toast('Some lines still need checking. Mark them as checked first.', true); return; }
    if (!confirm(`Create ${q.reference} as an approved quote in FreeAgent? Nothing is emailed to the client.`)) return;
    faButton.disabled = true;
    faButton.textContent = 'Sending…';
    try {
      const res = await api(`/api/quotes/${id}/freeagent`, { method: 'POST' });
      toast('Created in FreeAgent');
      route();
      if (res.url) window.open(res.url, '_blank', 'noopener');
    } catch (err) {
      toast(err.message, true);
      route();
    }
  });
  document.getElementById('pdf').addEventListener('click', async (e) => {
    if (items.some((i) => i.needs_review) && !confirm('Some lines still need checking. Download anyway?')) return;
    e.target.disabled = true;
    try {
      await downloadQuoteDocument(collect(), settings);
    } catch (err) {
      toast(`Couldn't make the PDF: ${err.message}`, true);
    } finally {
      e.target.disabled = false;
    }
  });

  // ---- Invoices for this quote
  async function renderInvoices() {
    const { invoices, paid_deposit: paidDeposit } = await api(`/api/quotes/${id}/invoices`);
    const list = document.getElementById('invoice-list');
    const live = invoices.filter((i) => i.status !== 'void');
    list.innerHTML = invoices.length ? `<div class="table-wrap"><table>
      <thead><tr><th>Invoice</th><th>Type</th><th>Due</th><th class="num">Amount</th><th>Status</th><th></th></tr></thead>
      <tbody>${invoices.map((i) => `<tr>
        <td><a href="#/invoice/${i.id}">${esc(i.number)}</a></td><td>${esc(INVOICE_KIND_LABELS[i.kind])}</td>
        <td>${esc(formatDate(nextDue(i)))}</td><td class="num">${money(i.amount_due_pence)}</td><td>${badge(invoiceStatus(i).replace(' ', '_'))}</td>
        <td class="num"><button data-pdf="${i.id}">Download PDF</button></td></tr>`).join('')}</tbody></table></div>`
      : '<p class="muted">No invoices yet.</p>';
    list.querySelectorAll('[data-pdf]').forEach((b) => b.addEventListener('click', () => downloadInvoice(b.dataset.pdf, b)));

    const t = computeTotals(items, toPence(document.getElementById('discount').value),
      Number(document.getElementById('vat').value), Number(document.getElementById('deposit').value), fixedDeposit());
    const hasDeposit = t.deposit > 0 && t.deposit < t.total;
    const hasLive = (kind) => live.some((i) => i.kind === kind);
    // Suggest the next invoice: deposit first, then the balance once the deposit is paid.
    // With a deposit, suggest one invoice carrying both payments; after a separate deposit invoice, the balance.
    const suggested = !hasDeposit ? 'full' : !hasLive('deposit') ? 'scheduled' : 'balance';
    const newBox = document.getElementById('invoice-new');
    if (collect().status !== 'accepted') {
      newBox.innerHTML = '<p class="muted">Set the quote to accepted to issue invoices.</p>';
      return;
    }
    if (live.some((i) => i.kind === 'full' || i.kind === 'scheduled') || hasLive('balance')) {
      newBox.innerHTML = '<p class="muted">This booking has been fully invoiced.</p>';
      return;
    }
    newBox.innerHTML = `
      <div class="grid">
        <label>Invoice for<select id="inv-kind">
          ${hasDeposit && !hasLive('deposit') ? '<option value="scheduled">Deposit + balance on one invoice</option>' : ''}
          ${hasDeposit && !hasLive('deposit') ? '<option value="deposit">Deposit only</option>' : ''}
          ${hasDeposit ? '<option value="balance">Balance only (after a deposit invoice)</option>' : ''}
          ${!hasLive('deposit') ? '<option value="full">Full amount</option>' : ''}
        </select></label>
        <label>Invoice date<input id="inv-issued" type="date" value="${isoToday()}"></label>
        <label class="inv-scheduled">Deposit due<input id="inv-dep-due" type="date"></label>
        <label><span id="inv-due-label">Due</span><input id="inv-due" type="date"></label>
        <label class="inv-balance">Deposit paid £<input id="inv-dep" type="number" step="0.01" min="0"></label>
        <label class="inv-balance">Deposit paid on<input id="inv-dep-on" type="date"></label>
      </div>
      <label style="flex-direction:row;align-items:center;gap:8px;margin-top:10px"><input id="inv-notes" type="checkbox" style="width:auto"
        ${String((document.querySelector('[data-field="client_notes"]') || {}).value || '').trim() ? 'checked' : ''}> Show the quote's notes for the client on the invoice</label>
      <p class="muted" id="inv-summary"></p>
      <button id="inv-create" class="primary">Issue invoice</button>`;
    const kindEl = document.getElementById('inv-kind');
    if ([...kindEl.options].some((o) => o.value === suggested)) kindEl.value = suggested;
    const dueEl = document.getElementById('inv-due');
    const depEl = document.getElementById('inv-dep');
    const depOnEl = document.getElementById('inv-dep-on');
    depEl.value = toPounds(paidDeposit ? paidDeposit.amount_due_pence : t.deposit);
    depOnEl.value = paidDeposit ? paidDeposit.paid_on : '';
    const depDueEl = document.getElementById('inv-dep-due');
    const refresh = () => {
      const kind = kindEl.value;
      const issued = document.getElementById('inv-issued').value;
      app.querySelectorAll('.inv-balance').forEach((el) => { el.style.display = kind === 'balance' ? '' : 'none'; });
      app.querySelectorAll('.inv-scheduled').forEach((el) => { el.style.display = kind === 'scheduled' ? '' : 'none'; });
      document.getElementById('inv-due-label').textContent = kind === 'scheduled' ? 'Final payment due' : 'Due';
      // Deposits are due on receipt; balances and full payments by the final payment date.
      dueEl.value = kind === 'deposit' ? issued : (payDue.value || issued);
      // On a scheduled invoice the deposit date is left for you to choose.
      const depositWhen = depDueEl.value ? `due ${formatDate(depDueEl.value)}` : 'due on the date you choose above';
      const summary = kind === 'scheduled'
        ? `Total ${money(t.total)}: deposit ${money(t.deposit)} ${depositWhen}, balance ${money(t.total - t.deposit)} due ${formatDate(dueEl.value)}.`
        : `Amount due: ${money(kind === 'deposit' ? t.deposit : kind === 'balance' ? t.total - toPence(depEl.value) : t.total)}.`;
      document.getElementById('inv-summary').textContent = `${summary} The invoice is a copy of the quote as it is now, so save any changes first.`;
    };
    kindEl.addEventListener('change', refresh);
    depEl.addEventListener('input', refresh);
    document.getElementById('inv-issued').addEventListener('change', refresh);
    depDueEl.addEventListener('change', refresh);
    refresh();
    document.getElementById('inv-create').addEventListener('click', async (e) => {
      if (kindEl.value === 'scheduled' && !depDueEl.value) {
        toast('Enter the date the deposit is due.', true);
        depDueEl.focus();
        return;
      }
      e.target.disabled = true;
      try {
        if (unsavedChanges) await save();
        const res = await api(`/api/quotes/${id}/invoices`, { method: 'POST', json: {
          kind: kindEl.value, issued_on: document.getElementById('inv-issued').value, due_on: dueEl.value,
          deposit_paid_pence: toPence(depEl.value), deposit_paid_on: depOnEl.value, deposit_due_on: depDueEl.value,
          show_notes: document.getElementById('inv-notes').checked,
        } });
        if (res.warning) toast(res.warning, true); else toast(`Invoice ${res.number} issued`);
        location.hash = `#/invoice/${res.id}`;
      } catch (err) {
        toast(err.message, true);
        e.target.disabled = false;
      }
    });
  }
  // ---- Booking agreement for this quote
  let lastLink = '';
  async function renderAgreementBox() {
    const box = document.getElementById('agreement-box');
    const [agreements, me] = await Promise.all([api(`/api/quotes/${id}/agreements`), mePromise]);
    const online = Boolean(me.online_signing);
    const current = [...agreements].reverse().find((a) => a.status !== 'void');
    const whatsapp = (link) => {
      const first = String(collect().client_name || '').split(' ')[0];
      return `Hi${first ? ' ' + first : ''}, here's your booking agreement for your ${collect().event_type || 'event'}${collect().event_date ? ' on ' + formatDate(collect().event_date) : ''}. Please read it and sign here: ${link}\n\nThank you!\n${settings.business_name}`;
    };
    if (!current) {
      box.innerHTML = collect().status !== 'accepted'
        ? '<p class="muted">Set the quote to accepted to create a booking agreement.</p>'
        : `<p class="muted">Recommended for bookings of £300 or more and live stations. It's filled in from this quote and the event prep sheet as they are now.</p>
           <button id="agr-create" class="primary">${online ? 'Create booking agreement' : 'Generate booking agreement'}</button>`;
    } else if (current.status === 'signed') {
      box.innerHTML = `<p>${badge('signed')} <strong>${esc(current.number)}</strong> signed by <strong>${esc(current.signed_name)}</strong> on ${esc(formatDate(current.signed_at))}.</p>
        <div class="row"><button data-agr-pdf="${current.id}" class="primary">Download PDF</button>
        <button data-agr-void="${current.id}" class="danger admin-only">Void</button></div>`;
    } else if (!online) {
      const picks = parseSelectionLines((await api(`/api/quotes/${id}/prep`)).data.selections);
      box.innerHTML = `<p>${badge('sent')} <strong>${esc(current.number)}</strong> generated on ${esc(formatDate(current.created_at))}${current.updated_at && current.updated_at !== current.created_at ? `, updated ${esc(formatDate(current.updated_at))}` : ''}.</p>
        ${!picks.toppings.length || !picks.sauces.length ? `<div class="warn">No ${!picks.toppings.length && !picks.sauces.length ? 'toppings or sauces' : !picks.toppings.length ? 'toppings' : 'sauces'} on the <a href="#/prep/${id}">event prep sheet</a> yet, so the agreement says "To be confirmed". Tick them there, then press <strong>Update with latest details</strong>.</div>` : ''}
        <ol class="send-steps">
          <li>Download the agreement PDF${me.is_admin ? ' (your signature is already on it)' : ''}.</li>
          <li>Send it to the client with the deposit invoice (under Invoices below) and the Terms &amp; Conditions link. <strong>Copy message</strong> writes the text for you.</li>
          <li>When it comes back signed, press <strong>Mark as signed</strong> and keep the signed copy in your Google Drive.</li>
        </ol>
        <div class="row"><button data-agr-pdf="${current.id}" class="primary">Download PDF</button>
          <button id="agr-client-msg">Copy message</button>
          <a class="button" href="/legal/beyond-scrumptious-terms-and-conditions-2026-08.pdf" target="_blank" rel="noopener">T&amp;Cs (PDF)</a>
          <button id="agr-refresh">Update with latest details</button>
          <button id="agr-mark">Mark as signed</button>
          <button data-agr-void="${current.id}" class="danger admin-only">Void</button></div>
        <div id="agr-mark-form" class="grid" style="margin-top:10px" hidden>
          <label>Signed by<input id="agr-mark-name" value="${esc(collect().client_name || '')}"></label>
          <label>Date signed<input id="agr-mark-date" type="date" value="${isoToday()}"></label>
          <button id="agr-mark-save" class="primary" style="align-self:end">Save</button>
        </div>`;
    } else {
      box.innerHTML = `<p>${badge('sent')} <strong>${esc(current.number)}</strong> is waiting for the client's signature. The link works until ${esc(formatDate(current.expires_at))}.</p>
        ${lastLink ? `<label>Signing link (only shown now; create a new one if you lose it)<input id="agr-link" readonly value="${esc(lastLink)}"></label>
          <div class="row" style="margin-top:8px"><button id="agr-copy" class="primary">Copy link</button><button id="agr-copy-msg">Copy WhatsApp message</button></div>`
          : '<p class="muted">For security the link is only shown when it\'s created. If you need it again, create a new link; the old one stops working.</p>'}
        <div class="row" style="margin-top:8px"><button id="agr-renew">Create a new link</button>
          <button id="agr-refresh">Update with latest details</button>
          <button data-agr-pdf="${current.id}">Download PDF</button>
          <button data-agr-void="${current.id}" class="danger admin-only">Void</button></div>`;
    }
    const create = document.getElementById('agr-create');
    if (create) create.addEventListener('click', async () => {
      create.disabled = true;
      try {
        if (unsavedChanges) await save();
        // The agreement fills its blanks from the event prep sheet, so point out what's still empty.
        const { data: prep } = await api(`/api/quotes/${id}/prep`);
        const missing = [['service_time', 'serving times'], ['arrival_time', 'arrival time'], ['contact_on_day', 'on-the-day contact'],
          ['venue_address', 'venue address']].filter(([k]) => !String(prep[k] || '').trim()).map(([, l]) => l);
        const picks = parseSelectionLines(prep.selections);
        if (!picks.toppings.length) missing.push('toppings');
        if (!picks.sauces.length) missing.push('sauces');
        if (missing.length && !confirm(`The event prep sheet doesn't have: ${missing.join(', ')}. These will show as "To be confirmed" in the agreement.\n\nTip: open the Event prep sheet, tick the toppings and sauces, and use "Fill from chat" first.\n\nCreate the agreement anyway?`)) {
          create.disabled = false;
          return;
        }
        const created = await api(`/api/quotes/${id}/agreements`, { method: 'POST' });
        lastLink = created.link;
        if (online) {
          toast('Booking agreement created. Copy the link to send it.');
        } else {
          toast('Booking agreement generated. Downloading the PDF…');
          await downloadAgreement(created.id);
        }
        renderAgreementBox();
      } catch (err) { toast(err.message, true); create.disabled = false; }
    });
    const renew = document.getElementById('agr-renew');
    if (renew) renew.addEventListener('click', async () => {
      if (!confirm('Create a new signing link? The old link will stop working.')) return;
      try { lastLink = (await api(`/api/agreements/${current.id}/link`, { method: 'POST' })).link; renderAgreementBox(); } catch (err) { toast(err.message, true); }
    });
    const refresh = document.getElementById('agr-refresh');
    if (refresh) refresh.addEventListener('click', async () => {
      refresh.disabled = true;
      try {
        if (unsavedChanges) await save();
        await api(`/api/agreements/${current.id}/refresh`, { method: 'POST' });
        if (online) toast('Agreement updated. The client sees the new details at the same link.');
        else { toast('Agreement updated with the latest quote and prep sheet. Downloading the new PDF…'); await downloadAgreement(current.id); }
        renderAgreementBox();
      } catch (err) { toast(err.message, true); refresh.disabled = false; }
    });
    const clientMsg = document.getElementById('agr-client-msg');
    if (clientMsg) clientMsg.addEventListener('click', () => {
      const c = collect();
      const first = String(c.client_name || '').split(' ')[0];
      copyText(`Hi${first ? ' ' + first : ''},\n\nThank you for booking ${settings.business_name} for your ${(c.event_type || 'event').toLowerCase()}${c.event_date ? ' on ' + longDate(c.event_date) : ''}! `
        + `Attached are your booking agreement (${current.number}) and your invoice.\n\n`
        + `Please read our Terms & Conditions here: ${me.terms_link || 'https://sign.beyondscrumptious.com/terms'}\n\n`
        + 'Then check the details in the agreement, sign it and send it back to us. If anything needs changing, just let us know.\n\n'
        + `Thank you!\n${settings.business_name}`, 'Message');
    });
    const mark = document.getElementById('agr-mark');
    if (mark) mark.addEventListener('click', () => { document.getElementById('agr-mark-form').hidden = false; });
    const markSave = document.getElementById('agr-mark-save');
    if (markSave) markSave.addEventListener('click', async () => {
      try {
        await api(`/api/agreements/${current.id}/mark-signed`, { method: 'POST', json: {
          signed_name: document.getElementById('agr-mark-name').value, signed_on: document.getElementById('agr-mark-date').value,
        } });
        toast('Marked as signed');
        renderAgreementBox();
      } catch (err) { toast(err.message, true); }
    });
    const copyText = async (text, what) => {
      try { await navigator.clipboard.writeText(text); toast(`${what} copied`); } catch { toast('Copy failed: select the text and copy it manually', true); }
    };
    const copy = document.getElementById('agr-copy');
    if (copy) copy.addEventListener('click', () => copyText(lastLink, 'Link'));
    const copyMsg = document.getElementById('agr-copy-msg');
    if (copyMsg) copyMsg.addEventListener('click', () => copyText(whatsapp(lastLink), 'Message'));
    box.querySelectorAll('[data-agr-pdf]').forEach((b) => b.addEventListener('click', () => downloadAgreement(b.dataset.agrPdf, b)));
    box.querySelectorAll('[data-agr-void]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Void this booking agreement? Its link stops working and it stays on record as void.')) return;
      try { await api(`/api/agreements/${b.dataset.agrVoid}/void`, { method: 'POST' }); lastLink = ''; toast('Agreement voided'); renderAgreementBox(); } catch (err) { toast(err.message, true); }
    }));
  }

  app.querySelector('[data-field="status"]').addEventListener('change', () => {
    renderInvoices().catch(() => {});
    renderAgreementBox().catch(() => {});
  });

  renderLines();
  renderInvoices().catch((err) => { document.getElementById('invoice-list').innerHTML = `<div class="warn">${esc(err.message)}</div>`; });
  renderAgreementBox().catch((err) => { document.getElementById('agreement-box').innerHTML = `<div class="warn">${esc(err.message)}</div>`; });
  renderVenueBox(id, save).catch((err) => {
    const box = document.getElementById('venue-box');
    if (box) box.innerHTML = `<div class="warn">${esc(err.message)}</div>`;
  });
  renderEmailTimeline(id, q).catch((err) => {
    const box = document.getElementById('email-timeline');
    if (box) box.innerHTML = `<div class="warn">${esc(err.message)}</div>`;
  });
}

// ---------- emails ----------

function gmailLink(account, threadIdValue) {
  return `https://mail.google.com/mail/u/${encodeURIComponent(account || '0').replace('%40', '@')}/#all/${encodeURIComponent(threadIdValue)}`;
}

async function renderEmailTimeline(quoteId, q) {
  const [data, status] = await Promise.all([api(`/api/quotes/${quoteId}/emails`), api('/api/gmail/status')]);
  const box = document.getElementById('email-timeline');
  if (!box) return; // left the page while loading
  if (!status.connected) {
    box.innerHTML = '<p class="muted">Connect Gmail under Settings and emails with this client will show here.</p>';
    return;
  }
  if (!data.messages.length) {
    box.innerHTML = `<p class="muted">${q.client_email
      ? `No emails with ${esc(q.client_email)} yet. New ones appear within about five minutes.`
      : "Add the client's email address to the quote and emails with them will show here."}</p>`;
    return;
  }
  const waiting = data.threads.filter((t) => t.last_direction === 'in' && !t.no_reply_needed_at);
  box.innerHTML = `
    ${waiting.map((t) => `
      <div class="warn row" style="margin-bottom:10px">
        <span><strong>Waiting for a reply:</strong> ${esc(t.subject) || '(no subject)'}</span><span class="spacer"></span>
        <a class="button" href="${esc(gmailLink(data.account, t.id))}" target="_blank" rel="noopener">Reply in Gmail</a>
        <button data-no-reply="${esc(t.id)}">No reply needed</button>
      </div>`).join('')}
    <div class="timeline">${data.messages.map((m) => `
      <a class="email ${m.direction === 'in' ? 'in' : 'out'}" href="${esc(gmailLink(data.account, m.thread_id))}" target="_blank" rel="noopener">
        <div class="row"><strong>${m.direction === 'in' ? esc(m.from_name || m.from_addr) : 'You'}</strong>
          <span class="muted">${m.direction === 'in' ? 'wrote' : `to ${esc(m.to_addrs.split(',')[0])}`}</span>
          <span class="spacer"></span><span class="muted">${esc(ukDateTime(m.sent_at))}</span></div>
        <div>${esc(m.subject) || '(no subject)'}</div>
        <div class="muted">${esc(m.snippet)}</div>
      </a>`).join('')}</div>`;
  box.querySelectorAll('[data-no-reply]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await api(`/api/email-threads/${b.dataset.noReply}/no-reply`, { method: 'POST', json: { value: true } });
      toast('Marked as no reply needed');
      renderEmailTimeline(quoteId, q);
    } catch (err) { toast(err.message, true); }
  }));
}

async function renderEmails() {
  const [data, status] = await Promise.all([api('/api/emails'), api('/api/gmail/status')]);
  const showAll = location.hash.includes('all=1');
  if (!status.connected) {
    app.innerHTML = `<h1>Emails</h1><div class="panel"><p>Gmail isn't connected yet.</p>
      <p class="muted">Once it is, emails with clients and new enquiries show here, and you're reminded about any that haven't had a reply.</p>
      <a class="button primary" href="#/settings">Go to Settings</a></div>`;
    return;
  }
  const threadRow = (t, waitingRow) => `
    <tr class="${waitingRow && t.overdue ? 'review' : ''}">
      <td><strong>${esc(t.client_name || t.client_email)}</strong>${t.client_name ? `<div class="muted">${esc(t.client_email)}</div>` : ''}</td>
      <td>${esc(t.subject) || '(no subject)'}<div class="muted">${esc(t.last_snippet)}</div></td>
      <td>${waitingRow ? `${esc(t.waited)}${t.overdue ? '<div class="muted">past your reply time</div>' : ''}`
        : `${esc(formatDate(t.last_message_at))}<div class="muted">${t.last_direction === 'in' ? (t.no_reply_needed_at ? 'no reply needed' : 'they wrote last') : 'you replied'}</div>`}</td>
      <td>${t.quote_id ? `<a href="#/quote/${t.quote_id}">${esc(t.quote_reference)}</a>` : '<span class="muted">New enquiry</span>'}</td>
      <td class="num"><a class="button" href="${esc(gmailLink(data.account, t.id))}" target="_blank" rel="noopener">Open in Gmail</a>
        ${waitingRow ? `<button data-no-reply="${esc(t.id)}">No reply needed</button>` : ''}</td>
    </tr>`;
  app.innerHTML = `
    <div class="row"><h1>Emails</h1><span class="spacer"></span>
      <span class="muted">${status.last_sync_at ? `Checked ${esc(ukDateTime(status.last_sync_at))}` : ''}</span>
      <button id="sync">Check now</button></div>
    ${status.last_error ? `<div class="warn">${esc(status.last_error)}</div><br>` : ''}
    ${status.pending ? `<p class="muted">Still reading ${status.pending} older email${status.pending === 1 ? '' : 's'} from Gmail. This finishes on its own over the next few runs.</p>` : ''}
    <h2>Waiting for a reply</h2>
    <div class="panel"><div class="table-wrap"><table>
      <thead><tr><th>From</th><th>Email</th><th>Waiting</th><th>Booking</th><th></th></tr></thead>
      <tbody>${data.waiting.length ? data.waiting.map((t) => threadRow(t, true)).join('')
        : '<tr><td colspan="5" class="muted">Nothing waiting. Every client email has a reply.</td></tr>'}</tbody>
    </table></div>
    <p class="muted">Highlighted rows have waited longer than ${esc(data.reply_hours)} hours. A thread leaves this list when you reply from Gmail, or when you click "No reply needed".</p></div>
    <div class="row"><h2>Recent conversations</h2><span class="spacer"></span>
      <a href="${showAll ? '#/emails' : '#/emails?all=1'}">${showAll ? 'Show fewer' : 'Show all'}</a></div>
    <div class="panel"><div class="table-wrap"><table>
      <thead><tr><th>With</th><th>Latest</th><th>When</th><th>Booking</th><th></th></tr></thead>
      <tbody>${data.recent.length ? data.recent.slice(0, showAll ? 100 : 15).map((t) => threadRow(t, false)).join('')
        : '<tr><td colspan="5" class="muted">No emails read yet.</td></tr>'}</tbody>
    </table></div></div>`;
  document.getElementById('sync').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      const res = await api('/api/gmail/sync', { method: 'POST' });
      toast(res.read ? `Read ${res.read} email${res.read === 1 ? '' : 's'}` : 'Up to date');
      route();
    } catch (err) { toast(err.message, true); e.target.disabled = false; }
  });
  app.querySelectorAll('[data-no-reply]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await api(`/api/email-threads/${b.dataset.noReply}/no-reply`, { method: 'POST', json: { value: true } });
      toast('Marked as no reply needed');
      route();
    } catch (err) { toast(err.message, true); }
  }));
}

// ---------- pipeline ----------

/** How soon an event is, as a short label and how urgent it is to quote. */
function eventUrgency(eventDate) {
  const days = eventDate ? daysBetween(isoToday(), eventDate) : null;
  if (days === null) return { text: 'No date yet', level: 'later' };
  if (days < 0) return { text: 'Date passed', level: 'urgent' };
  if (days === 0) return { text: 'Today', level: 'urgent' };
  if (days === 1) return { text: 'Tomorrow', level: 'urgent' };
  const text = days < 60 ? `In ${days} days` : `In ${Math.round(days / 7)} weeks`;
  return { text, level: days <= 14 ? 'urgent' : days <= 30 ? 'soon' : 'later' };
}

async function renderPipeline() {
  const [data, leadData] = await Promise.all([api('/api/pipeline'), api('/api/leads')]);
  const leads = leadData.leads;
  const hints = {
    Enquiry: 'Draft quotes', Quoted: 'Sent, waiting for a yes', Accepted: 'Waiting for the deposit', 'Deposit paid': 'Agreement to sign',
    'Agreement signed': 'Prep sheet to do', Prepped: 'Ready for the day', 'Event done': 'Balance still owed', 'Paid in full': 'All done',
  };
  const urgencyFlag = (date) => {
    const u = eventUrgency(date);
    return `<span class="flag ${u.level}">${esc(u.text)}</span>`;
  };
  const leadCard = (l) => `
    <div class="card lead" data-lead="${l.id}">
      <div class="row" style="gap:6px"><strong>${esc(l.name)}</strong><span class="spacer"></span>${urgencyFlag(l.event_date)}</div>
      <div class="muted">${[l.event_type, l.event_date ? shortDate(l.event_date) : ''].filter(Boolean).map(esc).join(' · ') || 'Event not known yet'}</div>
      <div class="muted">${l.channel || l.contact ? `On ${esc([l.channel, l.contact].filter(Boolean).join(' · '))}` : 'Where the conversation is: not noted'}
        ${l.link ? ` · <a href="${esc(l.link)}" target="_blank" rel="noopener noreferrer">Open conversation</a>` : ''}</div>
      ${l.notes ? `<div class="lead-notes">${esc(l.notes)}</div>` : ''}
      <div class="row lead-actions">
        <button class="primary" data-act="draft">Draft from chat</button>
        <button data-act="write">Write quote</button>
        <button data-act="edit">Edit</button>
        <button data-act="drop" title="Not going ahead">Remove</button>
      </div>
      <div class="lead-draft" hidden>
        <textarea placeholder="Paste their conversation here…"></textarea>
        <div class="row"><button class="primary" data-act="draft-go">Draft quote</button><button data-act="draft-cancel">Cancel</button>
          <span class="muted" data-state></span></div>
      </div>
    </div>`;
  app.innerHTML = `
    <div class="row"><h1>Pipeline</h1><span class="spacer"></span>
      <button id="lead-add" class="primary">Add someone to quote</button><a class="button" href="#/quotes">All quotes</a></div>
    <div class="panel" id="lead-form" hidden>
      <h2 style="margin-top:0" id="lead-form-title">Add someone to quote</h2>
      <div class="grid">
        <label>Name<input id="lead-name" autocomplete="off"></label>
        <label>Where's the conversation?<select id="lead-channel"><option value="">Choose…</option>
          ${leadData.channels.map((ch) => `<option>${esc(ch)}</option>`).join('')}</select></label>
        <label>Phone, email or @handle<input id="lead-contact" autocomplete="off"></label>
        <label>Link to the conversation (optional)<input id="lead-link" type="url" placeholder="https://…"></label>
        <label>Event date<input id="lead-date" type="date"></label>
        <label>Event<input id="lead-type" placeholder="e.g. Wedding, pancake station"></label>
      </div><br>
      <label>Notes (optional)<textarea id="lead-notes" rows="2" style="min-height:0" placeholder="Anything to remember, e.g. 80 guests, wants Biscoff"></textarea></label><br>
      <div class="row"><button id="lead-save" class="primary">Add</button><button id="lead-cancel">Cancel</button></div>
    </div>
    <div class="board">
      <section class="stage to-quote">
        <div class="stage-head"><strong>To quote</strong><span class="muted">${leads.length}</span></div>
        <div class="muted stage-hint">Soonest event first</div>
        ${leads.length ? leads.map(leadCard).join('') : '<p class="muted stage-empty">Nobody waiting for a quote. Add people here as enquiries come in.</p>'}
      </section>
      ${data.stages.map((st) => `
      <section class="stage">
        <div class="stage-head"><strong>${esc(st.stage)}</strong><span class="muted">${st.quotes.length}</span></div>
        <div class="muted stage-hint">${esc(hints[st.stage] || '')}</div>
        ${st.quotes.length ? st.quotes.map((q) => `
          <a class="card" href="#/quote/${q.id}">
            <div class="row" style="gap:6px"><strong>${esc(q.client_name) || 'Unknown client'}</strong>
              ${st.stage === 'Enquiry' ? `<span class="spacer"></span>${urgencyFlag(q.event_date)}` : ''}</div>
            <div class="muted">${[q.event_type, q.event_date ? shortDate(q.event_date) : ''].filter(Boolean).map(esc).join(' · ') || esc(q.reference)}</div>
            <div class="row" style="gap:6px;margin-top:4px"><span>${money(q.total_pence)}</span>
              ${q.paid_pence > 0 && q.paid_pence < q.total_pence ? `<span class="muted">${money(q.paid_pence)} paid</span>` : ''}
              <span class="spacer"></span>${q.emails_waiting ? '<span class="flag">Email waiting</span>' : ''}</div>
          </a>`).join('') : '<p class="muted stage-empty">None</p>'}
      </section>`).join('')}</div>
    <p class="muted">Add people under <strong>To quote</strong> as enquiries come in. Once you draft or write their quote they move to Enquiry, and from then on bookings move along by themselves
      as quotes are accepted, invoices are paid, agreements are marked signed and prep sheets are filled in.
      Declined quotes, old drafts and events finished more than 45 days ago are left off.</p>`;

  // ---- Add / edit form
  const form = document.getElementById('lead-form');
  const f = (n) => document.getElementById(`lead-${n}`);
  let editing = null;
  const openForm = (lead) => {
    editing = lead ? lead.id : null;
    document.getElementById('lead-form-title').textContent = lead ? `Edit ${lead.name}` : 'Add someone to quote';
    f('save').textContent = lead ? 'Save' : 'Add';
    f('name').value = lead ? lead.name : '';
    f('channel').value = lead ? lead.channel : '';
    f('contact').value = lead ? lead.contact : '';
    f('link').value = lead ? lead.link : '';
    f('date').value = lead ? lead.event_date : '';
    f('type').value = lead ? lead.event_type : '';
    f('notes').value = lead ? lead.notes : '';
    form.hidden = false;
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    f('name').focus();
  };
  document.getElementById('lead-add').addEventListener('click', () => openForm(null));
  f('cancel').addEventListener('click', () => { form.hidden = true; });
  f('save').addEventListener('click', async () => {
    const body = {
      name: f('name').value, channel: f('channel').value, contact: f('contact').value, link: f('link').value,
      event_date: f('date').value, event_type: f('type').value, notes: f('notes').value,
    };
    f('save').disabled = true;
    try {
      await api(editing ? `/api/leads/${editing}` : '/api/leads', { method: editing ? 'PUT' : 'POST', json: body });
      toast(editing ? 'Saved' : `${body.name.trim()} added to To quote`);
      route();
    } catch (err) {
      toast(err.message, true);
      f('save').disabled = false;
    }
  });

  // ---- Card buttons
  app.querySelectorAll('.card.lead').forEach((card) => {
    const lead = leads.find((l) => String(l.id) === card.dataset.lead);
    const draftBox = card.querySelector('.lead-draft');
    card.addEventListener('click', async (e) => {
      const act = e.target.dataset && e.target.dataset.act;
      if (!act) return;
      if (act === 'edit') openForm(lead);
      if (act === 'draft') { draftBox.hidden = false; draftBox.querySelector('textarea').focus(); }
      if (act === 'draft-cancel') draftBox.hidden = true;
      if (act === 'drop') {
        if (!confirm(`Remove ${lead.name} from To quote? Use this when they're not going ahead.`)) return;
        try { await api(`/api/leads/${lead.id}/drop`, { method: 'POST' }); toast('Removed'); route(); } catch (err) { toast(err.message, true); }
      }
      if (act === 'write') {
        e.target.disabled = true;
        try {
          const res = await api(`/api/leads/${lead.id}/quote`, { method: 'POST' });
          location.hash = `#/quote/${res.quote_id}`;
        } catch (err) { toast(err.message, true); e.target.disabled = false; }
      }
      if (act === 'draft-go') {
        const text = draftBox.querySelector('textarea').value.trim();
        if (!text) { toast('Paste their conversation first.', true); return; }
        e.target.disabled = true;
        card.querySelector('[data-state]').textContent = 'Reading the chat and drafting the quote…';
        try {
          const res = await api(`/api/leads/${lead.id}/draft`, { method: 'POST', json: { text } });
          location.hash = `#/quote/${res.quote_id}`;
        } catch (err) {
          toast(err.message, true);
          e.target.disabled = false;
          card.querySelector('[data-state]').textContent = '';
          if (err.data && err.data.enquiry_id) location.hash = `#/enquiry/${err.data.enquiry_id}`;
        }
      }
    });
  });
}

/** "12 November 2026 at 14:05", in UK time, from a database timestamp (which is UTC). */
function ukDateTime(utc) {
  const d = new Date(`${String(utc).replace(' ', 'T')}Z`);
  if (Number.isNaN(d.getTime())) return utc;
  return `${d.toLocaleDateString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'long', year: 'numeric' })} at ${d.toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit' })}`;
}

async function downloadAgreement(agreementId, button) {
  if (button) button.disabled = true;
  try {
    const [a, settings] = await Promise.all([api(`/api/agreements/${agreementId}`), api('/api/settings')]);
    const manual = String(a.signed_user_agent || '').startsWith('Signed copy received');
    await downloadAgreementDocument({ ...a, manual, signed_when: !a.signed_at ? '' : manual ? formatDate(a.signed_at.slice(0, 10)) : ukDateTime(a.signed_at) }, settings);
  } catch (err) {
    toast(`Couldn't make the PDF: ${err.message}`, true);
  } finally {
    if (button) button.disabled = false;
  }
}

const INVOICE_KIND_LABELS = { deposit: 'Deposit', balance: 'Balance', full: 'Full amount', scheduled: 'Deposit + balance' };

async function downloadInvoice(invoiceId, button) {
  if (button) button.disabled = true;
  try {
    const [inv, settings] = await Promise.all([api(`/api/invoices/${invoiceId}`), api('/api/settings')]);
    if (!settings.bank_account_number && !confirm('Your bank details are not set up in Settings yet, so the invoice will show blank payment details. Download anyway?')) return;
    await downloadInvoiceDocument(inv, settings);
  } catch (err) {
    toast(`Couldn't make the PDF: ${err.message}`, true);
  } finally {
    if (button) button.disabled = false;
  }
}

// ---------- invoices ----------

async function renderInvoicesList() {
  const wanted = new URLSearchParams(location.hash.split('?')[1] || '').get('status') || '';
  const rows = await api(`/api/invoices?status=${encodeURIComponent(wanted)}`);
  const today = isoToday();
  app.innerHTML = `
    <div class="row"><h1>Invoices</h1><span class="spacer"></span>
      <a class="button primary" href="#/new-invoice">New manual invoice</a>
      <select id="inv-status" style="width:auto">
        <option value="">All</option><option value="unpaid">Unpaid or part paid</option><option value="part_paid">Part paid</option><option value="paid">Paid</option><option value="void">Void</option>
      </select></div>
    <p class="muted">Issue invoices from an accepted quote's page, or use <strong>New manual invoice</strong> for one-off jobs. Each invoice is a frozen copy, so later edits never change it.</p>
    <div class="panel"><div class="table-wrap"><table>
      <thead><tr><th>Invoice</th><th>Client</th><th>Type</th><th>Issued</th><th>Due</th><th class="num">Amount</th><th>Status</th></tr></thead>
      <tbody>${rows.length ? rows.map((i) => `
        <tr class="clickable" data-id="${i.id}">
          <td>${esc(i.number)}<div class="muted">${esc(i.quote_reference)}</div></td><td>${esc(i.client_name)}</td>
          <td>${esc(INVOICE_KIND_LABELS[i.kind])}</td><td>${esc(formatDate(i.issued_on))}</td>
          <td>${esc(formatDate(nextDue(i)))}${(i.status === 'issued' || i.status === 'part_paid') && nextDue(i) < today ? ' <span class="flag">Overdue</span>' : ''}</td>
          <td class="num">${money(i.amount_due_pence)}${i.status === 'part_paid' ? `<div class="muted">${money(i.amount_due_pence - i.paid_pence)} owed</div>` : ''}</td><td>${badge(invoiceStatus(i).replace(' ', '_'))}</td>
        </tr>`).join('') : '<tr><td colspan="7" class="muted">No invoices yet.</td></tr>'}</tbody>
    </table></div></div>`;
  const select = document.getElementById('inv-status');
  select.value = wanted;
  select.addEventListener('change', () => { location.hash = `#/invoices${select.value ? '?status=' + select.value : ''}`; });
  app.querySelector('tbody').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (tr) location.hash = `#/invoice/${tr.dataset.id}`;
  });
}

/** Status words for invoices: nothing paid, part paid, paid or void. */
function invoiceStatus(inv) {
  return { issued: 'unpaid', part_paid: 'part paid', paid: 'paid', void: 'void' }[inv.status] || inv.status;
}

/** When the next payment is due: the deposit date until the deposit is covered, then the final date. */
function nextDue(inv) {
  return inv.kind === 'scheduled' && inv.paid_pence < inv.deposit_pence ? inv.deposit_due_on : inv.due_on;
}

async function renderInvoice(invoiceId) {
  const [inv, fa] = await Promise.all([api(`/api/invoices/${invoiceId}`), api('/api/freeagent/status')]);
  const s = inv.snapshot;
  const outstanding = inv.amount_due_pence - inv.paid_pence;
  const open = inv.status === 'issued' || inv.status === 'part_paid';
  const overdue = open && nextDue(inv) < isoToday();
  // Suggest the deposit first on a scheduled invoice, then whatever is left.
  const suggested = inv.kind === 'scheduled' && inv.paid_pence < inv.deposit_pence ? inv.deposit_pence - inv.paid_pence : outstanding;
  const schedule = inv.kind === 'scheduled' ? `
      <table style="margin-top:12px"><thead><tr><th>Payment</th><th>Due</th><th class="num">Amount</th></tr></thead><tbody>
        <tr><td>Deposit</td><td>${esc(formatDate(inv.deposit_due_on))}</td><td class="num">${money(inv.deposit_pence)}</td></tr>
        <tr><td>Balance</td><td>${esc(formatDate(inv.due_on))}</td><td class="num">${money(inv.amount_due_pence - inv.deposit_pence)}</td></tr>
      </tbody></table>` : '';
  app.innerHTML = `
    <div class="row">
      <h1>${esc(inv.number)}</h1>${badge(invoiceStatus(inv).replace(' ', '_'))}${overdue ? ' <span class="flag">Overdue</span>' : ''}
      <span class="spacer"></span>
      <a class="button" href="#/quote/${inv.quote_id}">View quote ${esc(s.quote_reference)}</a>
      ${/^https:\/\/[a-z0-9-]+\.freeagent\.com\//.test(inv.freeagent_url || '') ? `<a class="button" href="${esc(inv.freeagent_url)}" target="_blank" rel="noopener noreferrer">Open in FreeAgent</a>` : ''}
      ${fa.connected && !inv.freeagent_status && inv.status !== 'void' ? '<button id="inv-fa">Send to FreeAgent</button>' : ''}
      <button id="inv-pdf" class="primary">Download PDF</button>
    </div>
    <p class="muted">${esc(INVOICE_KIND_LABELS[inv.kind])} invoice · issued ${esc(formatDate(inv.issued_on))} by ${esc(inv.created_by)}${inv.freeagent_sent_at ? ` · in FreeAgent since ${esc(formatDate(inv.freeagent_sent_at))}` : ''}</p>
    <div class="panel">
      <div class="grid">
        <div><div class="muted">Billed to</div>${esc(s.client_name)}<div class="muted">${esc(s.client_email)}</div></div>
        <div><div class="muted">Event</div>${esc(s.event_type)}<div class="muted">${esc(formatDate(s.event_date))}</div></div>
        <div><div class="muted">${open ? 'Next payment due' : 'Due'}</div>${esc(formatDate(open ? nextDue(inv) : inv.due_on))}</div>
        <div><div class="muted">${inv.status === 'paid' ? 'Paid in full' : 'Still owed'}</div>
          <div style="font: 400 26px/1.2 var(--font-head)">${money(inv.status === 'paid' ? inv.amount_due_pence : outstanding)}</div>
          <div class="muted">of ${money(inv.amount_due_pence)}${inv.kind === 'balance' ? ` (total ${money(inv.total_pence)} less ${money(inv.deposit_paid_pence)} deposit)` : ''}</div></div>
      </div>
      ${schedule}
      ${String(s.client_notes || '').trim() ? `
        <h2>Notes</h2>
        <p style="white-space:pre-wrap;margin-top:0">${esc(s.client_notes)}</p>
        <label style="flex-direction:row;align-items:center;gap:8px"><input id="inv-show-notes" type="checkbox" style="width:auto"
          ${inv.show_notes ? 'checked' : ''} ${inv.status === 'void' ? 'disabled' : ''}> Show these notes on the invoice PDF</label>` : ''}
    </div>
    ${inv.status === 'void' ? '<div class="warn">This invoice is void. Its number won’t be reused.</div>' : `
    <div class="panel">
      <h2 style="margin-top:0">Payments</h2>
      ${inv.payments.length ? `<table><tbody>${inv.payments.map((p) => `
        <tr><td>${esc(formatDate(p.paid_on))}</td><td>${esc(p.note)}</td><td class="num">${money(p.amount_pence)}</td>
          <td class="num"><button data-remove-payment="${p.id}" class="danger" title="Remove this payment">✕</button></td></tr>`).join('')}</tbody></table>`
        : '<p class="muted">No payments recorded yet.</p>'}
      ${outstanding > 0 ? `
        <div class="row" style="margin-top:10px;align-items:flex-end">
          <label>Amount £<input id="pay-amount" type="number" step="0.01" min="0" value="${toPounds(suggested)}" style="width:130px"></label>
          <label>Paid on<input id="pay-on" type="date" value="${isoToday()}"></label>
          <label style="flex:1;min-width:160px">Note (optional)<input id="pay-note" placeholder="${inv.kind === 'scheduled' && inv.paid_pence < inv.deposit_pence ? 'Deposit' : 'Balance'}"></label>
          <button id="pay-add" class="primary">Record payment</button>
        </div>` : '<p><strong>Paid in full.</strong></p>'}
      ${inv.freeagent_status ? '<p class="muted">Record payments in FreeAgent too, usually by matching the bank transaction to this invoice. FreeAgent handles part payments.</p>' : ''}
      <hr style="border:0;border-top:1px solid var(--border);margin:16px 0">
      <button id="inv-void" class="danger admin-only">Void invoice</button>
      <span class="muted admin-only">Use this if it was issued by mistake.${inv.freeagent_status ? ' Cancel it in FreeAgent as well.' : ''}</span>
    </div>`}`;

  document.getElementById('inv-pdf').addEventListener('click', (e) => downloadInvoice(invoiceId, e.target));
  const showNotes = document.getElementById('inv-show-notes');
  if (showNotes) showNotes.addEventListener('change', async () => {
    try {
      await api(`/api/invoices/${invoiceId}/show-notes`, { method: 'POST', json: { value: showNotes.checked } });
      toast(showNotes.checked ? 'Notes will show on the invoice' : 'Notes hidden from the invoice');
    } catch (err) { toast(err.message, true); showNotes.checked = !showNotes.checked; }
  });
  const add = document.getElementById('pay-add');
  if (add) add.addEventListener('click', async () => {
    add.disabled = true;
    try {
      await api(`/api/invoices/${invoiceId}/payments`, { method: 'POST', json: {
        amount_pence: toPence(document.getElementById('pay-amount').value),
        paid_on: document.getElementById('pay-on').value,
        note: document.getElementById('pay-note').value || document.getElementById('pay-note').placeholder,
      } });
      toast('Payment recorded');
      route();
    } catch (err) { toast(err.message, true); add.disabled = false; }
  });
  app.querySelectorAll('[data-remove-payment]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Remove this payment?')) return;
    try { await api(`/api/invoices/${invoiceId}/payments/${b.dataset.removePayment}`, { method: 'DELETE' }); toast('Payment removed'); route(); } catch (err) { toast(err.message, true); }
  }));
  const voidBtn = document.getElementById('inv-void');
  if (voidBtn) voidBtn.addEventListener('click', async () => {
    if (!confirm(`Void ${inv.number}? It stays on record as void and the number isn't reused. This can't be undone.`)) return;
    try { await api(`/api/invoices/${invoiceId}/void`, { method: 'POST' }); toast('Invoice voided'); route(); } catch (err) { toast(err.message, true); }
  });
  const faBtn = document.getElementById('inv-fa');
  if (faBtn) faBtn.addEventListener('click', async () => {
    if (!confirm(`Create ${inv.number} in FreeAgent for your accounts? FreeAgent won't email the client.`)) return;
    faBtn.disabled = true;
    faBtn.textContent = 'Sending…';
    try {
      const res = await api(`/api/invoices/${invoiceId}/freeagent`, { method: 'POST' });
      toast('Created in FreeAgent');
      route();
      if (res.url) window.open(res.url, '_blank', 'noopener');
    } catch (err) { toast(err.message, true); route(); }
  });
}

// ---------- SOP ----------

async function renderSop() {
  const [sop, history] = await Promise.all([api('/api/sop'), api('/api/sop/history')]);
  app.innerHTML = `
    <div class="row"><h1>Quoting SOP</h1><span class="spacer"></span><button id="save" class="primary admin-only">Save SOP</button></div>
    <p class="admin-note">Only admins can change the SOP.</p>
    <p class="muted">Claude follows this when drafting every quote. Prices belong in the <a href="#/prices">Price list</a>.
      Last saved ${esc(formatDate(sop.updated_at))}${sop.updated_by ? ' by ' + esc(sop.updated_by) : ''}.</p>
    <div class="panel"><textarea id="content" class="tall" style="min-height:60vh">${esc(sop.content)}</textarea></div>
    <h2>Previous versions</h2>
    <div class="panel">${history.length ? `<table><tbody>${history.map((h) => `
      <tr><td>${esc(formatDate(h.updated_at))}</td><td>${esc(h.updated_by)}</td>
      <td class="num"><button data-id="${h.id}" class="admin-only">Load into editor</button></td></tr>`).join('')}</tbody></table>`
      : '<p class="muted">No earlier versions yet.</p>'}</div>`;
  const content = document.getElementById('content');
  content.addEventListener('input', () => { unsavedChanges = true; });
  document.getElementById('save').addEventListener('click', async () => {
    await api('/api/sop', { method: 'PUT', json: { content: content.value } });
    unsavedChanges = false;
    toast('SOP saved');
    route();
  });
  app.querySelectorAll('button[data-id]').forEach((b) => b.addEventListener('click', () => {
    const h = history.find((x) => String(x.id) === b.dataset.id);
    content.value = h.content;
    unsavedChanges = true;
    toast('Loaded. Save to make it the current SOP.');
    window.scrollTo(0, 0);
  }));
}

// ---------- price list ----------

async function renderPrices() {
  const prices = await api('/api/prices');
  const row = (p) => `
    <tr data-id="${p.id ?? ''}" ${p.active === 0 ? 'style="opacity:.55"' : ''}>
      <td><input data-k="category" value="${esc(p.category)}" placeholder="e.g. Canapés"></td>
      <td><input data-k="name" value="${esc(p.name)}" placeholder="Item name"></td>
      <td><input data-k="unit" value="${esc(p.unit)}" placeholder="per person" style="width:110px"></td>
      <td class="num"><input data-k="price" type="number" step="0.01" min="0" value="${toPounds(p.price_pence)}" style="width:100px"></td>
      <td><input data-k="notes" value="${esc(p.notes)}" placeholder="Rules, minimums…"></td>
      <td class="num" style="white-space:nowrap"><button data-act="save" class="admin-only">Save</button>
        ${p.id ? (p.active ? '<button data-act="archive" class="danger admin-only">Archive</button>' : '<button data-act="restore" class="admin-only">Restore</button>') : ''}</td>
    </tr>`;
  app.innerHTML = `
    <div class="row"><h1>Price list</h1><span class="spacer"></span><button id="add" class="primary admin-only">Add item</button></div>
    <p class="admin-note">Only admins can change prices.</p>
    <p class="muted">Claude can only quote prices from this list. Anything else is flagged for you to price. Archived items stay on old quotes but aren't offered again.</p>
    <div class="panel"><div class="table-wrap"><table>
      <thead><tr><th>Category</th><th>Item</th><th>Unit</th><th class="num">Price £</th><th>Notes</th><th></th></tr></thead>
      <tbody id="rows">${prices.map(row).join('') || ''}</tbody>
    </table></div></div>`;
  const rows = document.getElementById('rows');
  document.getElementById('add').addEventListener('click', () => {
    rows.insertAdjacentHTML('afterbegin', row({ category: '', name: '', unit: 'each', price_pence: 0, notes: '', active: 1 }));
    rows.querySelector('input[data-k="name"]').focus();
  });
  rows.addEventListener('click', async (e) => {
    const act = e.target.dataset.act;
    const tr = e.target.closest('tr');
    if (!act || !tr) return;
    const get = (k) => tr.querySelector(`[data-k="${k}"]`).value;
    const id = tr.dataset.id;
    const body = { category: get('category'), name: get('name'), unit: get('unit'), price_pence: toPence(get('price')), notes: get('notes'), active: act !== 'archive' };
    try {
      if (act === 'archive') await api(`/api/prices/${id}`, { method: 'DELETE' });
      else if (id) await api(`/api/prices/${id}`, { method: 'PUT', json: body });
      else await api('/api/prices', { method: 'POST', json: body });
      toast(act === 'archive' ? 'Archived' : 'Saved');
      route();
    } catch (err) { toast(err.message, true); }
  });
}

// ---------- settings ----------

async function renderSettings() {
  const [s, fa, numbering, gm, rem] = await Promise.all([
    api('/api/settings'), api('/api/freeagent/status'), api('/api/invoice-numbering'), api('/api/gmail/status'), api('/api/reminders'),
  ]);
  const faMessage = new URLSearchParams(location.hash.split('?')[1] || '').get('freeagent');
  const gmMessage = new URLSearchParams(location.hash.split('?')[1] || '').get('gmail');
  const hourOptions = (selected) => Array.from({ length: 24 }, (_, h) =>
    `<option value="${h}"${Number(selected) === h ? ' selected' : ''}>${String(h).padStart(2, '0')}:00</option>`).join('');
  app.innerHTML = `
    <h1>Settings</h1>
    <div class="panel">
      <div class="grid">
        <label>Business name<input id="business_name" value="${esc(s.business_name)}"></label>
        <label>VAT % (0 if not VAT registered)<input id="vat_rate_percent" type="number" step="0.1" min="0" value="${esc(s.vat_rate_percent)}"></label>
        <label>Default deposit % (when the SOP doesn't set one)<input id="deposit_percent" type="number" step="1" min="0" value="${esc(s.deposit_percent)}"></label>
        <label>Quote valid for (days)<input id="quote_valid_days" type="number" step="1" min="1" value="${esc(s.quote_valid_days)}"></label>
      </div><br>
      <label>Terms printed on every quote<textarea id="quote_terms" style="min-height:160px">${esc(s.quote_terms)}</textarea></label><br>
      <p class="muted">VAT and deposit changes apply to new quotes; existing quotes keep their own values.</p>
      <h2>On quotes and invoices</h2>
      <div class="grid">
        <label>Contact lines (top right, one per line)<textarea id="contact_lines" style="min-height:96px">${esc(s.contact_lines)}</textarea></label>
        <label>Footer line<input id="footer_tagline" value="${esc(s.footer_tagline)}"></label>
        <label>Email for questions<input id="questions_email" type="email" value="${esc(s.questions_email)}"></label>
      </div>
      <h2>Booking agreement</h2>
      <p class="muted">Your Booking Agreement wording. <code>## 1. Heading</code> starts a section, <code>| Label | value</code> is a field,
        <code>- </code> is a bullet and <code>{{payment_table}}</code> is the payment schedule. Values in <code>{{double braces}}</code> fill in from the quote and the
        event prep sheet (anything unknown shows as "To be confirmed"). Changes apply to new agreements only.
        <a href="/legal/beyond-scrumptious-terms-and-conditions-2026-08.pdf" target="_blank" rel="noopener">Terms &amp; Conditions (PDF)</a>, shown to clients when they sign.</p>
      <label>Terms &amp; Conditions link<input id="terms_url" type="url" value="${esc(s.terms_url)}"></label><br>
      <label>Agreement wording<textarea id="agreement_template" class="tall" style="min-height:380px">${esc(s.agreement_template)}</textarea></label>
      <h2>Bank details for invoices</h2>
      <div class="grid">
        <label>Account name<input id="bank_account_name" value="${esc(s.bank_account_name)}" autocomplete="off"></label>
        <label>Sort code<input id="bank_sort_code" value="${esc(s.bank_sort_code)}" placeholder="00-00-00" autocomplete="off"></label>
        <label>Account number<input id="bank_account_number" value="${esc(s.bank_account_number)}" inputmode="numeric" autocomplete="off"></label>
      </div><br>
      <button id="save" class="primary admin-only">Save settings</button>
      <p class="admin-note">Only admins can change settings.</p>
    </div>
    <h2>Invoice numbers</h2>
    <div class="panel">
      <p class="muted">${fa.connected
        ? 'FreeAgent is connected, so each new invoice continues FreeAgent’s sequence and both show the same number.'
        : 'Connect FreeAgent below and new invoices will follow its numbering automatically.'}</p>
      <div class="grid">
        <label>Prefix<input id="num-prefix" value="${esc(numbering.prefix)}" placeholder="INV-"></label>
        <label>Next number<input id="num-next" type="number" min="1" step="1" value="${esc(numbering.next)}"></label>
        <label>Digits<input id="num-width" type="number" min="1" max="9" step="1" value="${esc(numbering.width)}"></label>
      </div>
      <p>Next invoice: <strong id="num-preview">${esc(numbering.next_reference)}</strong></p>
      <div class="row">
        <button id="num-save" class="admin-only">Save numbering</button>
        ${fa.connected ? '<button id="num-match" class="primary admin-only">Match FreeAgent</button>' : ''}
        <span id="num-state" class="muted"></span>
      </div>
    </div>
    <h2>FreeAgent</h2>
    <div class="panel">
      ${faMessage ? `<div class="warn">${faMessage === 'connected' ? 'FreeAgent is connected.' : 'FreeAgent: ' + esc(faMessage)}</div><br>` : ''}
      ${!fa.configured ? `<p class="muted">Not set up yet. The app can't see: <strong>${esc((fa.missing || []).join(', '))}</strong>.
            Add ${fa.missing && fa.missing.length > 1 ? 'them' : 'it'} in Cloudflare under Workers &amp; Pages → beyondhub-quotes → Settings → Variables and Secrets (not the Build settings), as type Secret.</p>`
        : fa.connected ? `<p>Connected by ${esc(fa.connected_by)} on ${esc(formatDate(fa.connected_at))}${fa.company_subdomain ? ` (${esc(fa.company_subdomain)}.freeagent.com)` : ''}.</p>
            <p class="muted">Accepted quotes show a "Send to FreeAgent" button.</p>
            <button id="fa-disconnect" class="danger admin-only">Disconnect</button>`
        : '<p class="muted">Click Connect, sign in to FreeAgent and click Allow. You only need to do this once.</p><a class="button primary admin-only" href="/api/freeagent/connect">Connect FreeAgent</a>'}
    </div>
    <h2>Gmail</h2>
    <div class="panel">
      ${gmMessage ? `<div class="warn">${gmMessage === 'connected' ? 'Gmail is connected. Emails from the last 30 days are being read now; this takes a few minutes.' : 'Gmail: ' + esc(gmMessage)}</div><br>` : ''}
      ${!gm.configured ? `<p class="muted">Not set up yet. The app can't see: <strong>${esc((gm.missing || []).join(', '))}</strong>.
            Create them in Google Cloud (see the README), then add them in Cloudflare under Workers &amp; Pages → beyondhub-quotes → Settings → Variables and Secrets, as type Secret.</p>`
        : gm.connected ? `<p>Connected to <strong>${esc(gm.account_email)}</strong> by ${esc(gm.connected_by)} on ${esc(formatDate(gm.connected_at))}.
            ${gm.last_sync_at ? `Last checked ${esc(ukDateTime(gm.last_sync_at))}.` : ''}</p>
            ${gm.last_error ? `<div class="warn">${esc(gm.last_error)}</div><br>` : ''}
            <p class="muted">New mail is read every five minutes. Only emails with clients and new enquiries are kept (the sender, subject and Gmail's
              one-line preview); internal mail, newsletters and notifications are skipped.</p>
            <button id="gm-disconnect" class="danger admin-only">Disconnect Gmail</button>`
        : `<p class="muted">Click Connect, choose the inbox that receives hello@ and click Allow. You only need to do this once.</p>
            <a class="button primary admin-only" href="/api/gmail/connect">Connect Gmail</a>`}
    </div>
    <h2>Reminders</h2>
    <div class="panel">
      <div class="grid">
        <label>Remind me when a client has waited (hours)<input id="rem-hours" type="number" min="1" max="336" step="1" value="${esc(rem.reply_hours)}"></label>
        <label>Morning summary email at<select id="rem-digest">${hourOptions(rem.digest_hour)}</select></label>
        <label>No notifications from<select id="rem-quiet-start">${hourOptions(rem.quiet_start_hour)}</select></label>
        <label>…until<select id="rem-quiet-end">${hourOptions(rem.quiet_end_hour)}</select></label>
      </div><br>
      <label>Send reminders to (staff emails, separated by commas)<input id="rem-to" value="${esc(rem.reminder_recipients)}"></label><br>
      <label style="flex-direction:row;align-items:center;gap:8px"><input id="rem-weekends" type="checkbox" style="width:auto" ${rem.reply_count_weekends ? 'checked' : ''}> Count weekends in the waiting time</label>
      <label style="flex-direction:row;align-items:center;gap:8px"><input id="rem-labels" type="checkbox" style="width:auto" ${rem.gmail_labels ? 'checked' : ''}> Label client emails in Gmail with their pipeline stage (under "Beyond Hub")</label><br>
      <p class="muted">The morning summary lists emails waiting for a reply, overdue and upcoming payments, unsigned agreements and events this week without a prep sheet.
        It's sent from the connected Gmail, and only on days with something to report. Times are UK time.</p>
      <button id="rem-save" class="primary admin-only">Save reminders</button>
      <h2>Notifications on this device</h2>
      <p class="muted" id="push-state">Checking…</p>
      <div class="row"><button id="push-on" class="primary" hidden>Turn on notifications</button>
        <button id="push-test" hidden>Send a test</button><button id="push-off" hidden>Turn off on this device</button></div>
    </div>`;
  const gmDisconnect = document.getElementById('gm-disconnect');
  if (gmDisconnect) gmDisconnect.addEventListener('click', async () => {
    if (!confirm('Disconnect Gmail? Emails already read stay in the hub. You can reconnect any time.')) return;
    await api('/api/gmail/disconnect', { method: 'POST' });
    location.hash = '#/settings';
    route();
  });
  document.getElementById('rem-save').addEventListener('click', async () => {
    const v = (id) => document.getElementById(id);
    try {
      await api('/api/reminders', { method: 'PUT', json: {
        reply_hours: Number(v('rem-hours').value), digest_hour: Number(v('rem-digest').value),
        quiet_start_hour: Number(v('rem-quiet-start').value), quiet_end_hour: Number(v('rem-quiet-end').value),
        reminder_recipients: v('rem-to').value, reply_count_weekends: v('rem-weekends').checked, gmail_labels: v('rem-labels').checked,
      } });
      toast('Reminders saved');
    } catch (err) { toast(err.message, true); }
  });
  mePromise.then((me) => {
    const listed = String(rem.reminder_recipients || '').toLowerCase().split(/[\s,;]+/).includes(String(me.email || '').toLowerCase());
    if (!listed) document.getElementById('push-state').insertAdjacentHTML('afterend',
      `<p class="muted">Your address isn't in "Send reminders to" above, so you won't get reminder notifications until it's added.</p>`);
  });
  setUpPushButtons(rem.devices || []);
  const numFields = ['num-prefix', 'num-next', 'num-width'].map((n) => document.getElementById(n));
  const preview = () => {
    const [prefix, next, width] = numFields.map((f) => f.value);
    document.getElementById('num-preview').textContent = `${prefix}${String(Math.max(1, Number(next) || 1)).padStart(Math.min(9, Math.max(1, Number(width) || 1)), '0')}`;
  };
  numFields.forEach((f) => f.addEventListener('input', preview));
  document.getElementById('num-save').addEventListener('click', async () => {
    try {
      const res = await api('/api/invoice-numbering', { method: 'PUT', json: { prefix: numFields[0].value, next: Number(numFields[1].value), width: Number(numFields[2].value) } });
      toast(`Next invoice will be ${res.next_reference}`);
    } catch (err) { toast(err.message, true); }
  });
  const match = document.getElementById('num-match');
  if (match) match.addEventListener('click', async () => {
    match.disabled = true;
    document.getElementById('num-state').textContent = 'Checking FreeAgent…';
    try {
      const res = await api('/api/invoice-numbering/match-freeagent', { method: 'POST' });
      numFields[0].value = res.prefix; numFields[1].value = res.next; numFields[2].value = res.width; preview();
      document.getElementById('num-state').textContent = `FreeAgent's latest is ${res.freeagent_latest}, so the next invoice will be ${res.next_reference}.`;
    } catch (err) {
      document.getElementById('num-state').textContent = '';
      toast(err.message, true);
    } finally { match.disabled = false; }
  });
  const disconnect = document.getElementById('fa-disconnect');
  if (disconnect) disconnect.addEventListener('click', async () => {
    if (!confirm('Disconnect FreeAgent? You can reconnect any time.')) return;
    await api('/api/freeagent/disconnect', { method: 'POST' });
    location.hash = '#/settings';
    route();
  });
  document.getElementById('save').addEventListener('click', async () => {
    const v = (id) => document.getElementById(id).value;
    await api('/api/settings', { method: 'PUT', json: {
      business_name: v('business_name'), vat_rate_percent: Number(v('vat_rate_percent')),
      deposit_percent: Number(v('deposit_percent')), quote_valid_days: Number(v('quote_valid_days')), quote_terms: v('quote_terms'),
      contact_lines: v('contact_lines'), footer_tagline: v('footer_tagline'), questions_email: v('questions_email'),
      bank_account_name: v('bank_account_name'), bank_sort_code: v('bank_sort_code'), bank_account_number: v('bank_account_number'),
      terms_url: v('terms_url'), agreement_template: v('agreement_template'),
    } });
    toast('Settings saved');
  });
}

// ---------- event prep ----------

/**
 * Quantities and a starting checklist from the quote, using the SOP's planning figures:
 * pancakes 4 per guest, ~110 per 900ml batter bottle, ~50 per batch; 2 staff (3 from 251 guests);
 * service 2 hours up to 150 guests, 2.5 hours up to 300.
 */
function prepFacts(q) {
  const lines = q.line_items || [];
  const text = lines.map((i) => i.description).join(' | ');
  const pkg = (/\b(Classic|Deluxe|Signature)\b/.exec(text) || [])[1] || '';
  const picks = { Classic: 2, Deluxe: 4, Signature: 6 }[pkg];
  const guests = Number(q.guests) || 0;
  if (/pancake station/i.test(text)) {
    const pancakes = guests * 4;
    const bottles = Math.ceil(pancakes / 110);
    return {
      product: 'pancake',
      productLabel: 'Pancake station',
      rows: [
        ['Package', pkg ? `${pkg}${picks ? ` · ${picks} toppings + ${picks} sauces` : ''}` : ''],
        ['Guests', guests ? String(guests) : 'Not set on the quote'],
        ['Service length', !guests ? '' : guests <= 150 ? '2 hours' : guests <= 300 ? '2.5 hours' : 'Bespoke (over 300 guests)'],
        ['Staff', !guests ? '' : guests >= 251 ? '3' : '2'],
        ['Mini pancakes (plan)', guests ? `about ${pancakes} (4 per guest)` : ''],
        ['Batter bottles (900ml)', guests ? `${bottles} (about 110 pancakes each), plus a spare` : ''],
        ['Batches', guests ? `about ${Math.ceil(pancakes / 50)} (≈50 per batch, 5–10 min each)` : ''],
      ],
      checklist: [
        'Mini pancake machines ×2 (one in use, one backup)',
        guests ? `Batter bottles ×${bottles + 1} (900ml, includes a spare)` : 'Batter bottles (900ml)',
        `Toppings${picks ? ` ×${picks}` : ''} (see selections)`,
        `Sauces${picks ? ` ×${picks}` : ''} (see selections)`,
        'Serving ware and napkins',
        'Extension lead',
        'Table cover',
        'Signage / customisation (if booked)',
      ],
    };
  }
  if (/croffle/i.test(text)) {
    const croffles = lines.filter((i) => /croffle/i.test(i.description)).reduce((n, i) => n + Number(i.quantity || 0), 0);
    return {
      product: 'croffle',
      productLabel: 'Croffle station',
      rows: [
        ['Package', pkg ? `${pkg}${picks ? ` · ${picks} toppings + ${picks} sauces` : ''}` : ''],
        ['Croffles', croffles ? String(croffles) : ''],
        ['Venue needs', '6ft table, power within about 5 metres, shelter if outdoors'],
        ['Setup time', '30–45 minutes before service'],
      ],
      checklist: [
        'Croffle machine(s)',
        croffles ? `Croffle dough for ${croffles} croffles (plus a few spare)` : 'Croffle dough',
        `Toppings${picks ? ` ×${picks}` : ''} (see selections)`,
        `Sauces${picks ? ` ×${picks}` : ''} (see selections)`,
        'Serving ware and napkins',
        'Extension lead',
        'Table cover',
        'Shelter / gazebo if outdoors (check with the venue)',
      ],
    };
  }
  if (/\bcake\b/i.test(text)) {
    return {
      product: 'cake',
      productLabel: 'Cake',
      rows: lines.map((i) => [i.quantity !== 1 ? `${i.quantity} ×` : 'Item', i.description]),
      checklist: [
        'Cake board and box',
        'Toppers and decorations',
        'Label: flavour and allergens',
        'Collection details and pickup time confirmed',
      ],
    };
  }
  return {
    product: 'other',
    productLabel: 'Event',
    rows: lines.map((i) => [i.quantity !== 1 ? `${i.quantity} ×` : 'Item', i.description]),
    checklist: ['Serving ware and napkins', 'Extension lead', 'Table cover'],
  };
}

// The pancake menu from the SOP. Croffle selections use the same list for now.
const PICK_MENU = {
  toppings: {
    standard: ['Oreo crumbs', 'Biscoff crumbs', 'Sprinkles', 'Mini marshmallows', 'Smarties'],
    premium: ['Kunafa', 'Fresh chopped strawberries', 'Cake pieces', 'Hazelnuts', 'Pistachios'],
  },
  sauces: {
    standard: ['Milk chocolate', 'White chocolate', 'Biscoff', 'Mango'],
    premium: ['Cookies & cream', 'Pistachio', 'Chocolate hazelnut'],
  },
};

const SELECTION_LABEL = /^[\s•*·▪◦-]*(?:(?:standard|premium|chosen|agreed|selected|the)\s+)?(toppings?|sauces?)\b\s*(?:\([^)]*\)|[x×]\s*\d+)?\s*[:–—-]?\s*(.*)$/i;

/** Toppings and sauces in the Selections text, and which lines they came from (same rules as the agreement). */
function parseSelectionLines(text) {
  const out = { toppings: [], sauces: [], used: new Set() };
  let current = null;
  let bulleted = null;
  const add = (value) => {
    if (!current) return;
    for (const part of value.split(/[,;]|\s\+\s|\band\b(?!\s*cream)/i)) {
      const item = part.replace(/^[\s•*·▪◦\d.)–—-]+/, '').replace(/\s+/g, ' ').trim();
      if (item && !out[current].some((x) => x.toLowerCase() === item.toLowerCase())) out[current].push(item);
    }
  };
  String(text || '').replace(/\r/g, '').split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (!line) { current = null; return; }
    const label = SELECTION_LABEL.exec(line);
    if (label) {
      current = /^t/i.test(label[1]) ? 'toppings' : 'sauces';
      bulleted = null;
      out.used.add(i);
      add(label[2]);
      if (label[2].trim()) current = null; // "Toppings: a, b" is complete on its line
      return;
    }
    if (/^[\s•*·-]*[A-Za-z][A-Za-z /&]{1,30}:/.test(line)) { current = null; return; }
    // A list under a heading: if it starts with bullets, the first line without one ends it.
    const isBullet = /^[•*·▪◦–—-]|^\d+[.)]\s/.test(line);
    if (current && bulleted === null) bulleted = isBullet;
    if (current && bulleted && !isBullet) current = null;
    if (current) { out.used.add(i); add(line); }
  });
  return out;
}

/** Replaces the toppings and sauces in the Selections text with two tidy lines, keeping everything else. */
function writeSelectionLines(text, toppings, sauces) {
  const { used } = parseSelectionLines(text);
  const rest = String(text || '').replace(/\r/g, '').split('\n').filter((_, i) => !used.has(i));
  while (rest.length && !rest[0].trim()) rest.shift();
  const lines = [];
  if (toppings.length) lines.push(`Toppings: ${toppings.join(', ')}`);
  if (sauces.length) lines.push(`Sauces: ${sauces.join(', ')}`);
  return [...lines, ...rest].join('\n').trim();
}

async function renderPrep(quoteId) {
  const [q, prepRes, settings] = await Promise.all([api(`/api/quotes/${quoteId}`), api(`/api/quotes/${quoteId}/prep`), api('/api/settings')]);
  const facts = prepFacts(q);
  const prep = prepRes.data;
  if (!prep.checklist.length) prep.checklist = facts.checklist.map((item) => ({ item, done: false }));
  const fields = [
    ['arrival_time', 'Arrive / collect'], ['service_time', 'Service time'], ['contact_on_day', 'Contact on the day'],
    ['venue_address', 'Venue address'], ['access_parking', 'Access & parking'], ['power_setup', 'Power & setup'],
  ];
  app.innerHTML = `
    <div class="row"><h1>Event prep · ${esc(q.client_name || q.reference)}</h1><span class="spacer"></span>
      <a class="button" href="#/quote/${q.id}">Back to quote</a>
      <button id="prep-fill">Fill from chat</button>
      <button id="prep-save">Save</button>
      <button id="prep-pdf" class="primary">Download PDF</button></div>
    <p class="muted">${esc(q.event_type)} · ${esc(formatDate(q.event_date))} · ${esc(q.venue)}${prepRes.updated_at ? ` · last saved ${esc(formatDate(prepRes.updated_at))} by ${esc(prepRes.updated_by)}` : ''}</p>
    <div class="panel">
      <h2 style="margin-top:0">Quantities</h2>
      ${facts.rows.filter(([, v]) => v).length
        ? `<table><tbody>${facts.rows.filter(([, v]) => v).map(([k, v]) => `<tr><td class="muted" style="width:40%">${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</tbody></table>`
        : '<p class="muted">No quantities to work out for this quote.</p>'}
      <p class="muted">Worked out from the quote using the SOP's planning figures. Update the guests or items on the quote to change them.</p>
    </div>
    <div class="panel">
      <h2 style="margin-top:0">On the day</h2>
      <div class="grid">${fields.map(([k, l]) => `<label>${l}<textarea data-prep="${k}" rows="2" style="min-height:0">${esc(prep[k])}</textarea></label>`).join('')}</div>
      <h2>Allergies & dietary</h2>
      <textarea data-prep="allergies" placeholder="None noted yet. Confirm in writing before the event.">${esc(prep.allergies)}</textarea>
      <h2>Selections</h2>
      <div id="picker"></div>
      <textarea data-prep="selections" placeholder="Package, toppings, sauces, flavours…">${esc(prep.selections)}</textarea>
      <p class="muted">Tick the toppings and sauces above, or type them here as <code>Toppings: …</code> and <code>Sauces: …</code> lines. The booking agreement takes them from here.</p>
      <h2>Design & customisation</h2>
      <textarea data-prep="design_notes">${esc(prep.design_notes)}</textarea>
      <h2>Notes for the team</h2>
      <textarea data-prep="notes">${esc(prep.notes)}</textarea>
    </div>
    <div class="panel">
      <h2 style="margin-top:0">Checklist</h2>
      <div id="checklist"></div>
      <div class="row" style="margin-top:8px"><input id="check-new" placeholder="Add an item" style="flex:1;min-width:180px"><button id="check-add">Add</button></div>
    </div>`;

  const list = document.getElementById('checklist');
  const drawChecklist = () => {
    list.innerHTML = prep.checklist.map((c, i) => `
      <div class="row" style="margin:4px 0" data-i="${i}">
        <input type="checkbox" style="width:auto" ${c.done ? 'checked' : ''} data-k="done">
        <input data-k="item" value="${esc(c.item)}" style="flex:1;min-width:180px">
        <button data-k="remove" class="danger" title="Remove">✕</button>
      </div>`).join('') || '<p class="muted">No items.</p>';
  };
  drawChecklist();
  list.addEventListener('input', (e) => {
    const row = e.target.closest('[data-i]');
    if (!row) return;
    const c = prep.checklist[Number(row.dataset.i)];
    if (e.target.dataset.k === 'item') c.item = e.target.value;
    if (e.target.dataset.k === 'done') c.done = e.target.checked;
    unsavedChanges = true;
  });
  list.addEventListener('click', (e) => {
    if (e.target.dataset.k !== 'remove') return;
    prep.checklist.splice(Number(e.target.closest('[data-i]').dataset.i), 1);
    unsavedChanges = true;
    drawChecklist();
  });
  document.getElementById('check-add').addEventListener('click', () => {
    const input = document.getElementById('check-new');
    if (!input.value.trim()) return;
    prep.checklist.push({ item: input.value.trim(), done: false });
    input.value = '';
    unsavedChanges = true;
    drawChecklist();
  });
  app.querySelectorAll('[data-prep]').forEach((el) => el.addEventListener('input', () => {
    prep[el.dataset.prep] = el.value;
    unsavedChanges = true;
    if (el.dataset.prep === 'selections') drawPicker();
  }));

  // Toppings and sauces as tick boxes (pancake and croffle stations), kept in step with the Selections text.
  const picker = document.getElementById('picker');
  const selectionsBox = app.querySelector('[data-prep="selections"]');
  const pkg = (/\b(Classic|Deluxe|Signature)\b/.exec((q.line_items || []).map((i) => i.description).join(' ')) || [])[1] || '';
  const allowed = { Classic: 2, Deluxe: 4, Signature: 6 }[pkg] || 0;
  function drawPicker() {
    if (!['pancake', 'croffle'].includes(facts.product)) { picker.innerHTML = ''; return; }
    const chosen = parseSelectionLines(prep.selections);
    const group = (key, label, menu) => {
      const picked = chosen[key];
      const known = [...menu.standard, ...menu.premium];
      const others = picked.filter((p) => !known.some((k) => k.toLowerCase() === p.toLowerCase()));
      const has = (name) => picked.some((p) => p.toLowerCase() === name.toLowerCase());
      const chip = (name, premium) => {
        const blocked = premium && pkg === 'Classic' && !has(name);
        return `<label class="chip${has(name) ? ' on' : ''}${premium ? ' premium' : ''}"${blocked ? ' title="Classic includes standard choices only"' : ''}>
          <input type="checkbox" data-pick="${key}" value="${esc(name)}" ${has(name) ? 'checked' : ''} ${blocked ? 'disabled' : ''}>${esc(name)}${premium ? ' <small>premium</small>' : ''}</label>`;
      };
      const count = picked.length;
      const state = allowed ? ` <span class="${count > allowed ? 'over' : count === allowed ? 'done' : 'muted'}">${count} of ${allowed}${pkg ? ` (${pkg})` : ''}</span>` : ` <span class="muted">${count} chosen</span>`;
      return `<div class="pick-group"><strong>${label}</strong>${state}
        <div class="chips">${menu.standard.map((n) => chip(n, false)).join('')}${menu.premium.map((n) => chip(n, true)).join('')}</div>
        <input data-pick-other="${key}" placeholder="Other ${label.toLowerCase()} (separate with commas)" value="${esc(others.join(', '))}"></div>`;
    };
    picker.innerHTML = group('toppings', 'Toppings', PICK_MENU.toppings) + group('sauces', 'Sauces', PICK_MENU.sauces);
  }
  function pickerChanged() {
    const read = (key) => [
      ...[...picker.querySelectorAll(`[data-pick="${key}"]:checked`)].map((el) => el.value),
      ...picker.querySelector(`[data-pick-other="${key}"]`).value.split(',').map((x) => x.trim()).filter(Boolean),
    ];
    prep.selections = writeSelectionLines(prep.selections, read('toppings'), read('sauces'));
    selectionsBox.value = prep.selections;
    unsavedChanges = true;
  }
  picker.addEventListener('change', (e) => { if (e.target.matches('[data-pick], [data-pick-other]')) { pickerChanged(); drawPicker(); } });
  drawPicker();

  const save = async () => {
    await api(`/api/quotes/${quoteId}/prep`, { method: 'PUT', json: { data: prep } });
    unsavedChanges = false;
  };
  document.getElementById('prep-save').addEventListener('click', async () => {
    try { await save(); toast('Prep sheet saved'); } catch (err) { toast(err.message, true); }
  });
  document.getElementById('prep-fill').addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = 'Reading the chat…';
    try {
      if (unsavedChanges) await save();
      const res = await api(`/api/quotes/${quoteId}/prep/fill`, { method: 'POST' });
      toast(res.filled.length ? `Filled ${res.filled.length} field${res.filled.length === 1 ? '' : 's'} from the chat. Check them before the day.` : 'Nothing new found in the chat. Filled fields are never overwritten.');
      route();
    } catch (err) {
      toast(err.message, true);
      e.target.disabled = false;
      e.target.textContent = 'Fill from chat';
    }
  });
  document.getElementById('prep-pdf').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      if (unsavedChanges) await save();
      const venue = await api(`/api/quotes/${quoteId}/venue`).catch(() => null);
      await downloadPrepDocument(q, prep, facts, settings, venue && venue.link && !venue.problem ? venue.link : '');
    } catch (err) { toast(`Couldn't make the PDF: ${err.message}`, true); } finally { e.target.disabled = false; }
  });
}

// ---------- manual invoice ----------

async function renderNewInvoice() {
  const [prices, numbering] = await Promise.all([api('/api/prices'), api('/api/invoice-numbering')]);
  const activePrices = prices.filter((p) => p.active);
  const today = isoToday();
  const items = [{ description: '', quantity: 1, unit: 'each', unit_price_pence: 0, price_item_id: null }];
  app.innerHTML = `
    <div class="row"><h1>New manual invoice</h1><span class="spacer"></span><a class="button" href="#/invoices">Cancel</a></div>
    <p class="muted">For one-off jobs without a quote. The next number will be <strong>${esc(numbering.next_reference)}</strong>${''} (it follows FreeAgent when connected).</p>
    <div class="panel">
      <h2 style="margin-top:0">Billed to</h2>
      <div class="grid">
        <label>Client name<input id="m-client_name"></label>
        <label>Email<input id="m-client_email" type="email"></label>
        <label>Phone<input id="m-client_phone"></label>
        <label>Billing address<textarea id="m-client_address" rows="2" style="min-height:0"></textarea></label>
      </div>
      <h2>For</h2>
      <div class="grid">
        <label>What it's for<input id="m-event_type" placeholder="e.g. Birthday cake"></label>
        <label>Event / collection date<input id="m-event_date" type="date"></label>
        <label>Venue (optional)<input id="m-venue"></label>
      </div>
    </div>
    <div class="panel">
      <h2 style="margin-top:0">Lines</h2>
      <div class="table-wrap"><table>
        <thead><tr><th style="width:50%">Description</th><th class="num">Qty</th><th class="num">Unit price £</th><th class="num">Total</th><th></th></tr></thead>
        <tbody id="m-lines"></tbody>
      </table></div><br>
      <div class="row">
        <select id="m-add-price" style="width:auto;max-width:100%">
          <option value="">Add from price list…</option>
          ${activePrices.map((p) => `<option value="${p.id}">${esc(p.category ? p.category + ' – ' : '')}${esc(p.name)} (${money(p.price_pence)} / ${esc(p.unit)})</option>`).join('')}
        </select>
        <button id="m-add">Add line</button>
      </div><br>
      <div class="row" style="align-items:flex-start">
        <div class="grid" style="flex:1;min-width:240px">
          <label>Discount £<input id="m-discount" type="number" step="0.01" min="0" value="0.00"></label>
          <label>Invoice date<input id="m-issued" type="date" value="${today}"></label>
          <label>Due<input id="m-due" type="date" value="${addDays(today, 7)}"></label>
        </div>
        <div class="totals" id="m-totals"></div>
      </div>
      <label>Notes for the client (optional)<textarea id="m-notes" rows="2" style="min-height:0"></textarea></label>
      <label style="flex-direction:row;align-items:center;gap:8px;margin-top:6px"><input id="m-show-notes" type="checkbox" style="width:auto" checked> Show these notes on the invoice</label><br>
      <button id="m-issue" class="primary">Issue invoice</button>
    </div>`;

  const body = document.getElementById('m-lines');
  const total = () => computeTotals(items, toPence(document.getElementById('m-discount').value), 0, 0).total;
  const draw = () => {
    body.innerHTML = items.map((i, idx) => `
      <tr data-idx="${idx}">
        <td><input data-k="description" value="${esc(i.description)}" placeholder="What was provided"></td>
        <td class="num"><input data-k="quantity" type="number" step="any" value="${esc(i.quantity)}" style="width:80px"></td>
        <td class="num"><input data-k="price" type="number" step="0.01" value="${toPounds(i.unit_price_pence)}" style="width:100px"></td>
        <td class="num">${money(Math.round(Number(i.quantity || 0) * i.unit_price_pence))}</td>
        <td class="num"><button data-k="remove" class="danger" title="Remove">✕</button></td>
      </tr>`).join('');
    drawTotals();
  };
  const drawTotals = () => {
    document.getElementById('m-totals').innerHTML = `<div class="grand"><span>Total</span><span>${money(total())}</span></div>`;
  };
  body.addEventListener('input', (e) => {
    const tr = e.target.closest('tr[data-idx]');
    if (!tr) return;
    const item = items[Number(tr.dataset.idx)];
    if (e.target.dataset.k === 'description') item.description = e.target.value;
    if (e.target.dataset.k === 'quantity') item.quantity = Number(e.target.value);
    if (e.target.dataset.k === 'price') { item.unit_price_pence = toPence(e.target.value); item.price_item_id = null; }
    tr.children[3].textContent = money(Math.round(Number(item.quantity || 0) * item.unit_price_pence));
    unsavedChanges = true;
    drawTotals();
  });
  body.addEventListener('click', (e) => {
    if (e.target.dataset.k !== 'remove') return;
    items.splice(Number(e.target.closest('tr').dataset.idx), 1);
    draw();
  });
  document.getElementById('m-add').addEventListener('click', () => {
    items.push({ description: '', quantity: 1, unit: 'each', unit_price_pence: 0, price_item_id: null });
    draw();
  });
  document.getElementById('m-add-price').addEventListener('change', (e) => {
    const p = activePrices.find((x) => String(x.id) === e.target.value);
    if (!p) return;
    const blank = items.findIndex((i) => !i.description && !i.unit_price_pence);
    const line = { description: p.name, quantity: 1, unit: p.unit, unit_price_pence: p.price_pence, price_item_id: p.id };
    if (blank >= 0) items[blank] = line; else items.push(line);
    e.target.value = '';
    draw();
  });
  document.getElementById('m-discount').addEventListener('input', drawTotals);
  app.querySelectorAll('input, textarea').forEach((el) => el.addEventListener('input', () => { unsavedChanges = true; }));

  document.getElementById('m-issue').addEventListener('click', async (e) => {
    const v = (id) => document.getElementById(id).value;
    if (!v('m-client_name').trim()) { toast("Add the client's name.", true); return; }
    if (!confirm(`Issue invoice ${numbering.next_reference} for ${money(total())}?`)) return;
    e.target.disabled = true;
    try {
      const res = await api('/api/invoices/manual', { method: 'POST', json: {
        client_name: v('m-client_name'), client_email: v('m-client_email'), client_phone: v('m-client_phone'),
        client_address: v('m-client_address'), event_type: v('m-event_type'), event_date: v('m-event_date'), venue: v('m-venue'),
        line_items: items, discount_pence: toPence(v('m-discount')), issued_on: v('m-issued'), due_on: v('m-due'),
        client_notes: v('m-notes'), show_notes: document.getElementById('m-show-notes').checked,
      } });
      unsavedChanges = false;
      if (res.warning) toast(res.warning, true); else toast(`Invoice ${res.number} issued`);
      location.hash = `#/invoice/${res.id}`;
    } catch (err) {
      toast(err.message, true);
      e.target.disabled = false;
    }
  });
  draw();
}

// ---------- notifications on this device ----------

function urlBase64ToBytes(value) {
  const base64 = (value + '='.repeat((4 - (value.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
}

async function setUpPushButtons(myDevices) {
  const state = document.getElementById('push-state');
  const on = document.getElementById('push-on');
  const off = document.getElementById('push-off');
  const test = document.getElementById('push-test');
  const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    state.textContent = isIos && !standalone
      ? 'On iPhone, first add the hub to your Home Screen: tap Share, then "Add to Home Screen". Open it from there and come back to this page.'
      : "This browser can't show notifications. Try Chrome, Edge, Firefox or Safari.";
    return;
  }
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  const show = () => {
    const active = sub && myDevices.includes(sub.endpoint);
    if (Notification.permission === 'denied') {
      state.textContent = "Notifications are blocked for this site. Allow them in your browser or phone's settings, then reload.";
    } else {
      state.textContent = active
        ? 'Notifications are on for this device. You’ll hear about new client emails and anyone waiting for a reply.'
        : 'Get a notification on this device when a client emails or has been waiting for a reply.';
    }
    on.hidden = Boolean(active) || Notification.permission === 'denied';
    off.hidden = !active;
    test.hidden = !active;
  };
  show();
  on.addEventListener('click', async () => {
    on.disabled = true;
    try {
      if ((await Notification.requestPermission()) !== 'granted') { show(); return; }
      const { key } = await api('/api/push/key');
      sub = sub || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBytes(key) });
      await api('/api/push/subscribe', { method: 'POST', json: sub.toJSON() });
      myDevices.push(sub.endpoint);
      toast('Notifications are on');
      show();
    } catch (err) {
      toast(err.message, true);
    } finally { on.disabled = false; }
  });
  off.addEventListener('click', async () => {
    try {
      await api('/api/push/unsubscribe', { method: 'POST', json: { endpoint: sub.endpoint } });
      await sub.unsubscribe();
      myDevices.splice(myDevices.indexOf(sub.endpoint), 1);
      sub = null;
      toast('Notifications are off on this device');
      show();
    } catch (err) { toast(err.message, true); }
  });
  test.addEventListener('click', async () => {
    try { await api('/api/push/test', { method: 'POST', json: { endpoint: sub.endpoint } }); toast('Test sent'); } catch (err) { toast(err.message, true); }
  });
}

// ---------- social media planner ----------

function dayLabel(iso) {
  const diff = daysBetween(isoToday(), iso);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  return longDate(iso).replace(/ \d{4}$/, '');
}

function platformChips(platforms) {
  return String(platforms || '').split(',').filter(Boolean).map((p) => `<span class="chip">${esc(p)}</span>`).join('');
}

const POST_STATUS_LABELS = { idea: 'Idea', planned: 'Planned', ready: 'Ready', posted: 'Posted', skipped: 'Skipped' };

async function renderSocial() {
  const data = await api('/api/social');
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const tab = ['planner', 'ideas', 'posted'].includes(params.get('tab')) ? params.get('tab') : 'planner';
  const today = data.today;
  const scheduled = data.posts.filter((p) => p.status === 'planned' || p.status === 'ready');
  const ideas = data.posts.filter((p) => p.status === 'idea');
  const done = data.posts.filter((p) => p.status === 'posted' || p.status === 'skipped').sort((a, b) => (b.post_date + b.post_time).localeCompare(a.post_date + a.post_time));
  const postRow = (p) => `
    <a class="post-row" href="#/post/${p.id}">
      <span class="when">${esc(p.post_time)}</span>
      <span class="what"><div><strong>${esc(p.title)}</strong></div>
        <div class="chips">${platformChips(p.platforms)}${p.media_links ? `<span class="muted">${p.media_links.split('\n').length} file${p.media_links.split('\n').length === 1 ? '' : 's'}</span>` : '<span class="muted">no files yet</span>'}</div></span>
      ${badge(p.status === 'ready' ? 'ready' : 'planned')}
    </a>`;

  let body = '';
  if (tab === 'planner') {
    const missed = scheduled.filter((p) => p.post_date < today);
    const days = Array.from({ length: 14 }, (_, i) => addDays(today, i));
    const later = scheduled.filter((p) => p.post_date > days[days.length - 1]);
    body = `
      ${missed.length ? `<div class="panel warn-panel"><h2 style="margin-top:0">Missed</h2>${missed.map((p) => `
        <div class="muted">${esc(dayLabel(p.post_date))}</div>${postRow(p)}`).join('')}
        <p class="muted">Open one to post it now, move it to a new date, or mark it skipped.</p></div>` : ''}
      <div class="panel planner">${days.map((d) => {
        const items = scheduled.filter((p) => p.post_date === d);
        return `<div class="day ${d === today ? 'today' : ''}">
          <div class="day-head"><strong>${esc(dayLabel(d))}</strong>
            <a class="add-link" href="#/post/new?date=${d}">+ Add</a></div>
          ${items.length ? items.map(postRow).join('') : '<div class="muted day-empty">Nothing planned</div>'}
        </div>`;
      }).join('')}</div>
      ${later.length ? `<h2>Later</h2><div class="panel">${later.map((p) => `<div class="muted">${esc(dayLabel(p.post_date))}</div>${postRow(p)}`).join('')}</div>` : ''}`;
  } else if (tab === 'ideas') {
    const cat = params.get('cat') || '';
    const shown = cat ? ideas.filter((p) => p.category === cat) : ideas;
    const usedCats = data.categories.filter((c) => ideas.some((p) => p.category === c));
    body = `
      <div class="row chips-filter">
        <a class="chip ${cat ? '' : 'on'}" href="#/social?tab=ideas">All (${ideas.length})</a>
        ${usedCats.map((c) => `<a class="chip ${cat === c ? 'on' : ''}" href="#/social?tab=ideas&cat=${encodeURIComponent(c)}">${esc(c)}</a>`).join('')}
      </div>
      <div class="idea-grid">${shown.length ? shown.map((p) => `
        <div class="card idea">
          <div class="muted">${esc(p.category || 'Idea')}</div>
          <div><strong>${esc(p.title)}</strong></div>
          <div class="chips">${platformChips(p.platforms)}</div>
          ${p.notes ? `<div class="idea-notes">${esc(p.notes)}</div>` : ''}
          <div class="row" style="gap:6px;margin-top:8px">
            <a class="button primary small" href="#/post/${p.id}?schedule=1">Schedule</a>
            <a class="button small" href="#/post/${p.id}">Edit</a>
          </div>
        </div>`).join('') : '<p class="muted">No ideas here yet. Add one with "New idea".</p>'}</div>`;
  } else {
    body = `<div class="panel">${done.length ? `<div class="table-wrap"><table>
      <thead><tr><th>Date</th><th>Post</th><th>Status</th><th></th></tr></thead>
      <tbody>${done.map((p) => `<tr>
        <td>${esc(formatDate(p.post_date))}</td>
        <td><a href="#/post/${p.id}">${esc(p.title)}</a><div class="chips">${platformChips(p.platforms)}</div></td>
        <td>${badge(p.status)}${p.posted_url ? `<div><a href="${esc(p.posted_url)}" target="_blank" rel="noopener noreferrer">View post</a></div>` : ''}</td>
        <td class="num"><button data-reuse="${p.id}">Reuse as idea</button></td></tr>`).join('')}</tbody></table></div>`
      : '<p class="muted">Nothing posted yet. Posts you mark as posted show here for 90 days.</p>'}</div>`;
  }

  app.innerHTML = `
    <div class="row"><h1>Social</h1><span class="spacer"></span>
      <a class="button" href="#/post/new?idea=1">New idea</a>
      <a class="button primary" href="#/post/new?date=${today}">New post</a></div>
    <div class="tabs">
      <a class="${tab === 'planner' ? 'on' : ''}" href="#/social">Planner (${scheduled.length})</a>
      <a class="${tab === 'ideas' ? 'on' : ''}" href="#/social?tab=ideas">Ideas bank (${ideas.length})</a>
      <a class="${tab === 'posted' ? 'on' : ''}" href="#/social?tab=posted">Posted</a>
    </div>
    ${body}
    <p class="muted">You get a notification at each post's time (turn notifications on under Settings). Tap it for the caption, hashtags and files, ready to post.</p>`;
  app.querySelectorAll('[data-reuse]').forEach((b) => b.addEventListener('click', async () => {
    try {
      const res = await api(`/api/social/${b.dataset.reuse}/duplicate`, { method: 'POST' });
      toast('Copied to the ideas bank');
      location.hash = `#/post/${res.id}`;
    } catch (err) { toast(err.message, true); }
  }));
}

async function copyText(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`);
  } catch {
    toast("Couldn't copy. Select the text and copy it instead.", true);
  }
}

/** Names a link by where it goes, e.g. "Google Drive file 1". */
function linkLabel(url, i) {
  const host = (() => { try { return new URL(url).hostname; } catch { return ''; } })();
  const where = /drive\.google|docs\.google/.test(host) ? 'Google Drive' : /canva/.test(host) ? 'Canva' : /dropbox/.test(host) ? 'Dropbox' : host.replace(/^www\./, '');
  return `${where} file ${i + 1}`;
}

async function renderPost(id) {
  const isNew = id === 'new' || !id;
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const data = isNew ? { ...(await api('/api/social')), post: null } : await api(`/api/social/${id}`);
  const p = data.post || {
    title: '', category: '', platforms: 'Instagram', status: params.get('idea') ? 'idea' : 'planned',
    post_date: params.get('idea') ? '' : params.get('date') || isoToday(), post_time: '18:00',
    caption: '', hashtags: '', media_links: '', notes: '', posted_url: '',
  };
  const links = String(p.media_links || '').split('\n').filter(Boolean);
  const scheduledPost = !isNew && (p.status === 'planned' || p.status === 'ready');
  const chosen = new Set(String(p.platforms || '').split(',').filter(Boolean));
  const fullText = () => [document.getElementById('sp-caption').value.trim(), document.getElementById('sp-hashtags').value.trim()].filter(Boolean).join('\n\n');

  app.innerHTML = `
    <div class="row"><a href="#/social${p.status === 'idea' ? '?tab=ideas' : ''}">← Social</a><span class="spacer"></span>
      ${!isNew ? badge(p.status) : ''}</div>
    <h1>${isNew ? (p.status === 'idea' ? 'New idea' : 'New post') : esc(p.title)}</h1>
    ${scheduledPost ? `
    <div class="panel post-now">
      <h2 style="margin-top:0">Ready to post${p.post_date ? ` · ${esc(dayLabel(p.post_date))} ${esc(p.post_time)}` : ''}</h2>
      <div class="post-actions">
        <button class="primary" data-copy="all">Copy caption + hashtags</button>
        <button data-copy="caption">Copy caption</button>
        <button data-copy="hashtags">Copy hashtags</button>
        ${links.map((l, i) => `<a class="button" href="${esc(l)}" target="_blank" rel="noopener noreferrer">Open ${esc(linkLabel(l, i))}</a>`).join('')}
      </div>
      ${links.length ? '' : '<p class="muted">No files linked yet. Paste the Google Drive links below.</p>'}
      <div class="row" style="margin-top:12px;align-items:flex-end">
        <label style="flex:1;min-width:200px">Link to the live post (optional)<input id="sp-posted-url" type="url" placeholder="https://www.instagram.com/p/…"></label>
        <button id="sp-posted" class="primary">Mark as posted</button>
      </div>
    </div>` : ''}
    ${p.status === 'posted' && p.posted_url ? `<p><a href="${esc(p.posted_url)}" target="_blank" rel="noopener noreferrer">View the live post</a></p>` : ''}
    <div class="panel">
      <div class="grid">
        <label>Title (for you)<input id="sp-title" value="${esc(p.title)}" placeholder="e.g. Pancake station reel, Smith wedding"></label>
        <label>Type<select id="sp-category"><option value="">Choose…</option>
          ${data.categories.map((c) => `<option${c === p.category ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
        <label>Date (leave empty to keep it as an idea)<input id="sp-date" type="date" value="${esc(p.post_date)}"></label>
        <label>Time<input id="sp-time" type="time" value="${esc(p.post_time || '18:00')}"></label>
        <label>Status<select id="sp-status">
          ${Object.entries(POST_STATUS_LABELS).map(([v, l]) => `<option value="${v}"${v === p.status ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      </div>
      <div class="platforms">${data.platforms.map((pl) => `
        <label class="check"><input type="checkbox" value="${esc(pl)}" ${chosen.has(pl) ? 'checked' : ''}> ${esc(pl)}</label>`).join('')}</div>
      <label>Caption <span class="muted" id="sp-caption-count"></span><textarea id="sp-caption" style="min-height:150px">${esc(p.caption)}</textarea></label><br>
      <label>Hashtags <span class="muted" id="sp-hashtag-count"></span><textarea id="sp-hashtags" rows="2" style="min-height:0" placeholder="#londoncakes #pancakestation">${esc(p.hashtags)}</textarea></label><br>
      <label>Files: Google Drive links, one per line<textarea id="sp-links" rows="3" style="min-height:0" placeholder="https://drive.google.com/file/d/…">${esc(p.media_links)}</textarea></label>
      <p class="muted">In Google Drive, right-click the file (or tap ⋮ on your phone) → Share → Copy link, and paste it here.</p>
      <label>Notes<textarea id="sp-notes" rows="2" style="min-height:0" placeholder="Ideas, music, who's in it, what to film">${esc(p.notes)}</textarea></label><br>
      <div class="row">
        <button id="sp-save" class="primary">${isNew ? 'Save' : 'Save changes'}</button>
        ${!isNew ? '<button id="sp-delete" class="danger">Delete</button>' : ''}
      </div>
    </div>`;

  const caption = document.getElementById('sp-caption');
  const hashtags = document.getElementById('sp-hashtags');
  const counts = () => {
    const n = caption.value.length;
    document.getElementById('sp-caption-count').textContent = `${n} characters${n > 2200 ? ' (Instagram allows 2,200)' : ''}`;
    const tags = (hashtags.value.match(/#[^\s#]+/g) || []).length;
    document.getElementById('sp-hashtag-count').textContent = `${tags} hashtag${tags === 1 ? '' : 's'}${tags > 30 ? ' (Instagram allows 30)' : ''}`;
  };
  caption.addEventListener('input', counts);
  hashtags.addEventListener('input', counts);
  counts();
  ['sp-title', 'sp-caption', 'sp-hashtags', 'sp-links', 'sp-notes', 'sp-date', 'sp-time'].forEach((f) =>
    document.getElementById(f).addEventListener('input', () => { unsavedChanges = true; }));

  // Picking a date turns an idea into a planned post; clearing it puts it back in the ideas bank.
  const dateEl = document.getElementById('sp-date');
  const statusEl = document.getElementById('sp-status');
  dateEl.addEventListener('change', () => {
    if (dateEl.value && statusEl.value === 'idea') statusEl.value = 'planned';
    if (!dateEl.value && (statusEl.value === 'planned' || statusEl.value === 'ready')) statusEl.value = 'idea';
  });
  if (params.get('schedule')) { dateEl.value = dateEl.value || isoToday(); dateEl.dispatchEvent(new Event('change')); dateEl.focus(); }

  app.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.copy === 'all') copyText(fullText(), 'Caption and hashtags');
    else if (b.dataset.copy === 'caption') copyText(caption.value.trim(), 'Caption');
    else copyText(hashtags.value.trim(), 'Hashtags');
  }));

  const body = () => ({
    title: document.getElementById('sp-title').value, category: document.getElementById('sp-category').value,
    platforms: [...app.querySelectorAll('.platforms input:checked')].map((i) => i.value),
    status: statusEl.value, post_date: dateEl.value, post_time: document.getElementById('sp-time').value,
    caption: caption.value, hashtags: hashtags.value, media_links: document.getElementById('sp-links').value,
    notes: document.getElementById('sp-notes').value,
  });
  document.getElementById('sp-save').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      const b = body();
      if (isNew) {
        const res = await api('/api/social', { method: 'POST', json: b });
        unsavedChanges = false;
        toast(b.post_date ? 'Post planned' : 'Idea saved');
        location.hash = `#/post/${res.id}`;
      } else {
        await api(`/api/social/${id}`, { method: 'PUT', json: b });
        unsavedChanges = false;
        toast('Saved');
        route();
      }
    } catch (err) { toast(err.message, true); e.target.disabled = false; }
  });
  const del = document.getElementById('sp-delete');
  if (del) del.addEventListener('click', async () => {
    if (!confirm('Delete this post? This can’t be undone.')) return;
    await api(`/api/social/${id}`, { method: 'DELETE' });
    unsavedChanges = false;
    toast('Deleted');
    location.hash = '#/social';
  });
  const posted = document.getElementById('sp-posted');
  if (posted) posted.addEventListener('click', async () => {
    posted.disabled = true;
    try {
      if (unsavedChanges) await api(`/api/social/${id}`, { method: 'PUT', json: body() });
      await api(`/api/social/${id}/posted`, { method: 'POST', json: { url: document.getElementById('sp-posted-url').value } });
      unsavedChanges = false;
      toast('Marked as posted 🎉');
      location.hash = '#/social';
    } catch (err) { toast(err.message, true); posted.disabled = false; }
  });
}

// ---------- venue documents ----------
// Each confirmed booking has a private link for the venue (docs.beyondscrumptious.com/<ref>-<code>) with the
// event details, the booking's risk assessment and the business documents (PAT, insurance, hygiene).

const MAX_VENUE_DOC = 10 * 1024 * 1024;

async function uploadVenueDoc(body, fileName, params) {
  if (body.size > MAX_VENUE_DOC) throw new Error('That file is over 10 MB. Save it smaller and try again.');
  const qs = new URLSearchParams({ ...params, file_name: fileName });
  const res = await fetch(`/api/venue-docs?${qs}`, {
    method: 'POST',
    headers: { 'X-Requested-With': 'beyondhub', 'Content-Type': body.type || 'application/octet-stream' },
    body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
  return data;
}

function venueDocLine(d, { removable = false } = {}) {
  const state = d.expired ? '<span class="badge declined">expired</span>'
    : d.expires_on ? `<span class="muted">valid until ${esc(formatDate(d.expires_on))}</span>` : '';
  return `<li class="${d.expired ? 'expired' : ''}">
    <div><strong>${esc(d.title)}</strong> ${state}
      <div class="muted">${esc(d.business ? 'On every booking' : 'This booking only')} · ${d.content_type === 'application/pdf' ? 'PDF' : 'Image'}, ${esc(fileSize(d.size))}${d.expired ? ' · hidden from venues until replaced' : ''}</div></div>
    <span class="row" style="gap:6px"><a class="button" href="/api/venue-docs/${d.id}/file" target="_blank" rel="noopener">View</a>
      ${removable ? `<button data-doc-remove="${d.id}" class="danger${d.business ? ' admin-only' : ''}">Remove</button>` : ''}</span></li>`;
}

function fileSize(bytes) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function venueUploadForm(kinds, prefix) {
  return `<div class="grid venue-upload">
      <label>Type<select id="${prefix}-kind">${Object.entries(kinds).filter(([k]) => k !== 'risk_assessment')
        .map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
      <label>Name shown to the venue<input id="${prefix}-title" placeholder="e.g. PAT test certificate 2026"></label>
      <label>Valid until (optional)<input id="${prefix}-expires" type="date"></label>
      <label>File (PDF or photo, up to 10 MB)<input id="${prefix}-file" type="file" accept="application/pdf,image/jpeg,image/png"></label>
    </div>
    <div class="row" style="margin-top:8px"><button id="${prefix}-upload" class="primary">Upload</button></div>`;
}

function bindVenueUpload(prefix, extra, done) {
  const button = document.getElementById(`${prefix}-upload`);
  const kind = document.getElementById(`${prefix}-kind`);
  const title = document.getElementById(`${prefix}-title`);
  kind.addEventListener('change', () => { if (!title.value) title.placeholder = kind.options[kind.selectedIndex].text; });
  button.addEventListener('click', async () => {
    const file = document.getElementById(`${prefix}-file`).files[0];
    if (!file) { toast('Choose a file first', true); return; }
    button.disabled = true;
    button.textContent = 'Uploading…';
    try {
      await uploadVenueDoc(file, file.name, {
        ...extra, kind: kind.value, title: title.value.trim() || kind.options[kind.selectedIndex].text,
        expires_on: document.getElementById(`${prefix}-expires`).value,
      });
      toast('Uploaded');
      done();
    } catch (err) {
      toast(err.message, true);
      button.disabled = false;
      button.textContent = 'Upload';
    }
  });
}

function bindVenueRemove(root, done) {
  root.querySelectorAll('[data-doc-remove]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Remove this document? Venues will no longer see it.')) return;
    try { await api(`/api/venue-docs/${b.dataset.docRemove}`, { method: 'DELETE' }); toast('Removed'); done(); } catch (err) { toast(err.message, true); }
  }));
}

async function showQr(img, text) {
  if (!window.qrcode) await loadScript('/vendor/qrcode.js');
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  img.src = qr.createDataURL(4, 2);
}

/** The "Venue documents" panel on a quote. `save` saves unsaved edits on the quote first. */
async function renderVenueBox(quoteId, save) {
  const box = document.getElementById('venue-box');
  if (!box) return;
  const [v, prepRes] = await Promise.all([api(`/api/quotes/${quoteId}/venue`), api(`/api/quotes/${quoteId}/prep`)]);
  if (!document.body.contains(box)) return;
  if (!v.link) {
    box.innerHTML = `<p class="muted">When this quote is saved as <strong>accepted</strong>, the booking gets its own link for the venue,
      with the event details, a risk assessment made for this event, and your PAT, insurance and hygiene certificates.</p>`;
    return;
  }
  const prep = prepRes.data;
  const risk = v.docs.find((d) => !d.business && d.kind === 'risk_assessment');
  const others = v.docs.filter((d) => d !== risk);
  const live = v.docs.filter((d) => !d.expired);
  const missing = [['pat', 'PAT test certificate'], ['insurance', 'public liability insurance'], ['hygiene', 'food hygiene certificate']]
    .filter(([k]) => !live.some((d) => d.kind === k)).map(([, l]) => l);
  const q = await api(`/api/quotes/${quoteId}`);
  box.innerHTML = `
    ${v.problem ? `<div class="warn">${esc(v.problem)} The link won't open until this is fixed.</div><br>` : ''}
    <p class="muted">Send this link to the venue or let them scan the code. It shows the event details and the documents below, never prices or the client's contact details.
      ${v.expires_on ? `It works until ${esc(formatDate(v.expires_on))}.` : ''}</p>
    <div class="venue-link">
      <img id="venue-qr" alt="QR code for the venue link" width="140" height="140">
      <div style="flex:1;min-width:220px">
        <input id="venue-link" readonly value="${esc(v.link)}">
        <div class="row" style="margin-top:8px"><button id="venue-copy" class="primary">Copy link</button>
          <button id="venue-copy-msg">Copy message</button>
          <a class="button" href="${esc(v.link)}" target="_blank" rel="noopener">Open</a>
          <button id="venue-new">New link</button></div>
      </div>
    </div>
    <h3>Risk assessment</h3>
    ${risk ? `<ul class="doc-list">${venueDocLine(risk)}</ul><p class="muted">Made ${esc(formatDate(risk.created_at))}. Update it if the prep sheet or line items change.</p>`
      : '<p class="muted">Not made yet. It\'s built from this quote and the event prep sheet, so fill those in first.</p>'}
    <div class="row">
      <label style="flex-direction:row;align-items:center;gap:8px;margin:0"><input id="venue-outdoor" type="checkbox" style="width:auto" ${looksOutdoor(q, prep) ? 'checked' : ''}> Outdoors (adds weather hazards)</label>
      <button id="venue-risk" class="primary">${risk ? 'Update risk assessment' : 'Create risk assessment'}</button>
      <a class="button" href="#/prep/${quoteId}">Event prep sheet</a>
    </div>
    <h3>Documents on the link</h3>
    ${missing.length ? `<div class="warn">Not on the link yet: ${esc(missing.join(', '))}. <a href="#/venue-docs">Add business documents</a></div>` : ''}
    ${others.length ? `<ul class="doc-list">${others.map((d) => venueDocLine(d, { removable: !d.business })).join('')}</ul>` : '<p class="muted">None yet.</p>'}
    <details style="margin-top:10px"><summary>Add a document for this booking only</summary>${venueUploadForm(v.kinds, 'vb')}</details>`;

  const refresh = () => renderVenueBox(quoteId, save).catch((err) => toast(err.message, true));
  showQr(document.getElementById('venue-qr'), v.link).catch(() => {});
  document.getElementById('venue-copy').addEventListener('click', () => copyText(v.link, 'Link'));
  document.getElementById('venue-copy-msg').addEventListener('click', () => copyText(
    `Hi, here are Beyond Scrumptious's documents for ${q.event_type ? `the ${q.event_type.toLowerCase()}` : 'the event'}${q.event_date ? ` on ${longDate(q.event_date)}` : ''}: risk assessment, PAT test certificate, insurance and food hygiene certificates.\n${v.link}`,
    'Message'));
  document.getElementById('venue-new').addEventListener('click', async () => {
    if (!confirm('Make a new link? The current link and QR code stop working straight away.')) return;
    try { await api(`/api/quotes/${quoteId}/venue/new-link`, { method: 'POST' }); toast('New link made'); refresh(); } catch (err) { toast(err.message, true); }
  });
  document.getElementById('venue-risk').addEventListener('click', async (e) => {
    const button = e.target;
    button.disabled = true;
    try {
      if (unsavedChanges) await save();
      const [quote, prepNow, settings, me] = await Promise.all([api(`/api/quotes/${quoteId}`), api(`/api/quotes/${quoteId}/prep`), api('/api/settings'), mePromise]);
      const p = prepNow.data;
      const gaps = [['venue_address', 'venue address'], ['arrival_time', 'arrival time'], ['service_time', 'serving times'], ['power_setup', 'power & setup']]
        .filter(([k]) => !String(p[k] || '').trim()).map(([, l]) => l);
      if (gaps.length && !confirm(`The event prep sheet doesn't have: ${gaps.join(', ')}. These will be left off the risk assessment.\n\nMake it anyway?`)) {
        button.disabled = false;
        return;
      }
      button.textContent = 'Making…';
      const outdoor = document.getElementById('venue-outdoor').checked;
      const rows = riskRowsFor(v.risk_rows, riskTags(quote), outdoor);
      const blob = await buildRiskAssessmentPdf(quote, p, { services: v.services, outdoor, rows, assessor: firstName(me.email) }, settings);
      await uploadVenueDoc(blob, `Risk assessment ${quote.reference}.pdf`, { quote_id: quoteId, kind: 'risk_assessment', title: 'Risk assessment' });
      toast('Risk assessment saved to the venue link');
      refresh();
    } catch (err) {
      toast(`Couldn't make the risk assessment: ${err.message}`, true);
      button.disabled = false;
    }
  });
  bindVenueUpload('vb', { quote_id: quoteId }, refresh);
  bindVenueRemove(box, refresh);
}

async function renderVenueDocs() {
  const data = await api('/api/venue-docs');
  app.innerHTML = `
    <h1>Venue documents</h1>
    <p class="muted">Documents here are on every confirmed booking's venue link: PAT test certificate, public liability insurance, food hygiene certificates
      and anything else venues ask for. Each booking's link, QR code and risk assessment are on its quote page.
      Expired documents are hidden from venues, and the morning summary reminds you a month before anything expires.</p>
    <div class="panel">
      <h2 style="margin-top:0">Business documents</h2>
      ${data.docs.length ? `<ul class="doc-list">${data.docs.map((d) => venueDocLine(d, { removable: true })).join('')}</ul>` : '<p class="muted">None yet. Start with your PAT test certificate and insurance.</p>'}
      <h3>Add a document</h3>
      ${venueUploadForm(data.kinds, 'bd')}
      <p class="admin-note">Only admins can change business documents.</p>
    </div>
    <div class="panel">
      <h2 style="margin-top:0">Risk assessment hazards</h2>
      <p class="muted">One hazard per line: <code>Applies to | Hazard | Who is at risk | Risk level | Control measures | Further action</code>.
        "Applies to" is <code>All</code>, <code>Pancake</code>, <code>Croffle</code>, <code>Cake</code> or <code>Outdoor</code> (several separated by commas);
        each booking's risk assessment only includes the rows for its services. Changes apply the next time you create or update a risk assessment.</p>
      <textarea id="risk-rows" class="tall" style="min-height:360px">${esc(data.risk_rows)}</textarea><br>
      <button id="risk-save" class="primary admin-only">Save hazards</button>
    </div>`;
  bindVenueUpload('bd', {}, route);
  bindVenueRemove(app, route);
  const rows = document.getElementById('risk-rows');
  rows.addEventListener('input', () => { unsavedChanges = true; });
  document.getElementById('risk-save').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await api('/api/venue-docs/risk-template', { method: 'PUT', json: { rows: rows.value } }); unsavedChanges = false; toast('Saved'); } catch (err) { toast(err.message, true); } finally { e.target.disabled = false; }
  });
}
