// "No item more than 10% under the website price" (owner) — for every rep on the
// flat sales plan, per-sale-only included. Checked wherever a rep sets a price:
// invoice create and edit, quote create, edit and conversion, and order edits.
// Measured against what the site is asking right now (clearance and sale prices
// included). Only the owner can allow it (the invoice approval request).
//
// Applies to nobody else, and an admin is never stopped. Degrades OPEN, like the
// consignment check beside it: losing a sale to a failed lookup is the worse
// outcome.
import { isAdmin } from './auth';
import { query } from './db';
import { priceInvoice } from './invoices';
import { getMany } from './inventory';
import { decorate } from './pricing';
import { money, torontoToday } from './constants';
import { flatKeyFor, flatReps } from './flat-plan';
import { itemOverLimit } from './flat-commission-rules';

export const DISCOUNT_REASON = 'Discount over 10%';

async function listedPrices(skus) {
  const out = new Map();
  const live = await decorate(await getMany(skus), null);
  for (const u of live) out.set(String(u.id).toUpperCase(), Number(u.price));
  const missing = skus.filter((s) => !out.has(s.toUpperCase()));
  if (missing.length) {
    const { rows } = await query('SELECT sku, price FROM products WHERE sku = ANY($1::text[])', [missing]);
    for (const r of rows) out.set(String(r.sku).toUpperCase(), Number(r.price));
  }
  return out;
}

const keyOf = (l) => String(l.sku || '').trim().toUpperCase();
const discountTotal = (lines) => lines.filter((l) => l.kind === 'discount').reduce((a, l) => a + Math.abs(Number(l.amount || 0)), 0);

/**
 * '' when the sale may go ahead, otherwise why it needs the owner.
 * `previous` (an edit) is what was stored: an item no cheaper than before, with
 * no extra discount, is let through, so correcting an address on a sale the owner
 * already approved is not refused.
 */
export async function discountProblem(items, session, { addHst = false, taxInclusive = false, onDate = null, previous = null } = {}) {
  try {
    if (!session || isAdmin(session)) return '';
    const key = await flatKeyFor(session);
    const rep = key ? (await flatReps())[key] : null;
    // Nothing applies before the day they start on the plan.
    if (!rep || rep.startDate > torontoToday()) return '';
    const { lineItems } = priceInvoice(items, { addHst, taxInclusive: !!taxInclusive && !!addHst, onDate });
    let only = null;
    if (previous?.length && discountTotal(lineItems) <= discountTotal(previous) + 0.05) {
      const before = new Map(previous.filter(keyOf).map((l) => [keyOf(l), Number(l.amount)]));
      only = (l) => !before.has(keyOf(l)) || Number(l.amount) < before.get(keyOf(l)) - 0.05;
    }
    const skus = lineItems.filter((l) => l.sku).map((l) => String(l.sku).trim());
    if (!skus.length) return '';
    const listed = await listedPrices(skus);
    const bad = itemOverLimit(lineItems.map((l) => ({ ...l, list: l.sku ? listed.get(keyOf(l)) : 0 })), only);
    if (!bad) return '';
    return `${DISCOUNT_REASON}: “${bad.description}” is ${money(bad.list)} on the website, so it can’t go under ${money(bad.lowest)} before tax (this is ${money(bad.charged)}). Only the owner can allow it.`;
  } catch (e) {
    console.error('discount check failed', e?.message || e);
    return '';
  }
}
