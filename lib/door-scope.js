// What the crew may and may not do at a stop, and whether the customer signed for
// it. Read live from the invoice, so an extra added at 11am shows at 3pm.
// Imports only db and the rules, so jobs.js can use it without an import cycle.
import { query, hasDb } from './db';
import { signoffStatements, signoffFingerprint } from './signoff-rules';

const SHORT = { install: 'Installation', haul: 'Haul-away', door: 'Door / handrail removal' };

export async function scopeForOrders(orderIds = []) {
  const out = new Map();
  const ids = [...new Set(orderIds.filter((n) => n && Number.isFinite(Number(n))).map(Number))];
  if (!hasDb() || !ids.length) return out;
  try {
    const { rows: invs } = await query(
      `SELECT DISTINCT ON (order_id) id, number, order_id, total, hst, delivery_method, created_at
         FROM invoices WHERE order_id = ANY($1::int[]) AND status NOT IN ('void','refunded')
        ORDER BY order_id, id DESC`, [ids]);
    if (!invs.length) return out;
    const invIds = invs.map((i) => i.id);
    const { rows: items } = await query(
      'SELECT invoice_id, description, sku, amount, kind, refunded_at FROM invoice_items WHERE invoice_id = ANY($1::int[])', [invIds]);
    // The signature table may not exist yet; what's on the invoice still shows.
    const signs = await query(
      `SELECT DISTINCT ON (invoice_id) invoice_id, signed_name, signed_at, fingerprint FROM invoice_signoffs
        WHERE invoice_id = ANY($1::int[]) ORDER BY invoice_id, id DESC`, [invIds]).catch(() => ({ rows: [] }));
    for (const inv of invs) {
      const full = { ...inv, items: items.filter((i) => i.invoice_id === inv.id) };
      const extras = signoffStatements(full).filter((s) => SHORT[s.key]);
      const s = signs.rows.find((x) => x.invoice_id === inv.id);
      out.set(inv.order_id, {
        invoiceNumber: inv.number,
        included: extras.filter((e) => e.ok).map((e) => SHORT[e.key]),
        excluded: extras.filter((e) => !e.ok).map((e) => SHORT[e.key]),
        signedName: s?.signed_name || null,
        signedOn: s ? new Date(s.signed_at).toLocaleDateString('en-CA', { timeZone: 'America/Toronto', month: 'short', day: 'numeric' }) : null,
        stale: s ? s.fingerprint !== signoffFingerprint(full) : false
      });
    }
  } catch (e) {
    console.error('door scope lookup failed', e.message);
  }
  return out;
}

export async function scopeForSlip(number) {
  if (!hasDb()) return null;
  const r = await query('SELECT order_id FROM invoices WHERE number = $1', [number]).catch(() => null);
  const id = r?.rows[0]?.order_id;
  return id ? (await scopeForOrders([id])).get(id) || null : null;
}
