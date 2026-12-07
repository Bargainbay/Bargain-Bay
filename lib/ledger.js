// A real general ledger, derived rather than typed.
//
// THE IDEA: nobody here is going to key journal entries. But every document the
// app already holds implies its own double entry — an invoice is Dr receivable /
// Cr sales / Cr HST, a payment is Dr bank / Cr receivable, a stock invoice is Dr
// inventory / Dr HST recoverable / Cr bank. So the journal is COMPUTED from the
// source records on every read. Nothing to keep in sync, nothing to post, and
// the ledger can never drift from the documents it describes.
//
// Add opening balances as at a chosen date and that becomes a trial balance and
// a balance sheet.
//
// WHAT IT ASSUMES, and this is the honest limit: that an EXPENSE was paid from
// the bank on its date. Supplier invoices are the exception and are tracked
// properly — bought on credit, settled later, with accounts payable in between,
// because most of this shop's stock is bought on terms and pretending otherwise
// would both understate cash and hide a real liability.
//
// The consequence is specific and checkable: the BANK figure is derived from
// documents, not observed. Once the TD feed is live, the gap between it and the
// real balance measures what the documents are missing — cash spent without a
// receipt, an unrecorded draw. `bankDrift` exists for exactly that comparison.
import { query, hasDb } from './db';
import { reader } from './partial';
import { round2, HST_RATE } from './constants';
import { getSetting, setSetting } from './settings';
import { consignedSkus, consignmentPayments } from './consignment';
import { isMoneyOnly, isTaxPayment, isHstRemittance } from './supplier-payments';
import { VENDOR_REFUND_REASON } from './marketplace-rules';

const TZ = "AT TIME ZONE 'America/Toronto'";
const LT = (col) => `(${col} ${TZ})`;
const n = (v) => Number(v || 0);

const SALE = (t = 'o') => `(
  ${t}.status IN ('confirmed','ready','out_for_delivery','delivered')
  OR (${t}.status = 'pending_payment'
      AND EXISTS (SELECT 1 FROM invoices bi
                   WHERE bi.order_id = ${t}.id AND bi.status IN ('open','partial')))
)`;

// A deliberately small chart. Every account here is one this system can actually
// populate from its own records — an account nobody can post to is a line of
// zeros that makes a statement look more complete than it is.
//
// `type` drives which statement a balance lands on and which way round it reads:
// asset and expense accounts are debit-normal, the rest credit-normal.
export const ACCOUNTS = {
  1000: { name: 'Bank — TD', type: 'asset', opening: true },
  1100: { name: 'Accounts receivable', type: 'asset', derived: true },
  1200: { name: 'Inventory', type: 'asset', opening: true },
  1300: { name: 'HST recoverable (ITCs)', type: 'asset', derived: true },
  2000: { name: 'HST collected', type: 'liability', derived: true },
  2100: { name: 'Accounts payable (suppliers)', type: 'liability', opening: true, derived: true },
  // Stock we hold and did not buy. The obligation starts when the unit SELLS —
  // that is the arrangement — so it can never be an opening balance of ours and
  // it never touches Inventory (1200), which was never debited for it.
  2150: { name: 'Owed to consignment vendors', type: 'liability', derived: true },
  // What we hold FOR marketplace sellers. A seller is the seller of record, so their item prices and
  // the HST on them are never our sales: they are credited here when the invoice is raised and drawn
  // down by our commission and fees (4300/4310), by refunds of their sales, and by what we pay them.
  // Like 2150 it can never be an opening balance.
  2160: { name: 'Owed to marketplace vendors', type: 'liability', derived: true },
  // Store credit we have issued and the customer has not yet spent. Starts the day a cancelled order's
  // deposit (less the restocking fee) is turned into a credit, and is drawn down when it pays an invoice.
  // Invariant: 2170 == the sum of every store_credit_entries row. Never an opening balance.
  2170: { name: 'Owed to customers (store credit)', type: 'liability', derived: true },
  // Income tax instalments paid to the CRA and income tax owed. A payment DEBITS it, so a negative balance is a prepayment.
  2300: { name: 'Income tax (instalments paid / owed)', type: 'liability', derived: true },
  2200: { name: 'Loans & other liabilities', type: 'liability', opening: true, manualOnly: true },
  3000: { name: "Owner's equity (opening)", type: 'equity', opening: true },
  4000: { name: 'Sales', type: 'income', derived: true },
  4200: { name: 'Other income (restocking fees)', type: 'income', derived: true },
  4300: { name: 'Marketplace commission', type: 'income', derived: true },
  4310: { name: 'Marketplace fees (delivery service, insurance)', type: 'income', derived: true },
  // What we recover from (or give back to) a seller outside a sale: charge-backs and adjustments. Net, so a
  // goodwill credit to a seller reduces it. Never cash: these only move what we owe them.
  4320: { name: 'Marketplace charge-backs & adjustments', type: 'income', derived: true },
  5000: { name: 'Cost of goods sold', type: 'expense', derived: true },
  6000: { name: 'Operating expenses', type: 'expense', derived: true },
  6100: { name: 'Advertising', type: 'expense', derived: true },
  6200: { name: 'Wages & subcontractors', type: 'expense', derived: true }
};

export const DEBIT_NORMAL = new Set(['asset', 'expense']);

// ---- opening balances ------------------------------------------------------
// The conversion entry: what the business was worth on the day it started
// keeping books here. Stored as one settings blob — it is a handful of numbers
// entered once, not a table anyone queries.
export async function getOpeningBalances() {
  const v = await getSetting('opening_balances', null);
  const asOf = /^\d{4}-\d{2}-\d{2}$/.test(String(v?.asOf || '')) ? v.asOf : null;
  const accounts = {};
  for (const code of Object.keys(ACCOUNTS)) accounts[code] = round2(n(v?.accounts?.[code]));
  return { asOf, accounts, set: !!asOf };
}

export async function setOpeningBalances({ asOf, accounts } = {}) {
  const d = String(asOf || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error('Give the date the balances are as at, like 2026-09-01.');
  const clean = {};
  for (const code of Object.keys(ACCOUNTS)) clean[code] = round2(n(accounts?.[code]));
  await setSetting('opening_balances', { asOf: d, accounts: clean });
  return { asOf: d, accounts: clean };
}

// Equity is the balancing figure, not something anyone should be asked to know.
// Assets − liabilities, at the opening date. Reported separately so a number
// that looks wrong is visible rather than buried inside the total.
export function derivedOpeningEquity(accounts) {
  let assets = 0, liabilities = 0;
  for (const [code, a] of Object.entries(ACCOUNTS)) {
    if (!a.opening || code === '3000') continue;
    const v = round2(n(accounts?.[code]));
    if (a.type === 'asset') assets += v;
    if (a.type === 'liability') liabilities += v;
  }
  return round2(assets - liabilities);
}

// ---- the journal -----------------------------------------------------------
// Every entry is written as a balanced pair, so the trial balance balances by
// construction rather than by luck. If it ever doesn't, the bug is here.
function entry(date, memo, ref, lines) {
  return { date, memo, ref, lines };
}

// Everything that happened between two dates, as journal entries.
// `read` is a lib/partial reader. Passing one in is how trialBalance finds out
// that a section of the journal is MISSING rather than empty — see lib/partial
// for why the trial balance itself cannot tell the difference.
export async function journal(from, to, read = reader('ledger')) {
  if (!hasDb()) return [];
  const out = [];
  const range = `>= $1 AND %COL% < $2`;

  // Sellers' part of each invoice in the window, by invoice number. Read on its OWN so a missing
  // marketplace table can never take the invoices themselves out of the ledger.
  const sellerPart = new Map();
  for (const r of await read('marketplace sellers\' part of invoices',
    `SELECT i.number, SUM(vo.item_cents + vo.lane_c_delivery_cents) / 100.0 AS part, SUM(vo.hst_cents) / 100.0 AS hst
       FROM invoices i JOIN vendor_orders vo ON vo.order_id = i.order_id
      WHERE i.status <> 'void' AND ${LT('i.created_at')} >= $1 AND ${LT('i.created_at')} < $2
      GROUP BY i.number`, [from, to])) {
    sellerPart.set(r.number, { part: n(r.part), hst: n(r.hst) });
  }

  // 1. A sale, on the day it was made: the customer owes us, we've earned the
  //    goods value, and we're holding the CRA's tax.
  for (const r of await read('invoices raised',
    `SELECT i.number, ${LT('i.created_at')}::date AS d, i.subtotal, i.hst, i.total
       FROM invoices i
      WHERE i.status <> 'void' AND ${LT('i.created_at')} >= $1 AND ${LT('i.created_at')} < $2
      ORDER BY i.created_at, i.id`, [from, to])) {
    const sub = round2(n(r.subtotal)), hst = round2(n(r.hst)), tot = round2(n(r.total));
    if (!tot) continue;
    // A seller's part of the sale (their items, the delivery share a self-shipping seller keeps, and
    // the HST on those) is not ours: it is owed to them. Carved out into 2160 so Sales and HST collected
    // describe only what is ours.
    const v = sellerPart.get(r.number);
    const vpart = v ? Math.min(sub, round2(v.part)) : 0;
    const vhst = v ? Math.min(hst, round2(v.hst)) : 0;
    out.push(entry(r.d, `Invoice ${r.number}`, r.number, [
      { code: '1100', debit: tot, credit: 0 },
      { code: '4000', debit: 0, credit: round2(sub - vpart) },
      ...(hst - vhst > 0.004 ? [{ code: '2000', debit: 0, credit: round2(hst - vhst) }] : []),
      ...(vpart + vhst > 0.004 ? [{ code: '2160', debit: 0, credit: round2(vpart + vhst) }] : [])
    ]));
  }

  // 2. Money arriving against those invoices.
  for (const r of await read('payments received',
    `SELECT i.number, ${LT('p.paid_at')}::date AS d, p.amount, p.method
       FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id
      WHERE ${LT('p.paid_at')} >= $1 AND ${LT('p.paid_at')} < $2
      ORDER BY p.paid_at, p.id`, [from, to])) {
    const amt = round2(n(r.amount));
    if (!amt) continue;
    // Store credit spent is not money arriving: it settles the receivable by drawing down what we owe the customer.
    const viaCredit = String(r.method || '') === 'Store credit';
    out.push(entry(r.d, viaCredit ? `Store credit applied to ${r.number}` : `Payment on ${r.number}`, r.number, [
      { code: viaCredit ? '2170' : '1000', debit: amt, credit: 0 },
      { code: '1100', debit: 0, credit: amt }
    ]));
  }

  // 3. Refunds: money back out, the sale and its tax reversed. A restocking fee
  //    kept is income we earned for the trouble, so it lands separately.
  for (const r of await read('refunds',
    `SELECT i.number, ${LT('r.created_at')}::date AS d, r.amount, r.restocking_fee, r.reason, i.subtotal AS inv_subtotal, i.total AS inv_total,
            COALESCE(to_jsonb(r)->>'to_credit', 'false') = 'true' AS to_credit
       FROM invoice_refunds r JOIN invoices i ON i.id = r.invoice_id
      WHERE ${LT('r.created_at')} >= $1 AND ${LT('r.created_at')} < $2
      ORDER BY r.created_at, r.id`, [from, to])) {
    const amt = round2(n(r.amount));
    const fee = round2(n(r.restocking_fee));
    if (!amt && !fee) continue;
    // A refund of a SELLER's sale never touches Sales or HST collected — those were never credited with
    // it. It draws down what we owe sellers and the money leaves the bank.
    if (String(r.reason || '') === VENDOR_REFUND_REASON) {
      if (amt) out.push(entry(r.d, `Refund of a seller's sale on ${r.number}`, r.number, [
        { code: '2160', debit: amt, credit: 0 },
        { code: '1000', debit: 0, credit: amt }
      ]));
      continue;
    }
    // Split the refund the way THE INVOICE was split, not at a flat 13%: a sale recorded with no HST must not
    // reverse tax that was never collected. Falls back to 13% when the invoice has no usable totals.
    const invTotal = n(r.inv_total), invSub = n(r.inv_subtotal);
    const base = round2(invTotal > 0.005 && invSub > 0 && invSub <= invTotal + 0.005 ? amt * invSub / invTotal : amt / (1 + HST_RATE));
    const tax = round2(amt - base);
    const lines = [
      { code: '4000', debit: base, credit: 0 },
      ...(tax ? [{ code: '2000', debit: tax, credit: 0 }] : []),
      { code: r.to_credit ? '2170' : '1000', debit: 0, credit: amt }
    ];
    if (amt) out.push(entry(r.d, r.to_credit ? `Refund to store credit on ${r.number}` : `Refund on ${r.number}`, r.number, lines));
    if (fee) {
      // The refund above reverses only what went BACK to the customer, so the fee we kept never left Sales (or
      // the HST on it). It used to be credited to 4200 again against a receivable nobody pays, counting it twice.
      // All that is left to do is relabel its pre-tax part from Sales to Other income.
      const feeBase = round2(invTotal > 0.005 && invSub > 0 && invSub <= invTotal + 0.005 ? fee * invSub / invTotal : fee / (1 + HST_RATE));
      if (feeBase) out.push(entry(r.d, `Restocking fee kept on ${r.number}`, r.number, [
        { code: '4000', debit: feeBase, credit: 0 },
        { code: '4200', debit: 0, credit: feeBase }
      ]));
    }
  }

  // 4. Cost of goods, on the day the unit sold. This is what moves value out of
  //    inventory and into the P&L; without it inventory only ever grows.
  //
  //    A CONSIGNED unit is the exception and it is not a rounding detail: its
  //    cost was never debited into Inventory, because we never bought it. Credit
  //    1200 for one and inventory drifts negative by that cost while the money
  //    we now owe its vendor appears nowhere at all. So it credits 2150 instead
  //    — the liability starts on the day the unit sells, which is the deal.
  //
  //    Read per LINE and split in JS rather than joining `consignment_units`:
  //    `safe()` swallows a failed query, so a join against a table that doesn't
  //    exist yet would silently delete COGS from the whole ledger. An unreadable
  //    consignment table degrades to "nothing is consigned", which is what it was
  //    before this existed.
  const consigned = await consignedSkus();
  const cogsByOrder = new Map(); // order_number -> { d, own, cons }
  for (const r of await read('cost of goods sold',
    `SELECT ${LT('o.created_at')}::date AS d, o.order_number, oi.sku,
            COALESCE(oi.cost, p.cost, 0) AS cost
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       LEFT JOIN products p ON p.sku = oi.sku
      WHERE ${SALE('o')} AND COALESCE(oi.kind,'unit') = 'unit' AND oi.vendor_id IS NULL
        AND ${LT('o.created_at')} >= $1 AND ${LT('o.created_at')} < $2
      ORDER BY 1`, [from, to])) {
    const c = n(r.cost);
    if (!c) continue;
    const key = `${r.d}|${r.order_number || ''}`;
    if (!cogsByOrder.has(key)) cogsByOrder.set(key, { d: r.d, number: r.order_number, own: 0, cons: 0 });
    const acc = cogsByOrder.get(key);
    if (consigned.has(r.sku)) acc.cons += c; else acc.own += c;
  }
  for (const acc of cogsByOrder.values()) {
    const own = round2(acc.own), cons = round2(acc.cons);
    if (own) {
      out.push(entry(acc.d, `Cost of goods — ${acc.number || 'sale'}`, acc.number, [
        { code: '5000', debit: own, credit: 0 },
        { code: '1200', debit: 0, credit: own }
      ]));
    }
    if (cons) {
      out.push(entry(acc.d, `Cost of goods (consignment) — ${acc.number || 'sale'}`, acc.number, [
        { code: '5000', debit: cons, credit: 0 },
        { code: '2150', debit: 0, credit: cons }
      ]));
    }
  }

  // 5. Stock bought: value into inventory, the tax recoverable, and the money
  //    OWED — not spent. Most of this shop's supplier invoices sit unpaid for a
  //    while, so booking them straight against the bank would both understate
  //    cash and hide a real liability.
  for (const r of await read('stock purchase invoices',
    `SELECT invoice_date AS d, vendor, invoice_number, subtotal, tax, total, paid_at
       FROM purchase_invoices
      WHERE invoice_date >= $1 AND invoice_date < $2
      ORDER BY invoice_date, id`, [from, to])) {
    const sub = round2(n(r.subtotal)), tax = round2(n(r.tax));
    const tot = round2(n(r.total)) || round2(sub + tax);
    if (!tot) continue;
    const who = `${r.vendor || 'supplier'} ${r.invoice_number || ''}`.trim();
    out.push(entry(r.d, `Stock — ${who}`, r.invoice_number, [
      { code: '1200', debit: sub || round2(tot - tax), credit: 0 },
      ...(tax ? [{ code: '1300', debit: tax, credit: 0 }] : []),
      { code: '2100', debit: 0, credit: tot }
    ]));
  }

  // 5b. Settling one of those. Dated to when it was PAID, which is the whole
  //     point of tracking it separately — the liability and the cash leave on
  //     different days, often in different months.
  for (const r of await read('supplier payments',
    `SELECT paid_at AS d, vendor, invoice_number, subtotal, tax, total
       FROM purchase_invoices
      WHERE paid_at IS NOT NULL AND paid_at >= $1 AND paid_at < $2
      ORDER BY paid_at, id`, [from, to])) {
    const tot = round2(n(r.total)) || round2(n(r.subtotal) + n(r.tax));
    if (!tot) continue;
    out.push(entry(r.d, `Paid supplier — ${r.vendor || ''} ${r.invoice_number || ''}`.trim(), r.invoice_number, [
      { code: '2100', debit: tot, credit: 0 },
      { code: '1000', debit: 0, credit: tot }
    ]));
  }

  // 5c. Settling a consignment vendor. Same shape as 5b and for the same reason:
  //     the obligation arose on the day the unit sold, the cash leaves whenever
  //     we actually pay them, and those are routinely different months.
  for (const r of await consignmentPayments(from, to)) {
    const amt = round2(n(r.amount));
    if (!amt) continue;
    out.push(entry(r.paidOn, `Paid consignment vendor — ${r.vendor || r.sku}`, r.sku, [
      { code: '2150', debit: amt, credit: 0 },
      { code: '1000', debit: 0, credit: amt }
    ]));
  }

  // 5d. Marketplace: a seller's sale settles when it is delivered. Our commission, our delivery-service
  //     fee and the insurance premium come OFF what we owe them and become our income; the HST on our
  //     fees is ours to remit. (Their own HST and item price were credited to 2160 with the invoice.)
  //     The four after-the-sale kinds are journalled in 5g below, each with a decision about cash.

  for (const r of await read('marketplace settlements',
    `SELECT ${LT('l.at')}::date AS d, l.order_ref,
            COALESCE(-SUM(l.amount_cents) FILTER (WHERE l.kind = 'commission'), 0) / 100.0 AS commission,
            COALESCE(-SUM(l.amount_cents) FILTER (WHERE l.kind IN ('delivery_service_fee','insurance')), 0) / 100.0 AS fees,
            COALESCE(-SUM(l.amount_cents) FILTER (WHERE l.kind = 'hst_on_fees'), 0) / 100.0 AS hst
       FROM vendor_ledger l
      WHERE l.kind IN ('commission','delivery_service_fee','insurance','hst_on_fees')
        AND ${LT('l.at')} >= $1 AND ${LT('l.at')} < $2
      GROUP BY 1, 2 ORDER BY 1`, [from, to])) {
    const commission = round2(n(r.commission)), fees = round2(n(r.fees)), tax = round2(n(r.hst));
    const total = round2(commission + fees + tax);
    if (!total) continue;
    out.push(entry(r.d, `Marketplace commission & fees — ${r.order_ref || 'sale'}`, r.order_ref, [
      { code: '2160', debit: total, credit: 0 },
      ...(commission ? [{ code: '4300', debit: 0, credit: commission }] : []),
      ...(fees ? [{ code: '4310', debit: 0, credit: fees }] : []),
      ...(tax ? [{ code: '2000', debit: 0, credit: tax }] : [])
    ]));
  }


  // 5e. A seller who cancelled after we were paid: the lines are refunded to the customer (5c above), but the
  //     delivery share a self-shipping seller would have kept stays charged to the customer and is now OURS.
  for (const r of await read('marketplace cancelled delivery shares',
    `SELECT ${LT('vo.cancelled_at')}::date AS d, vo.order_number, vo.lane_c_delivery_cents / 100.0 AS share
       FROM vendor_orders vo
      WHERE vo.status = 'cancelled' AND vo.confirmed_at IS NOT NULL AND vo.lane_c_delivery_cents > 0
        AND ${LT('vo.cancelled_at')} >= $1 AND ${LT('vo.cancelled_at')} < $2
      ORDER BY vo.cancelled_at, vo.id`, [from, to])) {
    const share = round2(n(r.share));
    const tax = round2(share * HST_RATE);
    if (!share) continue;
    out.push(entry(r.d, `Delivery share kept after a seller cancelled — ${r.order_number}`, r.order_number, [
      { code: '2160', debit: round2(share + tax), credit: 0 },
      { code: '4000', debit: 0, credit: share },
      ...(tax ? [{ code: '2000', debit: 0, credit: tax }] : [])
    ]));
  }

  // 5f. Paying a seller: the obligation arose with the sale, the cash leaves when the transfer goes.
  for (const r of await read('marketplace payouts',
    `SELECT ${LT('p.paid_at')}::date AS d, p.id, p.amount_cents / 100.0 AS amount, COALESCE(v.trade_name, v.legal_name) AS vendor
       FROM vendor_payouts p JOIN vendors v ON v.id = p.vendor_id
      WHERE p.status = 'paid' AND ${LT('p.paid_at')} >= $1 AND ${LT('p.paid_at')} < $2
      ORDER BY p.paid_at, p.id`, [from, to])) {
    const amt = round2(n(r.amount));
    if (!amt) continue;
    out.push(entry(r.d, `Paid marketplace seller — ${r.vendor}`, `payout-${r.id}`, [
      { code: '2160', debit: amt, credit: 0 },
      { code: '1000', debit: 0, credit: amt }
    ]));
  }

  // 5g. After the sale: money that comes off (or is given back to) a seller. For each kind the question is
  //     whether CASH moved, because that decides the other side of the entry:
  //
  //     refund / guarantee_claim — we paid a CUSTOMER out of our bank on the seller's behalf (an e-transfer
  //       the day the admin records it). Dr 2160 (we owe the seller less) / Cr 1000 (bank). Same shape as
  //       paying a seller, with a customer on the other end. EXCEPT a refund recorded with ref
  //       'booked-elsewhere': that customer refund went through the invoice refund path (section 3), which
  //       already debited 2160 and credited the bank; journalling it again would take the money out twice.
  //     chargeback — a cost of ours that is the seller's (a repair we paid for, a bad-packing claim). No cash
  //       moves between us and the seller: it only reduces what we owe them, so Dr 2160 / Cr 4320 (income:
  //       we are recovering a cost). The cost itself was booked wherever it was paid (expenses), once.
  //     adjustment — a correcting entry between us and the seller, either direction, with a written reason.
  //       Negative (we owe less): Dr 2160 / Cr 4320. Positive (we owe more, e.g. a charge reversed): Cr 2160 /
  //       Dr 4320. Never cash.
  //
  //     HST: these amounts are GROSS (what the customer was refunded, what the seller is charged). Whose
  //     HST that is stays with the seller, the seller of record; we do not split it here.
  //     The reserve draw (warranty_release) is not journalled: it only moves money between the two parts of
  //     what we already owe the seller, and 2160 is the sum of both.
  for (const r of await read('marketplace deductions',
    `SELECT l.id, ${LT('l.at')}::date AS d, l.kind, l.order_ref, l.ref, l.memo, l.amount_cents / 100.0 AS amount,
            COALESCE(v.trade_name, v.legal_name) AS vendor
       FROM vendor_ledger l JOIN vendors v ON v.id = l.vendor_id
      WHERE l.kind IN ('refund','guarantee_claim','chargeback','adjustment')
        AND ${LT('l.at')} >= $1 AND ${LT('l.at')} < $2
      ORDER BY l.at, l.id`, [from, to])) {
    const amt = round2(n(r.amount));                         // negative = comes off the seller
    if (!amt) continue;
    const abs = Math.abs(amt);
    const what = `${r.kind.replace('_', ' ')} — ${r.vendor}${r.order_ref ? ` (${r.order_ref})` : ''}`;
    if (r.kind === 'refund' || r.kind === 'guarantee_claim') {
      if (r.ref === 'booked-elsewhere') continue;
      out.push(entry(r.d, `Marketplace ${what}`, `ml-${r.id}`, [
        { code: '2160', debit: abs, credit: 0 },
        { code: '1000', debit: 0, credit: abs }
      ]));
    } else if (amt < 0) {
      out.push(entry(r.d, `Marketplace ${what}`, `ml-${r.id}`, [
        { code: '2160', debit: abs, credit: 0 },
        { code: '4320', debit: 0, credit: abs }
      ]));
    } else {
      out.push(entry(r.d, `Marketplace ${what}`, `ml-${r.id}`, [
        { code: '4320', debit: abs, credit: 0 },
        { code: '2160', debit: 0, credit: abs }
      ]));
    }
  }

  // 6. Operating expenses. Wages go to their own account — an accountant looks
  //    for them there, and payroll is the line most often asked about.
  for (const r of await read('operating expenses',
    `SELECT incurred_on AS d, vendor, category, amount, tax
       FROM expenses
      WHERE incurred_on >= $1 AND incurred_on < $2
      ORDER BY incurred_on, id`, [from, to])) {
    // Money that only moved, and is already booked elsewhere or was never ours: a supplier payment is booked by
    // "Mark paid" (5b and 5c above), a refund by the invoice, a receipt payback by the receipt, and passed-on money
    // came in without being booked. Booking the bank line as well would count it twice or call it a cost.
    // Money paid to the CRA settles a liability; it is never an expense.
    if (isTaxPayment(r.category)) {
      const paid = round2(n(r.amount) + n(r.tax));
      if (paid) out.push(entry(r.d, `${r.vendor || r.category}`, null, [
        { code: isHstRemittance(r.category) ? '2000' : '2300', debit: paid, credit: 0 },
        { code: '1000', debit: 0, credit: paid }
      ]));
      continue;
    }
    if (isMoneyOnly(r.category)) continue;
    const amt = round2(n(r.amount)), tax = round2(n(r.tax));
    const tot = round2(amt + tax);
    if (!tot) continue;
    // Not everything leaving the bank is a cost. A loan repayment pays down a
    // liability and an owner draw reduces equity; booking either as an expense
    // understates profit by the whole amount, and both look identical to an
    // ordinary withdrawal in a bank feed.
    const cat = String(r.category || '');
    const code = /loan|repayment/i.test(cat) ? '2200'
      : /owner|draw/i.test(cat) ? '3000'
      : /wage|payroll|subcontract/i.test(cat) ? '6200'
      : '6000';
    out.push(entry(r.d, `${r.vendor || r.category || 'Expense'}`, null, [
      { code, debit: amt, credit: 0 },
      ...(tax ? [{ code: '1300', debit: tax, credit: 0 }] : []),
      { code: '1000', debit: 0, credit: tot }
    ]));
  }

  // 7. Ad spend — its own account because ROAS is looked at separately.
  for (const r of await read('ad spend',
    `SELECT spent_on AS d, channel, amount, tax FROM ad_spend
      WHERE spent_on >= $1 AND spent_on < $2 ORDER BY spent_on, id`, [from, to])) {
    const amt = round2(n(r.amount)), tax = round2(n(r.tax));
    const tot = round2(amt + tax);
    if (!tot) continue;
    out.push(entry(r.d, `Ads — ${r.channel || 'spend'}`, null, [
      { code: '6100', debit: amt, credit: 0 },
      ...(tax ? [{ code: '1300', debit: tax, credit: 0 }] : []),
      { code: '1000', debit: 0, credit: tot }
    ]));
  }

  out.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return out;
}

// ---- trial balance ---------------------------------------------------------
// Opening balances plus every entry since. Debits must equal credits; the page
// says so out loud, because a trial balance that doesn't is the only real
// evidence that something upstream is broken.
export async function trialBalance(asAt = null) {
  if (!hasDb()) return null;
  const opening = await getOpeningBalances();
  if (!opening.set) return { needsOpening: true, opening };

  const to = asAt || new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
  // One reader for the whole run, so `problems` below describes THIS trial
  // balance. Without it a dropped section is invisible: journal() emits
  // balanced pairs, so losing a whole query loses both sides and debits still
  // equal credits. See lib/partial.
  const read = reader('ledger');
  const entries = await journal(opening.asOf, to, read);

  const bal = {};
  for (const code of Object.keys(ACCOUNTS)) bal[code] = 0;

  // The conversion entry itself, with equity as the balancing side.
  for (const [code, a] of Object.entries(ACCOUNTS)) {
    if (!a.opening || code === '3000') continue;
    const v = opening.accounts[code] || 0;
    bal[code] += a.type === 'asset' ? v : -v;
  }
  bal['3000'] -= derivedOpeningEquity(opening.accounts);

  // Signed: debit positive, credit negative. One convention, applied once.
  for (const e of entries) {
    for (const l of e.lines) {
      if (bal[l.code] === undefined) bal[l.code] = 0;
      bal[l.code] += round2(n(l.debit) - n(l.credit));
    }
  }

  const rows = Object.entries(ACCOUNTS).map(([code, a]) => {
    const signed = round2(bal[code] || 0);
    return {
      code, name: a.name, type: a.type,
      debit: signed > 0 ? signed : 0,
      credit: signed < 0 ? round2(-signed) : 0,
      // How it reads on a statement: debit-normal accounts positive when debit.
      balance: DEBIT_NORMAL.has(a.type) ? signed : round2(-signed)
    };
  });

  const debits = round2(rows.reduce((a, r) => a + r.debit, 0));
  const credits = round2(rows.reduce((a, r) => a + r.credit, 0));

  return {
    needsOpening: false,
    opening,
    // INCOMPLETE means a section of the journal could not be read. The figures
    // are wrong by an unknown amount and `outOfBalance` will still say 0.00.
    incomplete: read.incomplete,
    problems: read.problems,
    from: opening.asOf,
    to,
    rows,
    debits,
    credits,
    // Should be zero. Rounding could in principle leave a cent; anything larger
    // is a real defect in the derivation above.
    outOfBalance: round2(debits - credits),
    entryCount: entries.length
  };
}

// The balance sheet, from the same numbers.
export async function balanceSheet(asAt = null) {
  const tb = await trialBalance(asAt);
  if (!tb || tb.needsOpening) return tb;
  const pick = (type) => tb.rows.filter((r) => r.type === type && Math.abs(r.balance) > 0.005);

  const assets = pick('asset');
  const liabilities = pick('liability');
  const equityRows = pick('equity');
  const totalAssets = round2(assets.reduce((a, r) => a + r.balance, 0));
  const totalLiabilities = round2(liabilities.reduce((a, r) => a + r.balance, 0));
  const openingEquity = round2(equityRows.reduce((a, r) => a + r.balance, 0));

  // Profit since the opening date is equity too — it just hasn't been closed out
  // to the equity account, because nothing here closes a year.
  const income = round2(tb.rows.filter((r) => r.type === 'income').reduce((a, r) => a + r.balance, 0));
  const expenses = round2(tb.rows.filter((r) => r.type === 'expense').reduce((a, r) => a + r.balance, 0));
  const earnings = round2(income - expenses);

  return {
    ...tb,
    assets, liabilities,
    totalAssets, totalLiabilities,
    openingEquity, earnings,
    totalEquity: round2(openingEquity + earnings),
    // Assets = liabilities + equity. Reported, not assumed.
    check: round2(totalAssets - (totalLiabilities + openingEquity + earnings))
  };
}

// What the ledger thinks is in the bank, for comparing against the real TD
// balance once the feed is live. The gap is the measure of what the documents
// are missing — unrecorded cash, a purchase bought on terms, an owner draw.
export async function bankDrift(actualBalance) {
  const tb = await trialBalance();
  if (!tb || tb.needsOpening) return null;
  const derived = tb.rows.find((r) => r.code === '1000')?.balance ?? 0;
  const actual = round2(n(actualBalance));
  return { derived: round2(derived), actual, gap: round2(actual - derived) };
}
