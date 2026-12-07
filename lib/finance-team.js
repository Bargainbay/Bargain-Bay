// The finance team's two doors into the app. The team itself lives in
// ~/Claude/finance-team on the owner's Mac.
//
//   financePack()      read only: the figures the team works from. All the
//                      arithmetic is done here, in code, not by a model.
//   saveFinanceBrief() the team's report. Jarvis (the Manager) reads it to the
//                      owner and nobody else.
//
// Nothing here posts, pays, sorts or edits anything in the books.
import { query, hasDb } from './db';
import { getSetting, setSetting } from './settings';
import { torontoToday, round2 } from './constants';
import { financialDashboard, revenueDashboard, hstRemittance, SALE } from './analytics';
import { unpaidPurchaseInvoices, listUnreviewedExpenses } from './finance';
import { consignmentOwed } from './consignment';
import { depositSummary } from './deposit-match';
import { bankrollSummary } from './bankroll';
import { getOpeningBalances } from './ledger';
import { monthlyPnl } from './monthly-pnl';

const n = (v) => Number(v) || 0;
const sum = (list, key) => round2(list.reduce((a, r) => a + n(r[key]), 0));

export async function financePack() {
  if (!hasDb()) return null;
  const notRead = [];
  // Each part fails alone and is NAMED: a missing section must never read as zero.
  const part = async (label, fn) => {
    try { return await fn(); } catch (e) { console.error(`finance pack: ${label}`, e?.message || e); notRead.push(label); return null; }
  };
  const today = torontoToday();
  const month = today.slice(0, 7);
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 2, 1)).toISOString().slice(0, 7);

  const figures = async (period) => {
    const f = await financialDashboard(period);
    return { kpis: f.kpis, receivables: f.aging, collections: f.collections, expensesByCategory: f.expensesByCategory, leftOut: f.leftOut };
  };
  const selling = async (period) => {
    const s = await revenueDashboard(period);
    // No customer names or emails leave: the team does not need them.
    return { kpis: s.kpis, deals: s.deals, funnel: s.funnel, pipeline: s.pipeline, byCategory: s.byCategory, topModels: s.topModels };
  };

  // One at a time: the database pool is small.
  const thisMonth = await part('this month', () => figures('month'));
  const lastMonth = await part('last month', () => figures('last_month'));
  const salesThis = await part('sales this month', () => selling('month'));
  const salesLast = await part('sales last month', () => selling('last_month'));
  const weeksThis = await part('monthly P&L', () => monthlyPnl(month));
  const weeksLast = await part('last monthly P&L', () => monthlyPnl(last));
  const hst = await part('HST', async () => {
    const h = await hstRemittance('month');
    return { quarters: h.quarters, yearToDate: h.yearToDate, coverage: h.coverage };
  });
  const bank = await part('bank and cash', async () => {
    const b = await bankrollSummary();
    return { total: b.total, bankKnown: b.bankKnown, cashKnown: b.cashKnown };
  });

  // By company, from the invoices themselves.
  const byBrand = await part('sales by company', async () => (await query(
    `SELECT COALESCE(brand,'bargain_bay') AS company,
            COALESCE(SUM(subtotal) FILTER (WHERE to_char(created_at AT TIME ZONE 'America/Toronto','YYYY-MM') = $1),0)::float AS invoiced_this_month,
            COALESCE(SUM(subtotal) FILTER (WHERE to_char(created_at AT TIME ZONE 'America/Toronto','YYYY-MM') = $2),0)::float AS invoiced_last_month,
            COALESCE(SUM(total - COALESCE((SELECT SUM(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id),0))
                     FILTER (WHERE status IN ('open','partial')),0)::float AS owed_now
       FROM invoices i WHERE status <> 'void' GROUP BY 1 ORDER BY 1`, [month, last])).rows);

  const missingCost = await part('units sold with no cost', async () => (await query(
    `SELECT count(*)::int AS units, COALESCE(sum(oi.price),0)::float AS sold_for
       FROM order_items oi JOIN orders o ON o.id = oi.order_id LEFT JOIN products p ON p.sku = oi.sku
      WHERE ${SALE('o')} AND oi.vendor_id IS NULL AND oi.sku IS NOT NULL AND COALESCE(oi.cost, p.cost) IS NULL
        AND to_char(o.created_at AT TIME ZONE 'America/Toronto','YYYY-MM') IN ($1,$2)`, [month, last])).rows[0]);

  const suppliers = await part('supplier invoices', async () => {
    const list = await unpaidPurchaseInvoices();
    return { count: list.length, total: sum(list, 'total'), invoices: list.slice(0, 60) };
  });
  const consignment = await part('consignment', async () => {
    const list = await consignmentOwed();
    const vendors = {};
    for (const r of list) {
      const v = (vendors[r.vendor || 'Not named'] ||= { units: 0, owed: 0 });
      v.units += 1; v.owed = round2(v.owed + n(r.cost));
    }
    return { count: list.length, total: sum(list, 'cost'), vendors };
  });
  const unsorted = await part('unsorted bank lines', async () => (await query(
    `SELECT count(*)::int AS lines, COALESCE(SUM(-amount),0)::float AS total, min(activity_date)::text AS oldest
       FROM bank_activity WHERE amount < 0 AND pending = false`)).rows[0]);
  const deposits = await part('incoming transfers', async () => {
    const rows = (await depositSummary()).filter((r) => r.status === 'new');
    return { unmatched: rows.reduce((a, r) => a + r.n, 0), total: round2(rows.reduce((a, r) => a + r.cents, 0) / 100) };
  });
  const hstToConfirm = await part('HST to confirm', async () => {
    const list = await listUnreviewedExpenses(5000);
    return { rows: list.length, total: sum(list, 'amount') };
  });
  const books = await part('opening balances', async () => {
    const o = await getOpeningBalances();
    return { openingBalancesSet: o.set, asOf: o.asOf };
  });

  return {
    today, month, lastMonth: last,
    thisMonth, lastMonthFigures: lastMonth, sales: { thisMonth: salesThis, lastMonth: salesLast },
    weeks: { thisMonth: weeksThis, lastMonth: weeksLast }, byCompany: byBrand, hst, bank,
    open: { suppliers, consignment, unsorted, deposits, hstToConfirm, missingCost }, books, notRead
  };
}

// ── The team's report ──────────────────────────────────────────────────────
const KEY = 'manager_finance_brief';
const cut = (v, len) => String(v ?? '').trim().slice(0, len);

export async function saveFinanceBrief({ headline, text, actions = [], covers = null, by = 'finance team' } = {}) {
  const h = cut(headline, 240);
  const t = cut(text, 12000);
  if (!h || t.length < 100) return { error: 'The report needs a headline and a body.' };
  const list = (Array.isArray(actions) ? actions : []).map((a) => cut(a, 300)).filter(Boolean).slice(0, 5);
  await setSetting(KEY, { at: new Date().toISOString(), headline: h, text: t, actions: list, covers: covers ? cut(covers, 80) : null, by: cut(by, 60) });
  return { ok: true, actions: list.length };
}

export async function financeBrief() {
  const s = await getSetting(KEY, null).catch(() => null);
  if (!s?.text) return null;
  return { ...s, hoursOld: Math.round((Date.now() - Date.parse(s.at)) / 3600_000) };
}

// For the owner's morning email. A report older than a day and a half is named as old, never passed off as today's.
export function financeBriefHtml(b) {
  if (!b) return '';
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const old = b.hoursOld > 36 ? ` <span style="color:#b00020">(${Math.round(b.hoursOld / 24)} days old)</span>` : '';
  return `<h3 style="margin:18px 0 4px">Finance team${old}</h3><p><b>${esc(b.headline)}</b></p>`
    + (b.actions.length ? `<ol>${b.actions.map((a) => `<li>${esc(a)}</li>`).join('')}</ol>` : '')
    + `<div style="white-space:pre-wrap;color:#333">${esc(b.text)}</div>`;
}
