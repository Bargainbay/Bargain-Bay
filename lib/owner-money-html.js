// Draws the owner-money figures into the report email. Pure.
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
export const fmt = (v) => {
  const x = Number(v || 0);
  const t = Math.abs(x).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return x < 0 ? `($${t})` : `$${t}`;
};
const monthName = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' });

const table = (rows) => `<table style="border-collapse:collapse;font-size:13px;margin:0 0 6px">${rows.map(([l, v, bold]) =>
  `<tr style="${bold ? 'font-weight:bold;background:#f4f4f4' : ''}"><td style="padding:4px 24px 4px 8px;border-bottom:1px solid #ddd">${esc(l)}</td><td style="padding:4px 8px;border-bottom:1px solid #ddd;text-align:right${Number(v) < 0 ? ';color:#b3261e' : ''}">${typeof v === 'number' ? fmt(v) : esc(v)}</td></tr>`).join('')}</table>`;
const h = (t) => `<h3 style="margin:18px 0 6px">${esc(t)}</h3>`;
const note = (t) => `<p style="color:#666;font-size:12px;margin:0 0 8px">${esc(t)}</p>`;

/** The one sentence the owner reads first. */
export function verdict(take) {
  if (!take.draws) return 'No dividends were taken.';
  if (take.fromCash <= 0) return `Dividends of ${fmt(take.draws)} are covered by profit.`;
  if (!take.fromProfit) return `Dividends of ${fmt(take.draws)} all came out of cash: there was no profit to take them from.`;
  return `Of ${fmt(take.draws)} in dividends, ${fmt(take.fromProfit)} came from profit and ${fmt(take.fromCash)} came out of cash.`;
}

export const periodName = (o) => (o.months.length > 1 ? `${monthName(o.months[0])} to ${monthName(o.months.at(-1))}` : monthName(o.months[0]));

export function ownerHtml(o) {
  if (!o) return '';
  const { books: b, take: t, cash: c, standing: s } = o;
  const when = `${periodName(o)}${o.long ? '' : ' so far'}`;
  const statementRows = [
    ['Product sales (before HST)', b.productRevenue], ['Cost of the units sold', -b.cogs], ['Delivery income', b.deliveryIn],
    ['Delivery costs', -b.deliveryCosts], ['Profit 1 (product and delivery)', b.profit1, true], ['Labour (wages as earned)', -b.labour],
    ['Profit 2 (after labour)', b.profit2, true], ['All other expenses', -b.other], ['Scrap and other income', b.otherIncome],
    ['Profit 3 (net profit)', b.profit3, true]
  ];
  const takeRows = [
    ['Net profit', t.profit], [`Corporate tax set aside (${(o.taxRate * 100).toFixed(1)}%, accountant to confirm)`, -t.tax], ['Loan principal paid', -t.loan],
    ...Object.entries(t.owners).map(([who, v]) => [`Dividends, ${who}`, -v]),
    [t.left < 0 ? 'Eaten out of cash' : 'Kept in the business', t.left, true]
  ];
  const cashRows = [
    ...c.in.map((x) => [x.label, x.amount]), ['Money in', c.totalIn, true],
    ...c.out.map((x) => [x.label, -x.amount]), ['Money out', -c.totalOut, true],
    [c.change < 0 ? 'Cash went down by' : 'Cash went up by', c.change, true]
  ];
  const known = (v) => (v == null ? 'could not be read' : v);
  const standRows = [
    ['Bank and cash', known(s.cash)], ['Customers owe us', known(s.customers)], ['Unpaid supplier invoices', s.suppliers == null ? known(null) : -s.suppliers],
    ['Consigned units sold, not yet paid', s.consignment == null ? known(null) : -s.consignment],
    ['Wages owed (up to last week)', s.wages == null ? known(null) : -s.wages],
    ['Store credit customers hold', s.credit == null ? known(null) : -s.credit],
    [s.hst ? `HST for ${s.hst.label} (charged less credits${s.hst.checked != null && s.hst.checked < 80 ? `; at most, only ${s.hst.checked}% of spending has its tax checked` : ''})` : 'HST', s.hst ? -s.hst.amount : known(null)]
  ];
  return `${h(`Dividends: from profit or from cash? (${when})`)}
    <p style="font-size:16px;font-weight:bold;margin:0 0 8px;color:${t.fromCash > 0 ? '#b3261e' : '#1b6e3a'}">${esc(verdict(t))}</p>
    ${table(takeRows)}
    ${h(`Profit and loss by the books, ${when}`)}
    ${table(statementRows)}
    ${note(`Wages count when earned and rent by the day. Other costs are the bills really paid for ${o.long ? 'the period' : 'the month so far'}, so a bill not yet paid is not in it. ${fmt(b.wagesPaid)} of wages was paid out.`)}
    ${h('Money in and out, this report’s period')}
    ${table(cashRows)}
    ${h('What we hold and owe, today')}
    ${table(standRows)}
    ${o.notes.length ? `${h('Not yet complete')}<ul style="font-size:13px">${o.notes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}`;
}
