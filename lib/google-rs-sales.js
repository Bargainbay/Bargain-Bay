// RS Solutions' side of lib/google-store-sales: workshop seats paid in person or
// by e-transfer, for the RS Google Ads account. The records live in the
// rs-solutions app, which hands them over with the contact already hashed; this
// only carries them into RS's own Google Sheet (never Bargain Bay's). Off until
// GOOGLE_RS_STORE_SALES_SHEET_ID is set.
import { isProduction } from './environment';
import { HEADER, conversionTime, writeSheet } from './google-store-sales';

export const RS_CONVERSION_NAME = 'Workshop seat paid in person';
const HASH = /^[0-9a-f]{64}$/;
const rsBase = () => (process.env.RSSOLUTIONS_SITE_URL || 'https://rssolutions.ca').replace(/\/+$/, '');

// Only rows of exactly the expected shape are written: a raw address or number
// arriving here by mistake must never reach the sheet.
export function rsRow(s) {
  const email = s?.emailHash || '';
  const phone = s?.phoneHash || '';
  const at = new Date(s?.at);
  const value = Number(s?.value);
  if ((email && !HASH.test(email)) || (phone && !HASH.test(phone)) || (!email && !phone)) return null;
  if (!/^WS-[A-Za-z0-9]{6,40}$/.test(s.ref || '') || Number.isNaN(at.getTime()) || !(value > 0)) return null;
  return [RS_CONVERSION_NAME, email, phone, conversionTime(at), Math.round(value * 100) / 100, 'CAD', s.ref, 'IN_STORE'];
}

export async function syncRsStoreSales({
  sheetId = process.env.GOOGLE_RS_STORE_SALES_SHEET_ID, key = process.env.META_LEADS_KEY,
  write = writeSheet, ready = isProduction(), fetchImpl = fetch
} = {}) {
  if (!sheetId || !ready) return { skipped: 'not configured', rows: 0 };
  if (!key) throw new Error('META_LEADS_KEY is not set, so RS Solutions sales cannot be read.');
  const res = await fetchImpl(`${rsBase()}/api/ops/store-sales`, {
    headers: { 'x-meta-leads-key': key }, signal: AbortSignal.timeout(30000), cache: 'no-store'
  });
  const j = await res.json().catch(() => ({}));
  // A failed read leaves yesterday's sheet alone rather than emptying it.
  if (!res.ok || !j.ok || !Array.isArray(j.sales)) throw new Error(`RS Solutions answered ${res.status}`);
  const rows = j.sales.map(rsRow).filter(Boolean);
  await write(sheetId, [HEADER, ...rows]);
  return { rows: rows.length, refused: j.sales.length - rows.length };
}
