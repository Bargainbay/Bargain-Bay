// Were the owners' dividends paid out of profit, or out of the business's cash? And where did every dollar go.
// Pure: the report email and the tests use the same arithmetic.
import { CORPORATE_TAX } from './monthly-pnl-math';
import { isTaxPayment, isSupplierPayment } from './supplier-payments';

const r2 = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
const add = (list, f) => r2(list.reduce((a, x) => a + (Number(f(x)) || 0), 0));

export const isDraw = (c) => /^\s*owner draw/i.test(String(c || ''));
const ownerName = (c) => String(c).replace(/^\s*owner draw[\s-]*/i, '').trim() || 'Not named';

// Every money-out line lands in exactly ONE group, so the groups add to the total.
export const OUT_GROUPS = [
  ['running', 'Running costs'], ['wages', 'Wages and contractors'], ['stock', 'Suppliers (stock)'], ['draws', 'Owner dividends'],
  ['loan', 'Loan repayment'], ['cra', 'Paid to the CRA (HST, tax)'], ['refunds', 'Refunds to customers'],
  ['paybacks', 'Receipt paybacks'], ['passed', 'Passed on (not ours)'], ['unsorted', 'Not sorted yet']
];
export function outGroup(category) {
  const c = String(category || '').trim().toLowerCase();
  if (isDraw(c)) return 'draws';
  if (c.startsWith('loan repayment')) return 'loan';
  if (isSupplierPayment(c)) return 'stock';
  if (isTaxPayment(c)) return 'cra';
  if (c.startsWith('refund (already off sales)')) return 'refunds';
  if (c.startsWith('receipt payback')) return 'paybacks';
  if (c.startsWith('passed on')) return 'passed';
  if (/wage|payroll|subcontract|contractor|commission/.test(c)) return 'wages';
  return 'running';
}

/** lines: [{ category, amount, source }]. Somebody's own pocket moved no company money, so it is not cash out. */
export function cashFlow({ customers = 0, otherIn = [], lines = [], unsorted = 0 }) {
  const paid = lines.filter((l) => l.source !== 'personal');
  const out = OUT_GROUPS.map(([key, label]) => ({
    key, label, amount: key === 'unsorted' ? r2(unsorted) : add(paid.filter((l) => outGroup(l.category) === key), (l) => l.amount)
  })).filter((g) => g.amount);
  const inn = [{ label: 'Received from customers', amount: r2(customers) }, ...otherIn.filter((x) => Number(x.amount))];
  const totalIn = add(inn, (x) => x.amount), totalOut = add(out, (x) => x.amount);
  return { in: inn, out, totalIn, totalOut, change: r2(totalIn - totalOut) };
}

/**
 * Dividends come out of what is left AFTER corporate tax and the loan principal. Anything taken beyond that came
 * out of cash the business already had (or owes to somebody: suppliers, the CRA).
 */
export function ownerTake({ profit, lines = [], taxRate = CORPORATE_TAX }) {
  const owners = {};
  for (const l of lines.filter((x) => isDraw(x.category))) owners[ownerName(l.category)] = r2((owners[ownerName(l.category)] || 0) + Number(l.amount));
  const draws = add(Object.values(owners), (v) => v);
  const loan = add(lines.filter((l) => outGroup(l.category) === 'loan'), (l) => l.amount);
  const tax = profit > 0 ? r2(profit * taxRate) : 0;
  const available = r2(Math.max(0, profit - tax - loan));
  const fromProfit = r2(Math.min(draws, available));
  return { profit: r2(profit), tax, loan, available, owners, draws, fromProfit, fromCash: r2(draws - fromProfit), left: r2(profit - tax - loan - draws) };
}

const STEPS = ['productRevenue', 'cogs', 'deliveryIn', 'deliveryTotal', 'labourTotal', 'otherTotal', 'otherIncome', 'wagesPaid', 'clocked'];

/** One statement from one or more monthlyPnl().total columns, with wages counted when EARNED (the clock). */
export function statement(totals) {
  const s = Object.fromEntries(STEPS.map((k) => [k, add(totals, (t) => t[k])]));
  const labour = r2(s.labourTotal - s.wagesPaid + s.clocked);
  const gross = r2(s.productRevenue - s.cogs);
  const profit1 = r2(gross + s.deliveryIn - s.deliveryTotal);
  const profit2 = r2(profit1 - labour);
  return {
    productRevenue: s.productRevenue, cogs: s.cogs, gross, deliveryIn: s.deliveryIn, deliveryCosts: s.deliveryTotal, profit1,
    labour, profit2, other: s.otherTotal, otherIncome: s.otherIncome, profit3: r2(profit2 - s.otherTotal + s.otherIncome), wagesPaid: s.wagesPaid
  };
}
