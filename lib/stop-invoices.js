// The invoice lines behind a set of orders, for the driver's stop.
//
// Paid or not: balancesForOrders only sees what is still owed, and the question
// at the door is what was CHARGED. Never selects cost. Its own catch, like the
// balance lookup: the day's stops must load even if the invoice tables are off.
import { hasDb, query } from './db';

export async function invoicesForOrders(orderIds = []) {
  const ids = [...new Set(orderIds.filter(Boolean).map(Number).filter(Number.isFinite))];
  const out = new Map();
  if (!hasDb() || !ids.length) return out;
  try {
    const { rows } = await query(
      `SELECT i.order_id, i.number, i.status, i.subtotal, i.hst, i.total,
              COALESCE((SELECT json_agg(json_build_object(
                          'id', ii.id, 'description', ii.description, 'sku', ii.sku, 'kind', ii.kind,
                          'amount', ii.amount, 'refunded', ii.refunded_at IS NOT NULL) ORDER BY ii.id)
                          FROM invoice_items ii WHERE ii.invoice_id = i.id), '[]'::json) AS lines
         FROM invoices i
        WHERE i.order_id = ANY($1) AND i.status <> 'void'
        ORDER BY i.id`,
      [ids]
    );
    for (const r of rows) {
      const list = out.get(r.order_id) || [];
      list.push({
        number: r.number, status: r.status,
        subtotal: Number(r.subtotal) || 0, hst: Number(r.hst) || 0, total: Number(r.total) || 0,
        lines: r.lines.map((l) => ({ ...l, amount: Number(l.amount) || 0, refunded: l.refunded || r.status === 'refunded' }))
      });
      out.set(r.order_id, list);
    }
  } catch (e) {
    console.error('stop invoice lookup failed', e.message);
  }
  return out;
}
