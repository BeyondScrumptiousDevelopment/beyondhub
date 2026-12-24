'use strict';

// Quotes and invoices as PDFs on the Beyond Scrumptious template (Invoice template.pdf):
// wordmark and contact lines, a powder-blue band with the title and document details, the
// client and event, the line items, totals, payment details and "Good to know", and a footer.
// Uses helpers from app.js (money maths and dates), which loads first.

const DOC = {
  navy: [25, 37, 63],
  slate: [63, 84, 120],
  tint: [197, 215, 236],
  surface: [216, 232, 244],
  mist: [243, 248, 251],
  left: 17,
  right: 193,
  pageW: 210,
  pageH: 297,
};

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.onload = resolve;
    el.onerror = () => reject(new Error(`couldn't load ${src}`));
    document.head.appendChild(el);
  });
}

async function fetchBase64(src) {
  const res = await fetch(src);
  if (!res.ok) throw new Error(`couldn't load ${src}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

let pdfAssets;
/** The PDF library, fonts and logo are only fetched the first time someone downloads a document. */
function loadPdfAssets() {
  pdfAssets = pdfAssets || (async () => {
    await loadScript('/vendor/jspdf.umd.min.js');
    await loadScript('/vendor/jspdf.plugin.autotable.min.js');
    const [dmSans, dmSansMedium, playfair, cormorant, allura, logo] = await Promise.all([
      fetchBase64('/vendor/fonts/DMSans-Regular.ttf'),
      fetchBase64('/vendor/fonts/DMSans-Medium.ttf'),
      fetchBase64('/vendor/fonts/PlayfairDisplay-Regular.ttf'),
      fetchBase64('/vendor/fonts/CormorantGaramond-LightItalic.ttf'),
      fetchBase64('/vendor/fonts/Allura-Regular.ttf'),
      fetchBase64('/brand/wordmark-navy.png'),
    ]);
    return { fonts: { dmSans, dmSansMedium, playfair, cormorant, allura }, logo: `data:image/png;base64,${logo}` };
  })();
  return pdfAssets.catch((err) => { pdfAssets = null; throw err; });
}

function newBrandedDoc(assets) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const fonts = [
    ['DMSans-Regular.ttf', assets.fonts.dmSans, 'DMSans', 'normal'],
    ['DMSans-Medium.ttf', assets.fonts.dmSansMedium, 'DMSans', 'bold'],
    ['PlayfairDisplay-Regular.ttf', assets.fonts.playfair, 'Playfair', 'normal'],
    ['CormorantGaramond-LightItalic.ttf', assets.fonts.cormorant, 'Cormorant', 'italic'],
    ['Allura-Regular.ttf', assets.fonts.allura, 'Allura', 'normal'], // signatures only
  ];
  for (const [file, data, name, style] of fonts) {
    doc.addFileToVFS(file, data);
    doc.addFont(file, name, style);
  }
  return doc;
}

// The fonts cover Latin characters; anything else (emoji etc.) is left out rather than printed as junk.
function docText(value) {
  return String(value ?? '').replace(/[^\x09\x0a\x0d\x20-\x7e -ÿ‐-‧‰-›€™−]/g, '');
}

function docMoney(pence) {
  const n = Math.abs(Number(pence || 0)) / 100;
  const s = `£ ${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return Number(pence) < 0 ? `− ${s}` : s;
}

function docDate(iso) {
  const p = parseIso(iso);
  if (!p) return '';
  return new Date(Date.UTC(p.y, p.m, p.d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function safeFileName(s) {
  return String(s || '').replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim();
}

/** Text with letter spacing; jsPDF's own right-alignment ignores the spacing, so measure it here. */
function spaced(doc, text, x, y, { space = 0, align = 'left' } = {}) {
  const t = docText(text);
  doc.setCharSpace(space);
  const width = doc.getTextWidth(t) + space * Math.max(0, t.length - 1);
  const startX = align === 'right' ? x - width : x;
  doc.text(t, startX, y);
  doc.setCharSpace(0);
  return width;
}

function setFont(doc, family, size, color = DOC.navy, style = 'normal') {
  doc.setFont(family, style);
  doc.setFontSize(size);
  doc.setTextColor(...color);
}

function rule(doc, x1, y, x2, color = DOC.tint, width = 0.25) {
  doc.setDrawColor(...color);
  doc.setLineWidth(width);
  doc.line(x1, y, x2, y);
}

function label(doc, text, x, y, align = 'left') {
  setFont(doc, 'DMSans', 6.2, DOC.navy);
  spaced(doc, text.toUpperCase(), x, y, { space: 0.55, align });
}

/**
 * Draws a quote or invoice.
 * d = {
 *   kind: 'QUOTE' | 'INVOICE', title: ['THANK', 'you'], meta: [[label, value]...],
 *   leftTitle, left: [[label, value]...], rightTitle, right: [[label, value]...],
 *   items: [{ name, details, qty, amount }], totals: [[label, amount, note?]...], grand: [label, amount],
 *   payment: { title, rows: [[label, value]...] } | null, notes: { title, text } | null,
 *   goodToKnow: [string...], fileName,
 * }
 */
// ---- Pieces shared by every document: header, title band and footer

function drawHeader(doc, assets, settings) {
  const { left: L, right: R } = DOC;
  const props = doc.getImageProperties(assets.logo);
  const logoW = 75;
  doc.addImage(assets.logo, 'PNG', L, 16, logoW, (logoW * props.height) / props.width, 'wordmark', 'FAST');
  setFont(doc, 'DMSans', 7.6, DOC.slate);
  String(settings.contact_lines || '').split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 5)
    .forEach((line, i) => spaced(doc, line, R, 14 + i * 4, { space: 0.1, align: 'right' }));
  rule(doc, L, 32.8, R);
}

/** The powder-blue band: a small label, a title like "THANK you", and up to three detail rows on the right. */
function drawBand(doc, kind, title, meta) {
  const { left: L, right: R } = DOC;
  doc.setFillColor(...DOC.surface);
  doc.rect(0, 33, DOC.pageW, 37.6, 'F');
  label(doc, kind, L, 51);
  setFont(doc, 'Playfair', 26, DOC.navy);
  const firstW = spaced(doc, title[0], L, 62.5, { space: 0.3 });
  if (title[1]) {
    setFont(doc, 'Cormorant', 30, DOC.navy, 'italic');
    doc.text(docText(title[1]), L + firstW + 3, 62.5);
  }
  meta.forEach(([k, v], i) => {
    const y = 44 + i * 8;
    label(doc, k, 132, y);
    setFont(doc, 'DMSans', 8.8, DOC.navy);
    doc.text(docText(v), 156.5, y);
    rule(doc, 132, y + 4, R);
  });
}

function drawFooters(doc, settings, kind, tagline = settings.footer_tagline) {
  const { left: L, right: R } = DOC;
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    rule(doc, L, 282, R);
    setFont(doc, 'DMSans', 6.2, DOC.slate);
    spaced(doc, String(tagline || '').toUpperCase(), L, 287, { space: 0.55 });
    spaced(doc, pages > 1 ? `${kind}  ${i}/${pages}` : kind, R, 287, { space: 0.55, align: 'right' });
  }
}

async function drawBrandedDocument(d, settings) {
  const assets = await loadPdfAssets();
  const doc = newBrandedDoc(assets);
  const { left: L, right: R } = DOC;
  const header = () => drawHeader(doc, assets, settings);

  // ---- Header, band and details
  header();
  drawBand(doc, d.kind, d.title, d.meta);

  // ---- Billed to / For, then the line items
  const rowsY = drawDetailBlocks(doc, d.leftTitle, d.left, d.rightTitle, d.right);
  window.autoTable(doc, {
    startY: rowsY,
    margin: { left: L, right: DOC.pageW - R, top: 40, bottom: 22 },
    head: [['ITEM', 'DETAILS', 'QTY', 'AMOUNT']],
    body: d.items.map((i) => [docText(i.name), docText(i.details), docText(i.qty), docMoney(i.amount)]),
    theme: 'plain',
    styles: { font: 'DMSans', fontSize: 8.4, textColor: DOC.slate, cellPadding: { top: 3.2, bottom: 3.2, left: 2, right: 2 }, valign: 'top' },
    headStyles: { font: 'DMSans', fontSize: 6.2, textColor: DOC.navy, cellPadding: { top: 1, bottom: 3, left: 2, right: 2 } },
    columnStyles: {
      0: { cellWidth: 45, font: 'Playfair', fontSize: 10, textColor: DOC.navy },
      1: { cellWidth: 'auto' },
      2: { cellWidth: 18, halign: 'right', textColor: DOC.navy },
      3: { cellWidth: 26, halign: 'right', textColor: DOC.navy },
    },
    didParseCell: (cell) => {
      if (cell.section === 'head') {
        cell.cell.styles.font = 'DMSans';
        cell.cell.styles.fontSize = 6.2;
        cell.cell.styles.textColor = DOC.navy;
        if (cell.column.index > 1) cell.cell.styles.halign = 'right';
      }
    },
    willDrawCell: (cell) => { if (cell.section === 'head') doc.setCharSpace(0.55); },
    didDrawCell: (cell) => {
      doc.setCharSpace(0);
      if (cell.column.index !== 3) return;
      const y = cell.cell.y + cell.cell.height;
      rule(doc, L, y, R, cell.section === 'head' ? DOC.navy : DOC.tint, cell.section === 'head' ? 0.35 : 0.25);
    },
    didDrawPage: () => { if (doc.getNumberOfPages() > 1 && doc.getCurrentPageInfo().pageNumber > 1) header(); },
  });
  let y = doc.lastAutoTable.finalY + 8;

  // ---- Totals
  const need = d.totals.length * 7 + 16;
  if (y + need > 270) { doc.addPage(); header(); y = 44; }
  const tx = 115.6;
  d.totals.forEach(([k, v, note]) => {
    setFont(doc, 'DMSans', 8.8, DOC.navy);
    const w = doc.getTextWidth(docText(k));
    doc.text(docText(k), tx, y);
    if (note) { setFont(doc, 'DMSans', 8.8, DOC.slate); doc.text(docText(note), tx + w + 2, y); }
    setFont(doc, 'DMSans', 8.8, DOC.navy);
    doc.text(v, R - 2, y, { align: 'right' });
    y += 7.3;
  });
  rule(doc, 113.8, y - 3.6, R, DOC.navy, 0.35);
  y += 3.4;
  setFont(doc, 'Playfair', 13, DOC.navy);
  const roomForLabel = R - 2 - doc.getTextWidth(d.grand[1]) - 4 - tx;
  if (doc.getTextWidth(docText(d.grand[0])) > roomForLabel) doc.setFontSize(10.5);
  doc.text(docText(d.grand[0]), tx, y);
  doc.setFontSize(13);
  doc.text(d.grand[1], R - 2, y, { align: 'right' });
  y += 10;

  // ---- Payment box and Good to know
  const goodLines = d.goodToKnow.map((g) => doc.setFont('DMSans', 'normal').setFontSize(8.2).splitTextToSize(docText(g), R - 113));
  const goodHeight = 10 + goodLines.reduce((h, lines) => h + lines.length * 4.2 + 1.2, 0);
  // Left column: the payment box and/or a notes box (an invoice can have both, one under the other).
  const boxWidth = 101.6 - L;
  const boxRows = d.payment ? d.payment.rows.length : 0;
  const notesLines = d.notes ? doc.setFont('DMSans', 'normal').setFontSize(8.4).splitTextToSize(docText(d.notes.text), boxWidth - 8) : [];
  const paymentHeight = d.payment ? 16 + boxRows * 8.2 : 0;
  const notesHeight = d.notes ? 14 + notesLines.length * 4.4 : 0;
  const gap = d.payment && d.notes ? 5 : 0;
  let by = Math.max(y, 182);
  if (by + Math.max(paymentHeight + gap + notesHeight, goodHeight) > 279) { doc.addPage(); header(); by = 44; }

  const boxFrame = (top, height, title) => {
    doc.setFillColor(...DOC.mist);
    doc.setDrawColor(...DOC.tint);
    doc.setLineWidth(0.25);
    doc.rect(L, top, boxWidth, height, 'FD');
    setFont(doc, 'Playfair', 11, DOC.navy);
    spaced(doc, title.toUpperCase(), L + 4.4, top + 7, { space: 0.35 });
  };
  if (d.payment) {
    boxFrame(by, paymentHeight, d.payment.title);
    d.payment.rows.forEach(([k, v], i) => {
      const ry = by + 16 + i * 8.2;
      label(doc, k, L + 4.4, ry);
      setFont(doc, 'DMSans', 8.8, DOC.navy);
      doc.text(docText(v), L + 36.7, ry);
      rule(doc, L + 4.4, ry + 4.3, 97.4);
    });
  }
  if (d.notes) {
    const ny = by + paymentHeight + gap;
    boxFrame(ny, notesHeight, d.notes.title);
    setFont(doc, 'DMSans', 8.4, DOC.slate);
    notesLines.forEach((line, i) => doc.text(line, L + 4.4, ny + 15 + i * 4.4));
  }

  setFont(doc, 'Playfair', 11, DOC.navy);
  spaced(doc, 'GOOD TO KNOW', 108, by + 3, { space: 0.35 });
  let gy = by + 10.5;
  goodLines.forEach((lines) => {
    setFont(doc, 'DMSans', 8.2, DOC.navy);
    doc.circle(110.3, gy - 1.05, 0.45, 'F');
    lines.forEach((line) => { doc.text(line, 113, gy); gy += 4.2; });
    gy += 1.2;
  });

  drawFooters(doc, settings, d.kind);

  doc.setProperties({ title: d.fileName, author: settings.business_name, creator: settings.business_name });
  doc.save(`${safeFileName(d.fileName)}.pdf`);
}

// ---------- Mapping quotes and invoices onto the template ----------

function lineItemsForDoc(lines) {
  return lines.map((i) => {
    const qty = i.unit && !['each', 'booking', 'cake'].includes(i.unit) ? `${i.quantity} ${i.unit}` : String(i.quantity);
    // Item names like "Pancake Station – Classic – 101–150 guests" read best split into name and details.
    const [name, ...rest] = String(i.description).split(' – ');
    return { name, details: rest.join(' · '), qty, amount: Math.round(i.quantity * i.unit_price_pence) };
  });
}

function subtotalRows(s) {
  const lines = s.line_items.reduce((sum, i) => sum + Math.round(i.quantity * i.unit_price_pence), 0);
  const rows = [];
  if (s.discount_pence > 0) {
    rows.push(['Items', docMoney(lines)]);
    rows.push(['Discount', docMoney(-s.discount_pence)]);
  }
  if (s.vat_pence) {
    rows.push(['Subtotal', docMoney(s.subtotal_pence)]);
    rows.push([`VAT (${s.vat_rate_percent}%)`, docMoney(s.vat_pence)]);
  }
  return rows;
}

function eventRows(s) {
  return [
    ['Event', s.event_type],
    ['Date', [docDate(s.event_date), s.event_time].filter(Boolean).join(', ')],
    ['Venue', s.venue],
  ];
}

function clientRows(s) {
  return [
    ['Name', s.client_name],
    s.client_address ? ['Address', s.client_address.replace(/\s*\n\s*/g, ', ')] : ['Phone', s.client_phone],
    ['Email', s.client_email],
  ];
}

async function downloadQuoteDocument(q, settings) {
  const t = computeTotals(q.line_items, q.discount_pence, q.vat_rate_percent, q.deposit_percent, q.deposit_fixed_pence);
  const issued = isoToday();
  const validUntil = addDays(issued, Number(settings.quote_valid_days) || 7);
  const s = { ...q, subtotal_pence: t.subtotal, vat_pence: t.vat };
  const totals = [...subtotalRows(s), ['Total', docMoney(t.total)]];
  let grand = ['Total', docMoney(t.total)];
  if (t.deposit && t.deposit < t.total) {
    totals.push([q.deposit_fixed_pence !== null && q.deposit_fixed_pence !== undefined ? 'Deposit to secure your date' : `Deposit to secure your date (${q.deposit_percent}%)`, docMoney(t.deposit)]);
    grand = ['Balance due', docMoney(t.total - t.deposit)];
  } else if (t.deposit >= t.total) {
    grand = ['Due to confirm your order', docMoney(t.total)];
  }
  if (grand[0] === 'Total') totals.pop();
  const terms = String(settings.quote_terms || '').split(/\n\s*\n/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  await drawBrandedDocument({
    kind: 'QUOTE',
    title: ['YOUR', 'quote'],
    meta: [['Quote no.', q.reference], ['Date', docDate(issued)], ['Valid until', docDate(validUntil)]],
    leftTitle: 'Prepared for',
    left: clientRows(q),
    rightTitle: 'For',
    right: eventRows(q),
    items: lineItemsForDoc(q.line_items),
    totals,
    grand,
    payment: null,
    notes: q.client_notes ? { title: 'Notes', text: q.client_notes } : null,
    goodToKnow: [
      `This quote is valid until ${docDate(validUntil)}`,
      t.deposit && t.deposit < t.total && q.final_payment_due ? `The balance is due by ${docDate(q.final_payment_due)}` : '',
      ...terms,
      settings.questions_email ? `Questions? ${settings.questions_email}` : '',
    ].filter(Boolean),
    fileName: `${settings.business_name} Quote ${q.reference}${q.client_name ? ' - ' + q.client_name : ''}`,
  }, settings);
}

async function downloadInvoiceDocument(inv, settings) {
  const s = inv.snapshot;
  const totals = [...subtotalRows(s), ['Total', docMoney(inv.total_pence)]];
  let grand;
  const items = lineItemsForDoc(s.line_items);
  const paid = Number(inv.paid_pence || 0);
  const outstanding = inv.amount_due_pence - paid;
  const paidRow = () => totals.push(['Paid so far', docMoney(-paid), inv.paid_on ? docDate(inv.paid_on) : '']);
  if (inv.kind === 'scheduled') {
    // One invoice for the total, with the deposit due first and the balance later.
    totals.push([`Deposit due ${docDate(inv.deposit_due_on)}`, docMoney(inv.deposit_pence)]);
    totals.push([`Balance due ${docDate(inv.due_on)}`, docMoney(inv.amount_due_pence - inv.deposit_pence)]);
    if (paid) paidRow();
    grand = outstanding <= 0 ? ['Paid in full', docMoney(0)]
      : paid ? ['Balance outstanding', docMoney(outstanding)] : ['Total due', docMoney(inv.amount_due_pence)];
  } else if (inv.kind === 'deposit') {
    if (paid) paidRow();
    grand = outstanding <= 0 ? ['Paid in full', docMoney(0)] : ['Deposit due', docMoney(outstanding)];
  } else if (inv.kind === 'balance') {
    totals.push(['Deposit paid', docMoney(-inv.deposit_paid_pence), inv.deposit_paid_on ? docDate(inv.deposit_paid_on) : '']);
    if (paid) paidRow();
    grand = outstanding <= 0 ? ['Paid in full', docMoney(0)] : ['Balance due', docMoney(outstanding)];
  } else {
    if (paid) paidRow(); else totals.pop();
    grand = outstanding <= 0 ? ['Paid in full', docMoney(0)] : [paid ? 'Balance outstanding' : 'Amount due', docMoney(outstanding)];
  }
  const daysBefore = s.event_date ? daysBetween(inv.due_on, s.event_date) : null;
  const beforeEvent = daysBefore !== null && daysBefore > 0 ? ` (${daysBefore} day${daysBefore === 1 ? '' : 's'} before your event)` : '';
  const what = inv.kind === 'deposit' ? 'Deposit' : inv.kind === 'balance' ? 'Balance' : 'Payment';
  const goodToKnow = ['Please use the invoice number as your payment reference'];
  if (inv.kind === 'scheduled') {
    goodToKnow.push(`A deposit of ${docMoney(inv.deposit_pence)} secures your date and is due by ${docDate(inv.deposit_due_on)}`);
    goodToKnow.push(`The balance of ${docMoney(inv.amount_due_pence - inv.deposit_pence)} is due by ${docDate(inv.due_on)}${beforeEvent}`);
  } else if (inv.kind === 'deposit') {
    goodToKnow.push(`Your deposit secures your date${s.event_date ? ` of ${docDate(s.event_date)}` : ''}`);
  } else if (beforeEvent) {
    goodToKnow.push(`${what} due ${daysBefore} day${daysBefore === 1 ? '' : 's'} before your event`);
  } else {
    goodToKnow.push(`${what} due by ${docDate(inv.due_on)}`);
  }
  if (settings.questions_email) goodToKnow.push(`Questions? ${settings.questions_email}`);
  await drawBrandedDocument({
    kind: 'INVOICE',
    title: ['THANK', 'you'],
    meta: [['Invoice no.', inv.number], ['Date', docDate(inv.issued_on)], ['Due', docDate(inv.due_on)]],
    leftTitle: 'Billed to',
    left: clientRows(s),
    rightTitle: 'For',
    right: [['Event', s.event_type], ['Date', docDate(s.event_date)], ['Quote ref.', s.quote_reference]],
    items,
    totals,
    grand,
    payment: {
      title: 'Pay by bank transfer',
      rows: [
        ['Account name', settings.bank_account_name],
        ['Sort code', settings.bank_sort_code],
        ['Account no.', settings.bank_account_number],
        ['Reference', inv.number],
      ],
    },
    notes: inv.show_notes && String(s.client_notes || '').trim() ? { title: 'Notes', text: s.client_notes } : null,
    goodToKnow,
    fileName: `${settings.business_name} Invoice ${inv.number}${s.client_name ? ' - ' + s.client_name : ''}`,
  }, settings);
}

// ---------- Flowing text (agreements and prep sheets) ----------

/** Writes headings, paragraphs and label rows down the page, starting new pages as needed. */
function textFlow(doc, assets, settings, startY) {
  const { left: L, right: R } = DOC;
  const flow = {
    y: startY,
    ensure(height) {
      if (flow.y + height > 276) { doc.addPage(); drawHeader(doc, assets, settings); flow.y = 42; }
    },
    heading(text) {
      flow.ensure(16);
      flow.y += 4;
      setFont(doc, 'Playfair', 11, DOC.navy);
      spaced(doc, String(text).toUpperCase(), L, flow.y, { space: 0.35 });
      flow.y += 6.5;
    },
    para(text, { color = DOC.slate, size = 9, x = L, width = R - L, gap = 2.4 } = {}) {
      setFont(doc, 'DMSans', size, color);
      const lines = doc.splitTextToSize(docText(text), width);
      lines.forEach((line) => { flow.ensure(5); setFont(doc, 'DMSans', size, color); doc.text(line, x, flow.y); flow.y += size * 0.47; });
      flow.y += gap;
    },
    rows(rows, { labelWidth = 38 } = {}) {
      rows.filter(([, v]) => String(v ?? '').trim()).forEach(([k, v]) => {
        setFont(doc, 'DMSans', 8.8, DOC.navy);
        const lines = doc.splitTextToSize(docText(v), R - L - labelWidth);
        flow.ensure(lines.length * 4.4 + 4);
        label(doc, k, L, flow.y);
        setFont(doc, 'DMSans', 8.8, DOC.navy);
        lines.forEach((line, i) => doc.text(line, L + labelWidth, flow.y + i * 4.4));
        flow.y += lines.length * 4.4 + 0.6;
        rule(doc, L, flow.y, R);
        flow.y += 4.6;
      });
    },
  };
  return flow;
}

/**
 * A value in a fixed-height detail row: shrinks the text to fit, and wraps onto a second line
 * rather than cutting anything off (a phone number must never be lost).
 */
function fitValue(doc, value, x, y, width) {
  const text = docText(value) || '–';
  for (const size of [8.8, 8, 7.4]) {
    setFont(doc, 'DMSans', size, DOC.navy);
    if (doc.getTextWidth(text) <= width) { doc.text(text, x, y); return; }
  }
  setFont(doc, 'DMSans', 7, DOC.navy);
  const lines = doc.splitTextToSize(text, width).slice(0, 2);
  lines.forEach((line, i) => doc.text(line, x, y - 1.6 + i * 3.2));
}

/** The "Billed to / For" style pair of blocks under the band. Returns the y below them. */
function drawDetailBlocks(doc, leftTitle, left, rightTitle, right) {
  const { left: L, right: R } = DOC;
  const block = (title, rows, x1, x2) => {
    setFont(doc, 'Playfair', 11, DOC.navy);
    spaced(doc, title.toUpperCase(), x1, 79, { space: 0.35 });
    rows.forEach(([k, v], i) => {
      const y = 88 + i * 8.2;
      label(doc, k, x1, y);
      fitValue(doc, v, x1 + 32, y, x2 - x1 - 33);
      rule(doc, x1, y + 4.3, x2);
    });
  };
  block(leftTitle, left, L, 101.6);
  block(rightTitle, right, 108, R);
  return 88 + Math.max(left.length, right.length) * 8.2 + 6;
}

// ---------- Booking agreement (laid out like the branded Terms & Conditions) ----------

/** The compact header used on every page of long documents: small wordmark left, title right. */
function drawCompactHeader(doc, assets, rightText) {
  const { left: L, right: R } = DOC;
  const props = doc.getImageProperties(assets.logo);
  const w = 34;
  doc.addImage(assets.logo, 'PNG', L, 9, w, (w * props.height) / props.width, 'wordmark', 'FAST');
  setFont(doc, 'DMSans', 6.2, DOC.slate);
  spaced(doc, rightText.toUpperCase(), R, 13, { space: 0.55, align: 'right' });
  rule(doc, L, 18, R);
}

function agreementBlocks(section) {
  return section.blocks || (section.paragraphs || []).map((text) => ({ type: 'p', text }));
}

async function downloadAgreementDocument(a, settings) {
  const c = a.content;
  const assets = await loadPdfAssets();
  const doc = newBrandedDoc(assets);
  const { left: L, right: R } = DOC;
  const headerText = `Booking agreement · ${c.number}`;
  const header = () => drawCompactHeader(doc, assets, headerText);

  // Title band, as on the Terms & Conditions
  header();
  doc.setFillColor(...DOC.surface);
  doc.rect(L, 24, R - L, 30, 'F');
  label(doc, `${c.service_name || 'Booking'} · ${c.number}`, L + 6, 33);
  setFont(doc, 'Playfair', 24, DOC.navy);
  const w = spaced(doc, 'BOOKING', L + 6, 46, { space: 0.3 });
  setFont(doc, 'Cormorant', 26, DOC.navy, 'italic');
  doc.text('Agreement', L + 6 + w + 3, 46);

  let y = 64;
  const ensure = (h) => { if (y + h > 274) { doc.addPage(); header(); y = 28; } };
  const para = (text, { color = DOC.navy, size = 8.8 } = {}) => {
    setFont(doc, 'DMSans', size, color);
    const lines = doc.splitTextToSize(docText(text), R - L);
    if (lines.length <= 6) ensure(lines.length * 4.3 + 1); // don't split short paragraphs across pages
    // A page break draws the header, which changes the font, so set it again before each line.
    lines.forEach((line) => { ensure(4.6); setFont(doc, 'DMSans', size, color); doc.text(line, L, y); y += 4.3; });
    y += 2.4;
  };

  c.sections.forEach((section) => {
    if (section.heading) {
      ensure(18);
      y += 4;
      if (section.number) {
        setFont(doc, 'Cormorant', 15, DOC.navy, 'italic');
        doc.text(section.number, L, y);
      }
      setFont(doc, 'Playfair', 11.5, DOC.navy);
      spaced(doc, section.heading.toUpperCase(), L + (section.number ? 10 : 0), y, { space: 0.4 });
      y += 3.2;
      rule(doc, L, y, R, DOC.tint, 0.35);
      y += 6;
    }
    agreementBlocks(section).forEach((block) => {
      if (block.type === 'p') para(block.text);
      if (block.type === 'list') {
        block.items.forEach((item) => {
          setFont(doc, 'DMSans', 8.8, DOC.navy);
          const lines = doc.splitTextToSize(docText(item), R - L - 7);
          ensure(lines.length * 4.3 + 1.5);
          setFont(doc, 'DMSans', 8.8, DOC.navy);
          doc.circle(L + 1.6, y - 1.05, 0.45, 'F');
          lines.forEach((line) => { doc.text(line, L + 5.5, y); y += 4.3; });
          y += 1;
        });
        y += 1.6;
      }
      if (block.type === 'fields') {
        block.rows.forEach(([k, v]) => {
          setFont(doc, 'DMSans', 8.8, DOC.navy);
          const valueX = L + 62;
          const lines = doc.splitTextToSize(docText(v), R - valueX);
          // Letter spacing isn't counted when wrapping, so wrap labels narrower than their column.
          const labelLines = doc.setFont('DMSans', 'normal').setFontSize(6.2).splitTextToSize(docText(k).toUpperCase(), 40);
          const h = Math.max(lines.length * 4.3, labelLines.length * 3.2) + 3.6;
          ensure(h + 1);
          setFont(doc, 'DMSans', 6.2, DOC.slate);
          labelLines.forEach((line, i) => spaced(doc, line, L, y + i * 3.2, { space: 0.45 }));
          setFont(doc, 'DMSans', 8.8, v === 'To be confirmed' ? DOC.slate : DOC.navy);
          lines.forEach((line, i) => doc.text(line, valueX, y + i * 4.3));
          y += h - 2.2;
          rule(doc, L, y, R);
          y += 4.6;
        });
        y += 1;
      }
      if (block.type === 'payments') {
        ensure(10 + block.rows.length * 8);
        window.autoTable(doc, {
          startY: y - 3,
          margin: { left: L, right: DOC.pageW - R, top: 26, bottom: 22 },
          head: [['PAYMENT', 'AMOUNT', 'DUE DATE']],
          body: [...block.rows.map((r) => r.map(docText)), ['Total', docText(block.total), '']],
          theme: 'plain',
          styles: { font: 'DMSans', fontSize: 8.8, textColor: DOC.navy, cellPadding: { top: 2.8, bottom: 2.8, left: 2, right: 2 } },
          headStyles: { fontSize: 6.2, cellPadding: { top: 1, bottom: 3, left: 2, right: 2 } },
          willDrawCell: (cell) => { if (cell.section === 'head') doc.setCharSpace(0.55); },
          didParseCell: (cell) => { if (cell.section === 'body' && cell.row.index === block.rows.length) cell.cell.styles.fontStyle = 'bold'; },
          didDrawCell: (cell) => {
            doc.setCharSpace(0);
            if (cell.column.index === 2) rule(doc, L, cell.cell.y + cell.cell.height, R, cell.section === 'head' ? DOC.navy : DOC.tint, cell.section === 'head' ? 0.35 : 0.25);
          },
          didDrawPage: () => { if (doc.getCurrentPageInfo().pageNumber > 1) header(); },
        });
        y = doc.lastAutoTable.finalY + 7;
      }
    });
  });

  // Electronic signature record (in place of the signature lines on the paper form)
  ensure(40);
  y += 4;
  setFont(doc, 'Playfair', 11.5, DOC.navy);
  spaced(doc, 'SIGNATURES', L, y, { space: 0.4 });
  y += 3.2;
  rule(doc, L, y, R, DOC.tint, 0.35);
  y += 7;
  if (a.status === 'void') {
    setFont(doc, 'DMSans', 8.8, DOC.navy);
    doc.text('Withdrawn: this agreement is not valid.', L, y);
    y += 8;
  } else if (a.status !== 'signed' || a.manual) {
    // Signature lines, as on the paper form, for signing by hand or in a PDF app.
    const line = (labelText, x, width, value = '') => {
      ensure(14);
      setFont(doc, 'DMSans', 6.2, DOC.slate);
      spaced(doc, labelText.toUpperCase(), x, y, { space: 0.45 });
      if (value) { setFont(doc, 'DMSans', 9, DOC.navy); doc.text(docText(value), x, y + 7.2); }
      doc.setDrawColor(...DOC.navy);
      doc.setLineWidth(0.25);
      doc.line(x, y + 9, x + width, y + 9);
    };
    const half = (R - L - 10) / 2;
    const customer = a.status === 'signed' ? a.signed_name : '';
    line('Customer full name', L, half, customer);
    line('Date', L + half + 10, half, a.status === 'signed' ? a.signed_when : '');
    y += 16;
    line('Customer signature', L, R - L);
    y += 20;
    const sig = c.business_signature;
    line('For Beyond Scrumptious: name', L, half, 'Naavyen Patel');
    line('Date', L + half + 10, half, sig ? docDate(sig.signed_on) : '');
    y += 16;
    line('Signature', L, R - L);
    if (sig) {
      // The owner's electronic signature, applied when they generated the agreement.
      setFont(doc, 'Allura', 24, DOC.navy);
      doc.text(docText(sig.name), L + 2, y + 7.6);
      setFont(doc, 'DMSans', 6.6, DOC.slate);
      doc.text(docText(`Signed electronically by ${sig.name} for Beyond Scrumptious on ${docDate(sig.signed_on)}`), L, y + 13);
    }
    y += sig ? 19 : 16;
    if (a.status === 'signed') {
      setFont(doc, 'DMSans', 7.4, DOC.slate);
      doc.text(docText(`Signed copy received from ${a.signed_name} (${a.signed_when}).`), L, y);
      y += 6;
    }
  }
  const signRows = a.status === 'signed' && !a.manual
    ? [
      ['Customer full name', a.signed_name],
      ['Customer signature', `Signed electronically by ${a.signed_name}`],
      ['Date', a.signed_when],
      ['Record', `Connection ${a.signed_ip || 'unknown'} · agreement fingerprint ${String(a.content_hash).slice(0, 16)}`],
      ['For Beyond Scrumptious', c.business_signature
        ? `Signed electronically by ${c.business_signature.name} on ${docDate(c.business_signature.signed_on)}`
        : `Naavyen Patel · issued ${docDate(c.created_on)}`],
    ]
    : [];
  signRows.forEach(([k, v]) => {
    setFont(doc, 'DMSans', 8.8, DOC.navy);
    const lines = doc.splitTextToSize(docText(v), R - L - 62);
    ensure(lines.length * 4.3 + 5);
    setFont(doc, 'DMSans', 6.2, DOC.slate);
    spaced(doc, k.toUpperCase(), L, y, { space: 0.45 });
    setFont(doc, 'DMSans', 8.8, DOC.navy);
    lines.forEach((line, i) => doc.text(line, L + 62, y + i * 4.3));
    y += lines.length * 4.3 + 1.4;
    rule(doc, L, y, R);
    y += 4.6;
  });

  drawFooters(doc, settings, 'BOOKING AGREEMENT');
  doc.setProperties({ title: `${settings.business_name} booking agreement ${c.number}`, author: settings.business_name });
  doc.save(`${safeFileName(`${settings.business_name} Booking Agreement ${c.number}${c.client_name ? ' - ' + c.client_name : ''}${a.status === 'signed' && !a.manual ? ' (signed)' : ''}`)}.pdf`);
}

// ---------- Event prep sheet (internal) ----------

async function downloadPrepDocument(q, prep, facts, settings, venueLink = '') {
  const assets = await loadPdfAssets();
  const doc = newBrandedDoc(assets);
  const { left: L, right: R } = DOC;
  drawHeader(doc, assets, settings);
  drawBand(doc, 'EVENT PREP', ['EVENT', 'prep'], [
    ['Event date', docDate(q.event_date) || '–'], ['Quote ref.', q.reference], ['Product', facts.productLabel],
  ]);
  const y = drawDetailBlocks(doc, 'Client', [
    ['Name', q.client_name], ['Phone', q.client_phone], ['On the day', prep.contact_on_day],
  ], 'Event', [
    ['Event', q.event_type], ['Time', prep.service_time || q.event_time], ['Venue', q.venue],
  ]);
  const flow = textFlow(doc, assets, settings, y);

  // Allergies first, so nobody can miss them.
  const allergyLines = doc.setFont('DMSans', 'normal').setFontSize(9.4).splitTextToSize(docText(prep.allergies || 'None noted. Confirm with the client in writing before the event.'), R - L - 10);
  const boxH = allergyLines.length * 4.6 + 4.4;
  flow.ensure(boxH + 18); // keep the heading and its box on the same page
  flow.heading('Allergies & dietary');
  doc.setFillColor(255, 244, 214);
  doc.setDrawColor(230, 194, 92);
  doc.setLineWidth(0.35);
  doc.rect(L, flow.y - 4.5, R - L, boxH, 'FD');
  setFont(doc, 'DMSans', 9.4, DOC.navy, prep.allergies ? 'bold' : 'normal');
  allergyLines.forEach((line, i) => doc.text(line, L + 5, flow.y + 0.2 + i * 4.6));
  flow.y += boxH + 3;

  flow.heading('On the day');
  flow.rows([
    ['Arrive / collect', prep.arrival_time], ['Service', prep.service_time], ['Address', prep.venue_address || q.venue],
    ['Access & parking', prep.access_parking], ['Power & setup', prep.power_setup],
  ]);

  if (facts.rows.length) {
    flow.heading('Quantities');
    flow.rows(facts.rows, { labelWidth: 48 });
  }


  if (prep.selections) { flow.heading('Selections'); flow.para(prep.selections, { color: DOC.navy }); }
  if (prep.design_notes) { flow.heading('Design & customisation'); flow.para(prep.design_notes, { color: DOC.navy }); }

  if (prep.checklist.length) {
    flow.heading('Checklist');
    prep.checklist.forEach((c) => {
      setFont(doc, 'DMSans', 9, DOC.navy);
      const lines = doc.splitTextToSize(docText(c.item), R - L - 10);
      flow.ensure(lines.length * 4.4 + 2.5);
      setFont(doc, 'DMSans', 9, DOC.navy);
      doc.setDrawColor(...DOC.navy);
      doc.setLineWidth(0.3);
      doc.rect(L, flow.y - 3.3, 3.6, 3.6);
      if (c.done) { doc.line(L + 0.7, flow.y - 1.4, L + 1.6, flow.y - 0.4); doc.line(L + 1.6, flow.y - 0.4, L + 3, flow.y - 2.8); }
      lines.forEach((line, i) => doc.text(line, L + 7, flow.y + i * 4.4));
      flow.y += lines.length * 4.4 + 2.4;
    });
  }
  if (prep.notes) { flow.heading('Notes'); flow.para(prep.notes, { color: DOC.navy }); }

  // If the venue asks for the risk assessment, PAT certificate or insurance: scan or share this.
  if (venueLink) {
    flow.ensure(46);
    flow.heading('Venue documents');
    const qrTop = flow.y - 2;
    await drawQr(doc, venueLink, L, qrTop, 30);
    flow.para('If the venue asks for our risk assessment, PAT test certificate, insurance or food hygiene certificates, let them scan this code or send them the link:', { x: L + 36, width: R - L - 36, color: DOC.navy });
    flow.para(venueLink, { x: L + 36, width: R - L - 36 });
    flow.y = Math.max(flow.y, qrTop + 36);
  }

  drawFooters(doc, settings, 'EVENT PREP', 'INTERNAL · NOT FOR CLIENTS');
  doc.setProperties({ title: `Event prep ${q.reference}`, author: settings.business_name });
  doc.save(`${safeFileName(`Event prep ${q.event_date || ''} ${q.client_name || q.reference}`)}.pdf`);
}

// ---------- Risk assessment (shown to venues on the booking's documents link) ----------

/** Who venues contact about the risk assessment (from the Beyond Scrumptious template). */
const RISK_CONTACT = { name: 'Naavyen Patel', email: 'naavyen@beyondscrumptious.com', phone: '+44 7933 903000' };

const OUTDOOR_WORDS = /\b(outdoors?|outside|garden|marquee|field|gazebo|tent|festival|park|lawn|courtyard|terrace)\b/i;

/** Which services a booking has, from its line items: pancake, croffle, cake. */
function riskTags(q) {
  const text = (q.line_items || []).map((i) => String(i.description || '')).join(' \n ').toLowerCase();
  const tags = [];
  if (/pancake/.test(text)) tags.push('pancake');
  if (/croffle/.test(text)) tags.push('croffle');
  if (/\bcakes?\b/.test(text.replace(/pancakes?/g, ''))) tags.push('cake');
  return tags;
}

function looksOutdoor(q, prep) {
  return OUTDOOR_WORDS.test([q.venue, q.event_type, q.summary, prep.venue_address, prep.access_parking, prep.power_setup, prep.notes].join(' '));
}

/**
 * The hazard rows that apply to this booking, as [hazard, who is at risk, risk level, control measures, further action].
 * Each line of the template is "Applies to | Hazard | Who is at risk | Risk level | Control measures | Further action"
 * (the older five-column "Applies to | Hazard | Who | Controls | Risk" still works).
 */
function riskRowsFor(template, tags, outdoor) {
  const have = new Set([...tags, ...(outdoor ? ['outdoor'] : [])]);
  const unknownServices = !tags.length; // nothing recognised: keep every service's rows, to be safe
  return String(template || '').split('\n').map((line) => line.split('|').map((s) => s.trim()))
    .filter((cells) => cells.length >= 4 && cells[1])
    .filter(([applies]) => {
      const wants = applies.toLowerCase().split(/[,/&]| and /).map((s) => s.trim()).filter(Boolean);
      if (!wants.length || wants.includes('all')) return true;
      return wants.some((w) => have.has(w.replace(/s$/, '')) || (unknownServices && w !== 'outdoor'));
    })
    .map((cells) => (cells.length >= 6
      ? [cells[1], cells[2], cells[3], cells[4], cells[5]]
      : [cells[1], cells[2], cells[4] || '', cells[3], '']));
}

/** Builds the booking's risk assessment and returns it as a PDF Blob. */
async function buildRiskAssessmentPdf(q, prep, opts, settings) {
  const assets = await loadPdfAssets();
  const doc = newBrandedDoc(assets);
  const { left: L, right: R } = DOC;
  const services = opts.services.length ? opts.services.join(', ') : 'Desserts';
  const today = isoToday();
  drawHeader(doc, assets, settings);
  drawBand(doc, 'RISK ASSESSMENT', ['RISK', 'assessment'], [
    ['Event date', docDate(q.event_date) || '–'], ['Booking ref.', q.reference], ['Assessed', docDate(today)],
  ]);
  const y = drawDetailBlocks(doc, 'Event', [
    ['Event', q.event_type], ['Venue', q.venue], ['Guests', q.guests ? String(q.guests) : ''],
  ], 'Our service', [
    ['Service', services], ['Arrive', prep.arrival_time], ['Serving', prep.service_time || q.event_time],
  ]);
  const flow = textFlow(doc, assets, settings, y);

  flow.heading('About this assessment');
  flow.para(`This risk assessment covers ${settings.business_name}'s ${services.toLowerCase()} at ${q.venue || 'the venue'}${q.event_date ? ` on ${docDate(q.event_date)}` : ''}${opts.outdoor ? ', which is outdoors or partly outdoors' : ''}. `
    + 'It lists the hazards from our equipment, food and team at the event, who could be harmed, and the controls we put in place. '
    + 'Risk ratings are after those controls. We check the setup again with the venue on arrival and follow the venue\'s own rules and emergency procedures.');

  const eventRows = [
    ['Address', prep.venue_address], ['Access & parking', prep.access_parking], ['Power & setup', prep.power_setup],
    ['Dietary needs', prep.allergies ? prep.allergies : 'None notified by the client. Allergen information is available at the stand.'],
  ].filter(([, v]) => String(v || '').trim());
  if (eventRows.length) {
    flow.heading('Event details');
    flow.rows(eventRows, { labelWidth: 40 });
  }

  flow.ensure(30);
  flow.heading('Hazards and controls');
  window.autoTable(doc, {
    startY: flow.y - 2,
    margin: { left: L, right: DOC.pageW - R, top: 40, bottom: 22 },
    head: [['HAZARD', 'WHO IS AT RISK', 'RISK LEVEL', 'CONTROL MEASURES', 'FURTHER ACTION']],
    rowPageBreak: 'avoid',
    body: opts.rows.map((r) => r.map(docText)),
    theme: 'plain',
    styles: { font: 'DMSans', fontSize: 8, textColor: DOC.slate, cellPadding: { top: 3, bottom: 3, left: 2, right: 2 }, valign: 'top', overflow: 'linebreak' },
    headStyles: { font: 'DMSans', fontSize: 6.2, textColor: DOC.navy, cellPadding: { top: 1, bottom: 3, left: 2, right: 2 } },
    columnStyles: { 0: { cellWidth: 36, textColor: DOC.navy }, 1: { cellWidth: 26 }, 2: { cellWidth: 17, textColor: DOC.navy }, 3: { cellWidth: 'auto' }, 4: { cellWidth: 21 } },
    didDrawCell: (data) => {
      if (data.section === 'head' && data.column.index === 0) rule(doc, L, data.cell.y + data.cell.height, R, DOC.navy, 0.3);
      if (data.section === 'body' && data.column.index === 0) rule(doc, L, data.cell.y + data.cell.height, R);
    },
    didDrawPage: (data) => { if (data.pageNumber > 1) drawHeader(doc, assets, settings); },
  });
  flow.y = doc.lastAutoTable.finalY + 10;

  flow.heading('Sign-off');
  flow.rows([
    ['Assessed by', `${opts.assessor ? `${opts.assessor}, ` : ''}${settings.business_name}`],
    ['Date', docDate(today)],
    ['Review', 'Reviewed on arrival with the venue, and updated if the setup or conditions change on the day.'],
    ['Documents', 'PAT test certificate, public liability insurance and food hygiene certificates are available on the same page as this assessment.'],
  ], { labelWidth: 40 });

  flow.ensure(26);
  flow.heading('Questions');
  flow.para('For any further questions, please feel free to contact me directly:', { color: DOC.navy, gap: 1 });
  flow.rows([['Name', RISK_CONTACT.name], ['Email', RISK_CONTACT.email], ['Phone / WhatsApp', RISK_CONTACT.phone]], { labelWidth: 40 });

  drawFooters(doc, settings, 'RISK ASSESSMENT');
  doc.setProperties({ title: `Risk assessment ${q.reference}`, author: settings.business_name });
  return doc.output('blob');
}

/** A QR code drawn as squares, so it stays sharp when printed. */
async function drawQr(doc, text, x, y, size) {
  if (!window.qrcode) await loadScript('/vendor/qrcode.js');
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const cell = size / n;
  doc.setFillColor(...DOC.navy);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (qr.isDark(r, c)) doc.rect(x + c * cell, y + r * cell, cell + 0.02, cell + 0.02, 'F');
  }
}
