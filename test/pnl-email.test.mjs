import { suite, test, assert, equal } from './_harness.mjs';
import { thisWeek, renderReport, netBeforeOverhead, dailyReportDecision, torontoMidnightIso, isPeriodEnd, periodRange, groupWeeks } from '../lib/pnl-email.js';

suite('lib/pnl-email — the daily and weekly P&L emails');

test('the weekly report is the Monday-to-Sunday week containing the send day', () => {
  equal(thisWeek('2026-10-25'), { from: '2026-10-19', to: '2026-10-25' }); // Sunday night
  equal(thisWeek('2026-10-26'), { from: '2026-10-26', to: '2026-11-01' });
});

test('net before overhead adds the overhead back', () => {
  equal(netBeforeOverhead({ net: 6548.33, overhead: 419.65 }), 6967.98);
});

test('the email shows both nets and names what to check', () => {
  const row = { day: '2026-10-23', productProfit: 100, deliveryIncome: 50, marketplaceIncome: 0, deliveryCost: 900, staffWages: 0, overhead: 60, net: -810 };
  const totals = { ...row, daysMade: 0, daysLost: 1 };
  const { subject, html } = renderReport({ kind: 'daily', result: { rows: [row], totals, warnings: ['2 stops have no charge'], from: row.day, to: row.day } });
  assert(subject.includes('lost'));
  assert(html.includes('($750.00)'));
  assert(html.includes('($810.00)'));
  assert(html.includes('2 stops have no charge'));
});

import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { profitReport } from '../lib/dispatch-money.js';

test('a service call or pickup counts only when it carries a charge, and is never flagged as unpriced', async () => {
  const { done } = await withTestDb();
  try {
    const ins = (type, charge) => query(`INSERT INTO jobs (type, status, address, job_date, charge_amount) VALUES ($1,'done','1 St','2026-10-26',$2)`, [type, charge]);
    await ins('delivery', 100);
    await ins('service_call', 80);   // external, charged: counts
    await ins('service_call', null); // in-house: $0
    await ins('pickup', null);
    const p = await profitReport({ from: '2026-10-26', to: '2026-10-26' });
    equal(p.buckets[0].revenue, 180);
    equal(p.totals.unpricedRevenue, 0);
  } finally { await done(); }
});

test('the daily report waits for everyone to clock out, then forces at 12:01am', () => {
  const D = (hour, minute, open, alreadySent = null) => dailyReportDecision({ now: { date: '2026-11-17', hour, minute }, open, alreadySent });
  equal(D(21, 15, 2).action, 'wait');
  equal(D(22, 0, 0), { action: 'send', reportDay: '2026-11-17', forced: false });
  equal(D(0, 0, 1).action, 'wait');
  equal(D(0, 1, 1), { action: 'send', reportDay: '2026-11-16', forced: true });
  equal(D(0, 15, 0, '2026-11-16').action, 'skip');
  equal(D(14, 0, 0).action, 'skip');
  equal(torontoMidnightIso('2026-11-18'), '2026-11-18T05:00:00.000Z');
  equal(torontoMidnightIso('2026-07-02'), '2026-07-02T04:00:00.000Z');
});

test('weekly, monthly and quarterly reports only go on the last day of their period', () => {
  equal(isPeriodEnd('weekly', '2026-11-22'), true);   // Sunday
  equal(isPeriodEnd('weekly', '2026-11-21'), false);
  equal(isPeriodEnd('monthly', '2026-02-28'), true);
  equal(isPeriodEnd('monthly', '2026-11-29'), false);
  equal(isPeriodEnd('quarterly', '2026-09-30'), true);
  equal(isPeriodEnd('quarterly', '2026-10-31'), false);
  equal(periodRange('monthly', '2026-11-30'), { from: '2026-11-01', to: '2026-11-30' });
  equal(periodRange('quarterly', '2026-12-31'), { from: '2026-10-01', to: '2026-12-31' });
  equal(dailyReportDecision({ now: { date: '2026-11-18', hour: 0, minute: 5 }, open: 1, alreadySent: null, kind: 'monthly' }).action, 'skip');
  equal(dailyReportDecision({ now: { date: '2026-12-01', hour: 0, minute: 5 }, open: 1, alreadySent: null, kind: 'monthly' }),
    { action: 'send', reportDay: '2026-11-30', forced: true });
});

test('a long report folds its days into Monday-to-Sunday weeks that add up', () => {
  const g = groupWeeks([{ day: '2026-11-02', net: 10 }, { day: '2026-11-08', net: 5 }, { day: '2026-11-09', net: 1 }]);
  equal(g.length, 2); equal(g[0].net, 15); equal(g[1].net, 1);
});

import { methodBucket, foldPayments } from '../lib/sales-money.js';
import { renderMoneyBlock } from '../lib/pnl-email.js';

test('payment methods fall into cash / e-transfer / card / other', () => {
  equal(methodBucket('Cash'), 'cash');
  equal(methodBucket('E-transfer'), 'etransfer');
  equal(methodBucket('Card (manual)'), 'card');
  equal(methodBucket('Stripe'), 'card');
  equal(methodBucket('Cheque'), 'other');
  equal(methodBucket('Store credit'), 'credit');
});

test('received folds by method and leaves store credit out of real money', () => {
  const r = foldPayments([{ method: 'Cash', amount: 100 }, { method: 'Card (manual)', amount: 250.5 }, { method: 'E-transfer', amount: 40 }, { method: 'Store credit', amount: 30 }]);
  equal(r.money, 390.5);
  equal(r.credit, 30);
});

test('the weekend report is Saturday + Sunday and goes out on Sunday only', () => {
  equal(periodRange('weekend', '2026-12-06'), { from: '2026-12-05', to: '2026-12-06' });
  assert(isPeriodEnd('weekend', '2026-12-06'));
  assert(!isPeriodEnd('weekend', '2026-12-05'));
});

test('the money block shows sales, each method, pending, gross and net', () => {
  const money = { sold: { count: 3, preTax: 1000, withTax: 1130 }, received: foldPayments([{ method: 'Card', amount: 500 }, { method: 'Cash', amount: 100 }]), pending: { amount: 530, count: 1 } };
  const html = renderMoneyBlock({ money: { ...money, collectedShare: 0.5 }, totals: { productProfit: 300, deliveryIncome: 100, marketplaceIncome: 0, cost: 150, net: 250 } });
  for (const t of ['$1,000.00', '$1,130.00', '$600.00', '$500.00', '$530.00', '$400.00', '$250.00', '$200.00', '$50.00', '50% paid']) assert(html.includes(t), t);
});

import { salesMoney } from '../lib/sales-money.js';

test('salesMoney reads sold, received by method, and pending from real invoices', async () => {
  const { done } = await withTestDb();
  try {
    const mk = async (num, total, status) => (await query(
      `INSERT INTO invoices (number, email, name, status, subtotal, hst, total, created_at) VALUES ($1,'a@b.ca','A',$2,$3,$4,$5,'2026-12-05 15:00:00-05') RETURNING id`,
      [num, status, total / 1.13, total - total / 1.13, total])).rows[0].id;
    const a = await mk('INV-T1', 1130, 'paid'), b = await mk('INV-T2', 565, 'partial');
    await query(`INSERT INTO invoice_payments (invoice_id, amount, method, paid_at) VALUES ($1,1130,'Card (manual)','2026-12-05 16:00:00-05'),($2,200,'Cash','2026-12-05 17:00:00-05')`, [a, b]);
    const m = await salesMoney({ from: '2026-12-05', to: '2026-12-06' });
    equal(m.sold.count, 2); equal(m.sold.withTax, 1695);
    equal(m.received.card, 1130); equal(m.received.cash, 200);
    equal(m.pending, { amount: 365, count: 1 });
  } finally { await done(); }
});

import { matchCardDeposits, looksLikeCardDeposit } from '../lib/card-in-transit.js';
import { collectedShare, profitViews } from '../lib/sales-money.js';

test('a card deposit settles the oldest payments it can cover and the rest stay on their way', () => {
  const pays = [{ id: 1, date: '2026-12-01', amount: 500 }, { id: 2, date: '2026-12-02', amount: 300 }, { id: 3, date: '2026-12-04', amount: 200 }];
  const r = matchCardDeposits(pays, [{ id: 9, date: '2026-12-03', amount: 780 }]); // 800 less 2.5% fee
  equal(r.settled[0].paymentIds, [1, 2]);
  equal(r.amount, 200);
  equal(matchCardDeposits(pays, []).amount, 1000);
});

test('a deposit never settles a payment taken after it, and an e-transfer is not a card deposit', () => {
  equal(matchCardDeposits([{ id: 1, date: '2026-12-05', amount: 100 }], [{ id: 9, date: '2026-12-03', amount: 97 }]).amount, 100);
  assert(looksLikeCardDeposit({ amount: 97, name: 'CLOVER DEPOSIT' }));
  assert(looksLikeCardDeposit({ amount: 97, name: 'x', income_category: 'Card sales deposit' }));
  assert(!looksLikeCardDeposit({ amount: 97, name: 'E-TRANSFER Bob' }));
  assert(!looksLikeCardDeposit({ amount: -97, name: 'CLOVER FEE' }));
});

test('profit on received scales gross by the paid share but charges costs in full', () => {
  equal(collectedShare(500, 1000), 0.5);
  equal(collectedShare(0, 0), 1);
  const v = profitViews({ gross: 400, cost: 150, share: 0.5 });
  equal(v.whole, { gross: 400, net: 250 });
  equal(v.received, { gross: 200, net: 50 });
});

import { lastPeriodEnd } from '../lib/pnl-email.js';

test('a test copy covers the last finished period', () => {
  equal(lastPeriodEnd('daily', '2026-12-07'), '2026-12-06');
  equal(lastPeriodEnd('weekend', '2026-12-07'), '2026-12-06');
});

import { endedRecently } from '../lib/pnl-email.js';

test('the card-not-in-the-bank note is only for a period that just ended', () => {
  assert(endedRecently('2026-12-06', '2026-12-07'));
  assert(!endedRecently('2026-11-30', '2026-12-07'));
});
