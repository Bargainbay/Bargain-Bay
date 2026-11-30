// Sales taken in the shop (or over the phone) reported to Google Ads, so a
// customer who came from an ad and paid in person is counted.
//
// Website orders are NOT here: lib/google-purchases already sends those. This
// writes paid staff invoices to a Google Sheet that Google Ads Data Manager
// imports on a schedule, matched on the customer's email or phone. Both leave
// this system only as SHA-256 hashes. Nobody who has opted out of our email or
// texts is included. Off until GOOGLE_STORE_SALES_SHEET_ID is set.
import crypto from 'node:crypto';
import { hasDb, query } from './db';
import { phoneKey } from './constants';
import { isProduction } from './environment';
import { sheetsClient } from './sheets';

export const CONVERSION_NAME = 'Store sale';
export const HEADER = [
  'Conversion name', 'Email (SHA256)', 'Phone (SHA256)', 'Conversion time',
  'Conversion value', 'Currency', 'Order ID', 'Event source'
];
// Google takes matched conversions up to 63 days old. The sheet always holds the
// whole window; Google drops repeats by Order ID.
export const WINDOW_DAYS = 60;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const OUR_ADDRESS = /@([a-z0-9-]+\.)*(bargainbay\.ca|rssolutions\.ca)$/;

// Google's own rules: trimmed, lower case, and no dots or +tag in a Gmail name.
export function normalEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || OUR_ADDRESS.test(e)) return null;
  const [name, host] = e.split('@');
  if (host !== 'gmail.com' && host !== 'googlemail.com') return e;
  const bare = name.split('+')[0].replace(/\./g, '');
  return bare ? `${bare}@${host}` : null;
}

export function normalPhone(phone) {
  const p = phoneKey(phone);
  // A real North American or international number, never a keypad placeholder.
  return p && /^\+\d{11,15}$/.test(p) && !/^\+1?(\d)\1+$/.test(p) ? p : null;
}

// "2026-11-30 14:05:00-05:00", on the Toronto clock.
export function conversionTime(date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset'
  }).formatToParts(date).map((p) => [p.type, p.value]));
  const offset = parts.timeZoneName.replace('GMT', '') || '+00:00';
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}${offset}`;
}

// Throws if anything cannot be read: an unreadable opt-out list sends nobody.
export async function storeSaleRows({ now = Date.now() } = {}) {
  const { rows: out } = await query(
    `SELECT identity, channel FROM (
        SELECT DISTINCT ON (identity, channel) identity, channel, event
          FROM consent_events ORDER BY identity, channel, at DESC, id DESC) latest
      WHERE event = 'withdrawn'`);
  const optedOut = new Set(out.map((r) => r.identity));
  const { rows } = await query(
    `SELECT i.number, i.email, i.phone, i.total, COALESCE(i.refund_total, 0) AS refunded,
            max(p.paid_at) AS paid_at
       FROM invoices i
       JOIN invoice_payments p ON p.invoice_id = i.id AND p.amount > 0
      WHERE i.status = 'paid'
        AND COALESCE(i.channel, 'manual') NOT IN ('web', 'salvage')
        AND COALESCE(i.brand, 'bargain_bay') = 'bargain_bay'
      GROUP BY i.id
     HAVING max(p.paid_at) > $1::timestamptz
      ORDER BY max(p.paid_at), i.id`,
    [new Date(now - WINDOW_DAYS * 86400000).toISOString()]);
  const sales = [];
  for (const r of rows) {
    const email = normalEmail(r.email);
    const phone = normalPhone(r.phone);
    // Opt-outs are recorded under the address as typed, not Google's spelling of it.
    const typed = String(r.email || '').trim().toLowerCase();
    if (optedOut.has(typed) || (email && optedOut.has(email)) || (phone && optedOut.has(phone))) continue;
    const value = Math.round((Number(r.total) - Number(r.refunded)) * 100) / 100;
    if ((!email && !phone) || !(value > 0)) continue;
    sales.push([
      CONVERSION_NAME,
      email ? sha256(email) : '',
      phone ? sha256(phone) : '',
      // A back-dated payment is stored at noon, which can be later today.
      conversionTime(new Date(Math.min(new Date(r.paid_at).getTime(), now))),
      value,
      'CAD',
      r.number,
      'IN_STORE'
    ]);
  }
  return sales;
}

export async function writeSheet(spreadsheetId, values) {
  const sheets = await sheetsClient();
  await sheets.spreadsheets.values.update({
    spreadsheetId, range: 'A1', valueInputOption: 'RAW', requestBody: { values }
  });
  // Written first, trimmed second, so an import never finds the sheet empty.
  await sheets.spreadsheets.values.clear({ spreadsheetId, range: `A${values.length + 1}:H` });
}

export async function syncStoreSales({
  sheetId = process.env.GOOGLE_STORE_SALES_SHEET_ID, write = writeSheet, ready = isProduction(), now = Date.now()
} = {}) {
  if (!hasDb()) return { skipped: 'no database', rows: 0 };
  if (!sheetId || !ready) return { skipped: 'not configured', rows: 0 };
  const sales = await storeSaleRows({ now });
  await write(sheetId, [HEADER, ...sales]);
  return { rows: sales.length };
}
