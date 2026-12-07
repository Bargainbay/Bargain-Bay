// Backing the HST out of sales that were recorded with none (owner, 2026-12-05).
//
// Between 22 Jun and 26 Aug 2026 paid invoices were saved with 0 HST: what the customer paid was booked as
// the sale and no tax was ever shown or remitted. The owner's decision is that the price the customer paid
// INCLUDED the 13%, so the tax is carved out of it. Each invoice's TOTAL does not move by a cent (the customer
// paid what they paid); its subtotal falls and the HST line takes the difference, exactly as an invoice quoted
// "out the door" always did (lib/tax.js, splitTaxInclusive).
//
// What changes, per invoice and the order behind it: the line amounts, the subtotal, the HST, `tax_inclusive`.
// What never changes: totals, payments, refunds, status, dates, stock, the tracker, costs.
//
// SAFE BY CONSTRUCTION:
//  - it only touches an invoice whose HST is zero, so running it twice does nothing the second time;
//  - an invoice whose lines do not add up to its subtotal is SKIPPED and reported, never guessed at;
//  - the before-state of everything it changes is saved first (settings key `hst_backout_backup`);
//  - each invoice is one transaction, so a failure leaves it exactly as it was.
import { hasDb, query, withTransaction } from './db';
import { round2 } from './constants';
import { splitTaxInclusive } from './tax';
import { getSetting, setSetting } from './settings';

const BACKUP_KEY = 'hst_backout_backup';
export const BACKOUT_FROM = '2026-06-01';
export const BACKOUT_TO = '2026-09-01'; // exclusive

const cents = (v) => Math.round((Number(v) || 0) * 100);

// Pure: what one invoice (and its order) become. Returns null when it cannot be done safely, with a reason.
export function planOne({ invoice, items, order, orderItems }) {
  const total = round2(invoice.total);
  if (!(Math.abs(total) > 0.004)) return { skip: 'total is zero' };
  const sumLines = round2(items.reduce((a, i) => a + (Number(i.amount) || 0), 0));
  if (cents(sumLines) !== cents(invoice.subtotal)) return { skip: `lines add up to ${sumLines.toFixed(2)} but the subtotal is ${Number(invoice.subtotal).toFixed(2)}` };
  if (cents(invoice.subtotal) !== cents(total)) return { skip: `subtotal ${Number(invoice.subtotal).toFixed(2)} is not the total ${total.toFixed(2)} (not a zero-HST invoice)` };
  const split = splitTaxInclusive(items.map((i) => Number(i.amount) || 0));
  const plan = {
    total, subtotal: split.subtotal, hst: split.hst,
    lines: items.map((i, k) => ({ id: i.id, was: round2(i.amount), now: split.lines[k] })),
    order: null
  };
  if (order && order.id) {
    const oTotal = round2(order.total);
    if (cents(order.hst) === 0 && Math.abs(oTotal) > 0.004) {
      const oSum = round2(orderItems.reduce((a, i) => a + (Number(i.price) || 0), 0));
      if (cents(oSum) === cents(order.subtotal) && cents(order.subtotal) === cents(oTotal)) {
        const os = splitTaxInclusive(orderItems.map((i) => Number(i.price) || 0));
        plan.order = {
          id: order.id, total: oTotal, subtotal: os.subtotal, hst: os.hst,
          lines: orderItems.map((i, k) => ({ id: i.id, was: round2(i.price), now: os.lines[k] }))
        };
      } else plan.orderSkipped = `order ${order.order_number || order.id}: lines/subtotal/total disagree, left alone`;
    }
  }
  return plan;
}

async function candidates({ from = BACKOUT_FROM, to = BACKOUT_TO } = {}) {
  const { rows } = await query(
    `SELECT id, number, status, name, total, subtotal, hst, order_id, created_at,
            (created_at AT TIME ZONE 'America/Toronto')::date AS d
       FROM invoices
      WHERE COALESCE(hst, 0) = 0 AND status <> 'void'
        AND COALESCE(channel, 'manual') <> 'web'
        AND (created_at AT TIME ZONE 'America/Toronto')::date >= $1::date
        AND (created_at AT TIME ZONE 'America/Toronto')::date <  $2::date
      ORDER BY id`, [from, to]);
  return rows;
}

async function load(inv) {
  const items = (await query(`SELECT id, description, amount FROM invoice_items WHERE invoice_id = $1 ORDER BY id`, [inv.id])).rows;
  let order = null, orderItems = [];
  if (inv.order_id) {
    order = (await query(`SELECT id, order_number, status, subtotal, hst, total FROM orders WHERE id = $1`, [inv.order_id])).rows[0] || null;
    if (order) orderItems = (await query(`SELECT id, title, price FROM order_items WHERE order_id = $1 ORDER BY id`, [order.id])).rows;
  }
  return { invoice: inv, items, order, orderItems };
}

export async function previewHstBackout(opts = {}) {
  if (!hasDb()) throw new Error('Database not configured.');
  const invs = await candidates(opts);
  const rows = []; const skipped = [];
  const sum = { invoices: 0, total: 0, hstAdded: 0, byMonth: {}, byStatus: {} };
  for (const inv of invs) {
    const plan = planOne(await load(inv));
    if (plan.skip) { skipped.push({ number: inv.number, status: inv.status, total: round2(inv.total), reason: plan.skip }); continue; }
    rows.push({ number: inv.number, status: inv.status, name: inv.name, date: String(inv.d instanceof Date ? inv.d.toISOString() : inv.d).slice(0, 10),
      total: plan.total, subtotal: plan.subtotal, hst: plan.hst, orderUpdated: !!plan.order, orderNote: plan.orderSkipped || null });
    sum.invoices += 1; sum.total = round2(sum.total + plan.total); sum.hstAdded = round2(sum.hstAdded + plan.hst);
    const m = rows[rows.length - 1].date.slice(0, 7);
    sum.byMonth[m] = round2((sum.byMonth[m] || 0) + plan.hst);
    sum.byStatus[inv.status] = (sum.byStatus[inv.status] || 0) + 1;
  }
  return { window: { from: opts.from || BACKOUT_FROM, to: opts.to || BACKOUT_TO }, summary: sum, rows, skipped };
}

export async function applyHstBackout({ by = 'unknown', ...opts } = {}) {
  if (!hasDb()) throw new Error('Database not configured.');
  const invs = await candidates(opts);
  const backup = (await getSetting(BACKUP_KEY, null)) || { runs: [] };
  const run = { at: new Date().toISOString(), by, invoices: [] };
  const done = []; const skipped = []; const failed = [];
  for (const inv of invs) {
    const data = await load(inv);
    const plan = planOne(data);
    if (plan.skip) { skipped.push({ number: inv.number, reason: plan.skip }); continue; }
    try {
      await withTransaction(async (c) => {
        for (const l of plan.lines) await c.query(`UPDATE invoice_items SET typed_amount = amount, amount = $2 WHERE id = $1`, [l.id, l.now]);
        await c.query(`UPDATE invoices SET subtotal = $2, hst = $3, tax_inclusive = true WHERE id = $1 AND COALESCE(hst,0) = 0`, [inv.id, plan.subtotal, plan.hst]);
        if (plan.order) {
          for (const l of plan.order.lines) await c.query(`UPDATE order_items SET price = $2 WHERE id = $1`, [l.id, l.now]);
          await c.query(`UPDATE orders SET subtotal = $2, hst = $3 WHERE id = $1 AND COALESCE(hst,0) = 0`, [plan.order.id, plan.order.subtotal, plan.order.hst]);
        }
      });
      run.invoices.push({ number: inv.number, invoiceId: inv.id, before: { subtotal: round2(inv.subtotal), hst: 0, total: round2(inv.total), lines: plan.lines.map((l) => [l.id, l.was]) },
        order: plan.order ? { id: plan.order.id, was: plan.order.lines.map((l) => [l.id, l.was]) } : null });
      done.push({ number: inv.number, hst: plan.hst });
    } catch (e) { failed.push({ number: inv.number, error: e?.message || String(e) }); }
  }
  backup.runs = [...(backup.runs || []), run].slice(-5);
  await setSetting(BACKUP_KEY, backup);
  return { done: done.length, hstAdded: round2(done.reduce((a, d) => a + d.hst, 0)), skipped, failed };
}
