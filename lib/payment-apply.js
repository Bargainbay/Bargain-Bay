// Tie a bank payment filed as "Supplier Payment ..." to what it paid for: supplier invoices and consigned units.
//
// One payment can cover several things and one thing can take several payments, so each link carries an amount.
// A thing is marked paid when its links cover it, dated to the latest bank payment among them. That is the same
// paid_at / paid_on the "Mark paid" button writes, so the ledger needs no second path. Something marked paid by
// hand can still be linked afterwards, which moves its paid date to the real bank date once fully covered.
// Nothing here chooses a match: a person ticks it.
import { query, withTransaction, hasDb } from './db';
import { ensureFinanceSchema } from './finance';
import { ensureConsignmentSchema } from './consignment';
import { isSupplierPayment } from './supplier-payments';

const c2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const key = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
export const supplierName = (category) => String(category || '').replace(/^\s*supplier payment[\s-]*/i, '').trim();

let _schema = null;
export function ensureApplySchema() {
  if (!hasDb()) return Promise.resolve();
  if (!_schema) {
    _schema = (async () => {
      await ensureFinanceSchema();
      await ensureConsignmentSchema();
      await query(`CREATE TABLE IF NOT EXISTS supplier_payment_applications (
        id serial PRIMARY KEY,
        expense_id integer NOT NULL,
        purchase_invoice_id integer,
        consignment_sku text,
        amount numeric(10,2) NOT NULL CHECK (amount > 0),
        created_by text,
        created_at timestamptz DEFAULT now(),
        CHECK ((purchase_invoice_id IS NULL) <> (consignment_sku IS NULL))
      )`);
    })().catch((e) => { _schema = null; throw e; });
  }
  return _schema;
}

/** Every supplier payment with how much of it has been applied. Newest first. */
export async function supplierPayments() {
  if (!hasDb()) return [];
  await ensureApplySchema();
  const { rows } = await query(
    `SELECT e.id, to_char(e.incurred_on,'YYYY-MM-DD') AS day, e.category, e.vendor,
            e.amount + COALESCE(e.tax,0) AS gross,
            COALESCE((SELECT SUM(a.amount) FROM supplier_payment_applications a WHERE a.expense_id = e.id), 0) AS applied
       FROM expenses e
      WHERE e.category ~* '^\\s*supplier payment'
      ORDER BY e.incurred_on DESC, e.id DESC LIMIT 2000`);
  return rows.map((r) => ({
    id: r.id, date: r.day, supplier: supplierName(r.category) || 'Not named', who: r.vendor || '',
    amount: c2(r.gross), applied: c2(r.applied), left: c2(r.gross - r.applied)
  }));
}

const INVOICE_SQL = `SELECT p.id, p.vendor, p.invoice_number, to_char(p.invoice_date,'YYYY-MM-DD') AS day,
    to_char(p.paid_at,'YYYY-MM-DD') AS paid,
    COALESCE(NULLIF(p.total,0), COALESCE(p.subtotal,0) + COALESCE(p.tax,0)) AS total,
    COALESCE((SELECT SUM(a.amount) FROM supplier_payment_applications a
               WHERE a.purchase_invoice_id = p.id), 0) AS applied
  FROM purchase_invoices p`;
// A consigned unit is only owed for once it has sold.
const UNIT_SQL = `SELECT c.sku, c.vendor, c.cost AS total, to_char(p.sold_at,'YYYY-MM-DD') AS day, p.sold_ref,
    to_char(c.paid_on,'YYYY-MM-DD') AS paid, p.make, p.model,
    COALESCE((SELECT SUM(a.amount) FROM supplier_payment_applications a
               WHERE a.consignment_sku = c.sku), 0) AS applied
  FROM consignment_units c JOIN products p ON p.sku = c.sku
 WHERE p.sold_at IS NOT NULL AND c.cost > 0`;

const invoiceTarget = (r) => ({
  type: 'invoice', id: String(r.id), vendor: r.vendor || '', label: `Invoice ${r.invoice_number || r.id}`,
  date: r.day, total: c2(r.total), applied: c2(r.applied), left: c2(r.total - r.applied), paidOn: r.paid
});
const unitTarget = (r) => ({
  type: 'unit', id: r.sku, vendor: r.vendor || '', label: [r.make, r.model].filter(Boolean).join(' ') || r.sku,
  ref: r.sold_ref || '', date: r.day, total: c2(r.total), applied: c2(r.applied), left: c2(r.total - r.applied), paidOn: r.paid
});

/** One payment, what it is already applied to, and everything it could be applied to (same supplier first). */
export async function paymentDetail(expenseId) {
  const id = Number(expenseId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('Which payment?');
  const payment = (await supplierPayments()).find((p) => p.id === id);
  if (!payment) throw new Error('That line is not filed as a supplier payment.');
  const [inv, units, links] = await Promise.all([
    query(INVOICE_SQL),
    query(UNIT_SQL),
    query(`SELECT a.id, a.amount, a.purchase_invoice_id, a.consignment_sku, p.vendor, p.invoice_number
             FROM supplier_payment_applications a LEFT JOIN purchase_invoices p ON p.id = a.purchase_invoice_id
            WHERE a.expense_id = $1 ORDER BY a.id`, [id])
  ]);
  const want = key(payment.supplier);
  const same = (t) => (want && key(t.vendor) && (key(t.vendor).startsWith(want) || want.startsWith(key(t.vendor))) ? 0 : 1);
  const targets = [...inv.rows.map(invoiceTarget), ...units.rows.map(unitTarget)]
    .filter((t) => t.left > 0.004)
    .map((t) => ({ ...t, sameSupplier: same(t) === 0 }))
    .sort((a, b) => same(a) - same(b) || String(a.date).localeCompare(String(b.date)) || a.label.localeCompare(b.label));
  const applications = links.rows.map((r) => ({
    id: r.id, amount: c2(r.amount),
    label: r.consignment_sku ? `Unit ${r.consignment_sku}` : `${r.vendor || ''} invoice ${r.invoice_number || r.purchase_invoice_id}`.trim()
  }));
  return { payment, applications, targets };
}

async function readTarget(c, type, id) {
  if (type === 'invoice') {
    const { rows } = await c.query(`${INVOICE_SQL} WHERE p.id = $1`, [Number(id)]);
    return rows[0] ? invoiceTarget(rows[0]) : null;
  }
  const { rows } = await c.query(`${UNIT_SQL} AND c.sku = $1`, [String(id)]);
  return rows[0] ? unitTarget(rows[0]) : null;
}

// The latest bank date among the links decides when the thing was paid off.
async function markPaid(c, type, id) {
  const col = type === 'invoice' ? 'purchase_invoice_id' : 'consignment_sku';
  const val = type === 'invoice' ? Number(id) : String(id);
  const { rows } = await c.query(
    `SELECT to_char(MAX(e.incurred_on),'YYYY-MM-DD') AS day, SUM(a.amount) AS total
       FROM supplier_payment_applications a JOIN expenses e ON e.id = a.expense_id WHERE a.${col} = $1`, [val]);
  if (type === 'invoice') await c.query('UPDATE purchase_invoices SET paid_at = $2::date WHERE id = $1', [val, rows[0].day]);
  else await c.query('UPDATE consignment_units SET paid_on = $2::date, paid_amount = $3 WHERE sku = $1', [val, rows[0].day, c2(rows[0].total)]);
}

export async function applyPayment({ expenseId, picks, by = '' } = {}) {
  await ensureApplySchema();
  const id = Number(expenseId);
  const list = (Array.isArray(picks) ? picks : [])
    .map((p) => ({ type: p?.type === 'unit' ? 'unit' : 'invoice', id: String(p?.id || '').trim(), amount: c2(p?.amount) }))
    .filter((p) => p.id);
  if (!list.length) throw new Error('Tick what this payment was for.');
  if (list.some((p) => !(p.amount > 0))) throw new Error('Every ticked line needs an amount.');
  return withTransaction(async (c) => {
    const { rows } = await c.query(
      `SELECT category, amount + COALESCE(tax,0) AS gross FROM expenses WHERE id = $1 FOR UPDATE`, [id]);
    if (!rows[0] || !isSupplierPayment(rows[0].category)) throw new Error('That line is not filed as a supplier payment.');
    const used = await c.query('SELECT COALESCE(SUM(amount),0) AS s FROM supplier_payment_applications WHERE expense_id = $1', [id]);
    let left = c2(rows[0].gross - used.rows[0].s);
    let settled = 0;
    for (const p of list) {
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`spa:${p.type}:${p.id}`]);
      const t = await readTarget(c, p.type, p.id);
      if (!t) throw new Error(p.type === 'unit' ? `${p.id} is not a sold consigned unit.` : 'That supplier invoice is gone.');
      if (p.amount > t.left + 0.004) throw new Error(`${t.label} only has $${t.left.toFixed(2)} left to pay.`);
      if (p.amount > left + 0.004) throw new Error('That is more than this payment has left.');
      await c.query(
        `INSERT INTO supplier_payment_applications (expense_id, purchase_invoice_id, consignment_sku, amount, created_by)
         VALUES ($1,$2,$3,$4,$5)`,
        [id, p.type === 'invoice' ? Number(p.id) : null, p.type === 'unit' ? p.id : null, p.amount, by || null]);
      left = c2(left - p.amount);
      if (c2(t.left - p.amount) <= 0.004) { await markPaid(c, p.type, p.id); settled++; }
    }
    return { applied: list.length, settled, left };
  });
}

// Taking a link off reopens the thing only if the links were what had paid it off.
async function removeLink(c, link) {
  const type = link.consignment_sku ? 'unit' : 'invoice';
  const id = link.consignment_sku || link.purchase_invoice_id;
  const before = await readTarget(c, type, id);
  await c.query('DELETE FROM supplier_payment_applications WHERE id = $1', [link.id]);
  if (before && before.left <= 0.004) {
    if (type === 'invoice') await c.query('UPDATE purchase_invoices SET paid_at = NULL WHERE id = $1', [Number(id)]);
    else await c.query('UPDATE consignment_units SET paid_on = NULL, paid_amount = NULL WHERE sku = $1', [id]);
  }
}

export async function unapplyPayment(applicationId) {
  await ensureApplySchema();
  return withTransaction(async (c) => {
    const { rows } = await c.query('SELECT * FROM supplier_payment_applications WHERE id = $1', [Number(applicationId)]);
    if (!rows[0]) throw new Error('That is already removed.');
    await removeLink(c, rows[0]);
    return { removed: 1 };
  });
}

/** A bank line that stops being a supplier payment (undone, refiled, deleted, retracted) lets go of what it paid. */
export async function releaseOrphans() {
  if (!hasDb()) return { removed: 0 };
  await ensureApplySchema();
  return withTransaction(async (c) => {
    const { rows } = await c.query(
      `SELECT a.* FROM supplier_payment_applications a LEFT JOIN expenses e ON e.id = a.expense_id
        WHERE e.id IS NULL OR COALESCE(e.category,'') !~* '^\\s*supplier payment' ORDER BY a.id`);
    for (const link of rows) await removeLink(c, link);
    return { removed: rows.length };
  });
}
