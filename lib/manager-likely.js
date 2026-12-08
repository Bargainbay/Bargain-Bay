// "Peter" almost always means the Peter there is business with. The owner,
// 2026-12-08: have some common sense, don't ask which one. Narrow by what is
// live on the records, and ask only when that still leaves more than one.
import { query } from './db';

const low = (v) => String(v || '').trim().toLowerCase();
const money = (n) => `$${Number(n).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// `people` is [{ name, email? }]. Returns { index, why } or null.
export async function likeliest(people) {
  if (people.length < 2) return null;
  const names = people.map((p) => low(p.name));
  const mails = people.map((p) => low(p.email));
  const mine = `(lower(btrim(coalesce(x.name,''))) = ANY($1) OR (coalesce(x.email,'') <> '' AND lower(x.email) = ANY($2)))`;
  const [inv, ord] = await Promise.all([
    query(`SELECT x.number, x.name, x.email, x.total - paid.amt AS balance, paid.amt AS paid
             FROM invoices x
             CROSS JOIN LATERAL (SELECT COALESCE(SUM(p.amount),0) AS amt FROM invoice_payments p WHERE p.invoice_id = x.id) paid
            WHERE x.status IN ('open','partial') AND ${mine}`, [names, mails]),
    query(`SELECT x.order_number, x.name, x.email FROM orders x
            WHERE x.status IN ('pending_payment','confirmed','ready','out_for_delivery') AND ${mine}`, [names, mails])
  ]);
  // An email settles whose record it is; the name only when there is none to go on.
  const owner = (r) => {
    const byMail = low(r.email) ? mails.indexOf(low(r.email)) : -1;
    if (byMail >= 0) return byMail;
    return names.filter((n) => n === low(r.name)).length === 1 ? names.indexOf(low(r.name)) : -1;
  };
  const tiers = [
    [inv.rows.filter((r) => Number(r.balance) > 0.005 && Number(r.paid) <= 0.005), (r) => `the only one with an unpaid invoice (${r.number}, ${money(r.balance)}, nothing paid)`],
    [inv.rows.filter((r) => Number(r.balance) > 0.005), (r) => `the only one who still owes (${money(r.balance)} on ${r.number})`],
    [ord.rows, (r) => `the only one with an open order (${r.order_number})`]
  ];
  let left = people.map((_, i) => i);
  for (const [rows, why] of tiers) {
    const hits = new Map();
    for (const r of rows) { const i = owner(r); if (left.includes(i) && !hits.has(i)) hits.set(i, r); }
    if (hits.size === 1) { const [index, row] = [...hits][0]; return { index, why: why(row) }; }
    if (hits.size > 1) left = [...hits.keys()];
  }
  return null;
}
