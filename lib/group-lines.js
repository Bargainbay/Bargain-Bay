// A bulk order is STORED as one invoice line per appliance (stock, cost, warranty
// and refunds all read a line as one unit) and SHOWN as one line: "20 × Fridge".
// Display only. No imports beyond constants.
import { isUnitLine } from './constants';

const keyOf = (it) => JSON.stringify([
  String(it.description || '').trim(), it.model || '',
  it.warrantyMonths ?? it.warranty_months ?? null,
  !!(it.finalSale ?? it.final_sale), !!it.refunded_at
]);

/**
 * Identical appliance lines become one, with `qty`, the summed `amount`, and
 * `each` (null when a spread discount left them a penny apart). A SKU is dropped
 * from a grouped row: it would name only one of the machines.
 */
export function groupInvoiceLines(items = []) {
  const out = [];
  const groups = new Map();
  for (const it of items || []) {
    const unit = it.kind == null || isUnitLine(it.kind);
    const cents = Math.round(Number(it.amount) * 100);
    const key = unit ? keyOf(it) : null;
    const g = key && groups.get(key);
    // More than a rounding penny apart is a different price, so a different line.
    if (g && Math.abs(cents - g.first) <= 1) {
      g.row.qty += 1;
      g.cents += cents;
      g.row.amount = g.cents / 100;
      g.row.sku = null;
      if (cents !== g.first) g.row.each = null;
      continue;
    }
    const row = { ...it, qty: 1, each: Number(it.amount) };
    out.push(row);
    if (key) groups.set(key, { row, first: cents, cents });
  }
  return out;
}
