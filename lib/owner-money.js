// The part of every money report that answers "did the owners take profit, or are we eating our cash?":
// the profit by the books (bills really paid, wages when earned), the dividends set against it, every dollar in
// and out of the report's own period, and what is owed today. Cost-bearing: only ever mailed to the office.
import { query, hasDb } from './db';
import { torontoToday, round2 } from './constants';
import { monthlyPnl } from './monthly-pnl';
import { shiftMonth, CORPORATE_TAX } from './monthly-pnl-math';
import { statement, ownerTake, cashFlow } from './owner-money-math';
import { unpaidPurchaseInvoices, ensureFinanceSchema } from './finance';
import { consignmentOwed } from './consignment';
import { bankrollSummary } from './bankroll';
import { ensureBankActivitySchema } from './bank-activity';
import { hstRemittance } from './analytics';
import { payBalances } from './pay-ledger';
import { storeCreditOutstanding } from './store-credit';

const n = (v) => Number(v) || 0;

const spent = async (from, to) => (await query(
  `SELECT category, amount + COALESCE(tax,0) AS paid, source FROM expenses
    WHERE recurring_id IS NULL AND incurred_on BETWEEN $1::date AND $2::date`, [from, to]))
  .rows.map((r) => ({ category: r.category, amount: n(r.paid), source: r.source }));

async function flows(from, to) {
  const customers = n((await query(
    `SELECT COALESCE(SUM(amount),0) AS v FROM invoice_payments
      WHERE lower(method) <> 'store credit' AND (paid_at AT TIME ZONE 'America/Toronto')::date BETWEEN $1::date AND $2::date`, [from, to])).rows[0].v);
  // Money in that no invoice records. Bank lines labelled as sales are the customer payments above, so not added again.
  const otherIn = (await query(
    `SELECT income_category AS label, SUM(amount) AS v FROM bank_activity
      WHERE amount > 0 AND pending = false AND activity_date BETWEEN $1::date AND $2::date
        AND income_category IN ('Scrap or other sale','Refund or credit received','Loan or owner money in')
      GROUP BY 1 ORDER BY 1`, [from, to])).rows.map((r) => ({ label: r.label, amount: n(r.v) }));
  const unsorted = n((await query(
    `SELECT COALESCE(SUM(-amount),0) AS v FROM bank_activity
      WHERE amount < 0 AND pending = false AND activity_date BETWEEN $1::date AND $2::date`, [from, to])).rows[0].v);
  return cashFlow({ customers, otherIn, lines: await spent(from, to), unsorted });
}

// What is owed, today. Each part fails alone and is shown as unreadable, never as zero.
async function standing(today) {
  const part = async (fn) => { try { return await fn(); } catch (e) { console.error('owner money: standing', e?.message || e); return null; } };
  const sum = (list, k) => round2(list.reduce((a, r) => a + n(r[k]), 0));
  return {
    cash: await part(async () => { const b = await bankrollSummary(); return b && b.bankKnown ? b.total : null; }),
    customers: await part(async () => n((await query(
      `SELECT COALESCE(SUM(total - COALESCE((SELECT SUM(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id),0)),0) AS v
         FROM invoices i WHERE status IN ('open','partial')`)).rows[0].v)),
    suppliers: await part(async () => sum(await unpaidPurchaseInvoices(), 'total')),
    consignment: await part(async () => sum(await consignmentOwed(), 'cost')),
    wages: await part(async () => sum((await payBalances()).people.filter((x) => x.balance > 0), 'balance')),
    credit: await part(async () => storeCreditOutstanding()),
    hst: await part(async () => {
      const h = await hstRemittance('month');
      const q = h.quarters[Math.ceil(Number(today.slice(5, 7)) / 3) - 1];
      return q ? { amount: q.net, label: `${q.label} ${h.year}`, checked: h.coverage?.pct ?? null } : null;
    })
  };
}

/** `kind` monthly/quarterly judges that period; shorter reports judge the month so far. */
export async function ownerMoney({ kind, from, to }) {
  if (!hasDb()) return null;
  await ensureFinanceSchema();
  await ensureBankActivitySchema();
  const long = kind === 'monthly' || kind === 'quarterly';
  const first = long ? from.slice(0, 7) : to.slice(0, 7);
  const months = [];
  for (let m = first; m <= to.slice(0, 7); m = shiftMonth(m, 1)) months.push(m);
  const pnls = [];
  for (const m of months) pnls.push(await monthlyPnl(m));
  const books = statement(pnls.map((p) => p.total));
  const take = ownerTake({ profit: books.profit3, lines: await spent(`${first}-01`, to) });
  return {
    long, months, books, take, taxRate: CORPORATE_TAX,
    cash: await flows(from, to),
    standing: await standing(torontoToday()),
    notes: [...new Set(pnls.flatMap((p) => p.notes.map((x) => x.text)))]
  };
}
