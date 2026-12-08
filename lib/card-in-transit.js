// Card money that has been TAKEN but has not reached the bank yet.
//
// A card payment is recorded on its invoice the moment it is taken; the processor deposits it in the bank a day or two later
// (several payments in one lump, less its fee). In between the money is real but in neither the bank figure nor the till, so the
// bankroll left it out. This works out what is still on its way.
//
//   payments  card payments from the last WINDOW_DAYS, oldest first
//   deposits  money-in bank lines that look like the processor paying out (name matches PROCESSOR_WORDS, or the line was
//             labelled "Card sales deposit" by a person), oldest first
//   matching  each deposit settles the OLDEST unsettled payments taken on or before its date, while their running total stays
//             within the deposit grossed up for the biggest fee we would expect (MAX_FEE). Whatever is left is in transit.
//
// ESTIMATE, and it says so: the processor's name is not known to this code, so a payout it does not recognise leaves its
// payments "in transit" until they are older than WINDOW_DAYS, at which point they are assumed deposited. Never shown as an
// exact figure. Pure functions here; the query lives in cardInTransit().
import { query, hasDb } from './db';

const c2 = (v) => Math.round(Number(v) * 100) / 100;
export const WINDOW_DAYS = 5;          // a card payment older than this is assumed to be in the bank already
export const MAX_FEE = 0.04;           // largest processor fee we expect (2.9% + 30c on a small sale stays under this)
export const PROCESSOR_WORDS = /clover|stripe|moneris|square|helcim|fiserv|first data|paymentech|global pay|tsys|elavon|merchant|card ?(sales|settle|dep)|pos ?dep|visa|mastercard|amex|interac ?online|\bmsp\b/i;

/** Does this bank line look like a card processor paying out? Pure. */
export function looksLikeCardDeposit(line) {
  if (Number(line.amount) <= 0) return false;
  if (/card sales deposit/i.test(line.income_category || '')) return true;
  return PROCESSOR_WORDS.test([line.name, line.description, line.counterparty, line.who_override].filter(Boolean).join(' '));
}

/**
 * payments: [{ id, date, amount, number? }]   deposits: [{ id, date, amount }]  (dates YYYY-MM-DD)
 * Returns { inTransit, amount, settled: [{depositId, paymentIds, gross, deposited}] }. Pure.
 */
export function matchCardDeposits(payments, deposits) {
  const open = payments.map((p) => ({ ...p })).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
  const settled = [];
  for (const dep of [...deposits].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id))) {
    const cap = c2(dep.amount / (1 - MAX_FEE)) + 0.5;
    let run = 0; const ids = [];
    for (const p of open) {
      if (p.date > dep.date || p.taken) continue;
      if (run + p.amount > cap) break;       // keep strict oldest-first: do not skip over an older payment
      run = c2(run + p.amount); ids.push(p.id); p.taken = true;
    }
    if (ids.length) settled.push({ depositId: dep.id, paymentIds: ids, gross: run, deposited: c2(dep.amount) });
  }
  const left = open.filter((p) => !p.taken);
  return { inTransit: left.map(({ taken, ...p }) => p), amount: c2(left.reduce((t, p) => t + p.amount, 0)), settled };
}

export async function cardInTransit() {
  const none = { amount: 0, inTransit: [], settled: [], known: false };
  if (!hasDb()) return none;
  try {
    const { methodBucket } = await import('./sales-money');
    const pays = (await query(
      `SELECT p.id, to_char((p.paid_at AT TIME ZONE 'America/Toronto')::date,'YYYY-MM-DD') AS d, p.amount, p.method, i.number
         FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id
        WHERE i.status <> 'void' AND (p.paid_at AT TIME ZONE 'America/Toronto')::date >= (now() AT TIME ZONE 'America/Toronto')::date - ${WINDOW_DAYS}
        ORDER BY p.paid_at, p.id`)).rows
      .filter((r) => methodBucket(r.method) === 'card')
      .map((r) => ({ id: r.id, date: r.d, amount: c2(Number(r.amount)), number: r.number }));
    if (!pays.length) return { ...none, known: true };
    const deps = (await query(
      `SELECT id, to_char(activity_date,'YYYY-MM-DD') AS d, amount, name, description, counterparty, who_override, income_category
         FROM bank_activity WHERE amount > 0 AND pending = false AND activity_date >= (now() AT TIME ZONE 'America/Toronto')::date - ${WINDOW_DAYS}`)
      .catch(() => ({ rows: [] }))).rows;
    const lines = deps.filter(looksLikeCardDeposit).map((r) => ({ id: r.id, date: r.d, amount: Number(r.amount) }));
    return { ...matchCardDeposits(pays, lines), known: true, deposits: lines.length };
  } catch (e) {
    console.error('cardInTransit failed', e?.message || e);
    return none;
  }
}
