// "Discounts over 10% need the owner's OK" — for reps on the flat sales plan.
// Checked when the invoice is raised or changed, against what the site is asking
// for each unit right now (clearance and sale prices included), so a unit already
// marked down is measured from the marked-down price.
//
// Applies to nobody else: other staff work under their own agreements. An admin
// is never stopped. Quote conversion raises invoices through its own path and is
// not checked. Degrades OPEN, like the consignment check beside it: losing a sale
// to a failed lookup is the worse outcome.
import { isAdmin } from './auth';
import { query } from './db';
import { priceInvoice } from './invoices';
import { getMany } from './inventory';
import { decorate } from './pricing';
import { money, torontoToday } from './constants';
import { flatKeyFor, flatReps } from './flat-plan';
import { discountShare, overDiscountLimit } from './flat-commission-rules';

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

const isGoods = (l) => (l.kind || 'unit') === 'unit' || l.kind === 'discount';
const goodsTotal = (lines) => lines.filter(isGoods).reduce((a, l) => a + Number(l.amount || 0), 0);
const skuList = (lines) => lines.filter((l) => l.sku).map((l) => String(l.sku).trim().toUpperCase()).sort().join();

/**
 * '' when the sale may go ahead, otherwise why it needs the owner.
 * `previous` (an edit) is the invoice's stored lines: a save that neither swaps a
 * unit nor takes more off is let through, so correcting an address on a sale the
 * owner already approved is not refused.
 */
export async function discountProblem(items, session, { addHst = false, taxInclusive = false, onDate = null, previous = null } = {}) {
  try {
    if (!session || isAdmin(session)) return '';
    const key = await flatKeyFor(session);
    // A per-sale-only rep prices under their own agreement (no discount limit).
    const rep = key ? (await flatReps())[key] : null;
    // Nothing applies before the day they start on the plan.
    if (!rep || rep.perSaleOnly || rep.startDate > torontoToday()) return '';
    const { lineItems } = priceInvoice(items, { addHst, taxInclusive: !!taxInclusive && !!addHst, onDate });
    if (previous?.length && skuList(previous) === skuList(lineItems) && goodsTotal(lineItems) >= goodsTotal(previous) - 0.05) return '';
    const skus = lineItems.filter((l) => l.sku).map((l) => String(l.sku).trim());
    const listed = skus.length ? await listedPrices(skus) : new Map();
    const lines = lineItems.map((l) => ({ kind: l.kind, amount: l.amount, list: l.sku ? listed.get(String(l.sku).trim().toUpperCase()) : 0 }));
    if (!overDiscountLimit(lines)) return '';
    const asked = lines.filter((l) => (l.kind || 'unit') === 'unit').reduce((a, l) => a + (l.list > 0 ? l.list : l.amount), 0);
    return `${DISCOUNT_REASON}: this is ${(discountShare(lines) * 100).toFixed(1)}% under the listed price of ${money(asked)} before tax. It needs the owner’s OK.`;
  } catch (e) {
    console.error('discount check failed', e?.message || e);
    return '';
  }
}
