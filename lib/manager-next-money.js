// The Manager's money WORK: match bank lines, the accountant's month-end pack, HST two
// months ahead, the yearly look at recurring bills, what each delivery client really makes,
// and a draft payment plan for supplier bills.
//
// NOTHING HERE MOVES MONEY and nothing is booked by itself. `money_work` only reads.
// `money_act` is gated: one proposal a person has heard and said yes to, recorded through
// the same functions the screens use (confirmDeposit, sortItems, applyPayment, sortIncome),
// or an email to the owner and nobody else. No investment advice: only what the records say.
//
// lib/manager-auto-rules is meant to import JOBS_MN, so anything heavy is imported inside the
// function that needs it, and manager-auto / manager-auto-rules are never imported here.
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import { torontoToday, money as dollars, SERVICE_EMAIL, MAX_SHIFT_HOURS, LEDGER_START_DEFAULT } from './constants';
import { getSetting } from './settings';
import { hstDueDate, quarterBounds, projectQuarterNet, addDays, daysFrom } from './finance-insights-math';
import { SITE_URL } from './site';

const BY = 'manager@bargainbay.ca';
const MAX_ROWS = 8;
const HELD_DEFAULT = ['PS-INV117078']; // same list and setting as the supplier-bill alert
const n = (v) => Number(v) || 0;
const c2 = (v) => Math.round(n(v) * 100) / 100;
const money = (v) => (n(v) < 0 ? `-${dollars(-n(v))}` : dollars(n(v)));
const plural = (k, w, many = `${w}s`) => `${k} ${k === 1 ? w : many}`;
const fold = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const todayOf = (ctx) => torontoToday(ctx?.now || new Date());
const sum = (list, f) => c2(list.reduce((a, r) => a + n(f(r)), 0));
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const why = (e) => String(e?.message || e).slice(0, 150);

// One source that cannot be read is named, never "all fine".
async function attempt(notRead, label, fn, fallback = null) {
  try { return await fn(); } catch (e) {
    console.error(`manager-next-money: ${label}`, e?.message || e);
    notRead.push(`${label} (${why(e)})`);
    return fallback;
  }
}

// ── 24. Match the unsorted bank lines ───────────────────────────────────────
const sameVendor = (a, b) => {
  const x = fold(a), y = fold(b);
  if (x.length < 3 || y.length < 3) return false;
  const first = (s) => fold(String(s || '').trim().split(/\s+/)[0]);
  return x.includes(y) || y.includes(x) || (first(b).length >= 4 && x.includes(first(b))) || (first(a).length >= 4 && y.includes(first(a)));
};
const CARD_DEPOSIT = /moneris|clover|stripe|square|mrch\d|merchant dep|card deposit/i;
const RANK = { sure: 0, likely: 1, maybe: 2, none: 3 };

async function openSupplierBills() {
  const { ensureApplySchema } = await import('./payment-apply');
  await ensureApplySchema();
  const { rows } = await query(
    `SELECT p.id, p.vendor, p.invoice_number, to_char(p.invoice_date,'YYYY-MM-DD') AS day, (p.paid_at IS NOT NULL) AS marked,
            (COALESCE(NULLIF(p.total,0), COALESCE(p.subtotal,0) + COALESCE(p.tax,0))
              - COALESCE((SELECT SUM(a.amount) FROM supplier_payment_applications a WHERE a.purchase_invoice_id = p.id), 0))::float AS owing
       FROM purchase_invoices p`);
  return rows.filter((r) => r.owing > 0.004);
}

const billLabel = (b) => `${b.vendor || 'supplier'} ${b.invoice_number || `bill ${b.id}`}`;

// Bills a payment of this size, from this name, could be. A name that disagrees rules it out.
function billsFor(line, bills) {
  return bills.filter((b) => Math.abs(b.owing - line.amount) < 0.005
    && (!b.day || !line.date || line.date >= addDays(b.day, -3))
    && (!line.who || sameVendor(line.who, b.vendor)));
}

/** Every bank line still waiting, each with what it probably was. Reads only. */
export async function bankMatches() {
  const notRead = [];
  const out = [];
  const bills = await attempt(notRead, 'supplier bills', openSupplierBills, []);

  // Money out nobody has said anything about.
  const queue = await attempt(notRead, 'bank lines going out', async () => (await import('./sort-queue')).sortQueue());
  const { supplierCategoryFor } = await import('./sort-suggest');
  const billLine = (line, b, extra) => ({
    ref: b.invoice_number || `bill ${b.id}`, text: `pays ${billLabel(b)}${b.marked ? ' (already marked paid by hand)' : ''}`,
    billId: b.id, ...extra
  });
  const outLines = (queue?.cards || []).filter((c) => c.kind === 'bank')
    .flatMap((c) => c.items.map((it) => ({ line: it.key, date: it.date, amount: it.amount, who: it.who, tag: it.tag, suggest: c.suggest })));
  const unapplied = await attempt(notRead, 'supplier payments not tied to a bill', async () => (await (await import('./payment-apply')).supplierPayments())
    .filter((p) => p.applied < 0.005 && p.amount > 0)
    .map((p) => ({ line: `e${p.id}`, date: p.date, amount: p.amount, who: /e-?\s?(tfr|transfer)/i.test(p.who) ? '' : p.who, filed: p.supplier })), []);
  const paying = [...outLines, ...unapplied];
  const wanted = new Map(); // bill id -> how many lines could be it
  for (const l of paying) for (const b of billsFor(l, bills)) wanted.set(b.id, (wanted.get(b.id) || 0) + 1);

  for (const l of paying) {
    const hits = billsFor(l, bills);
    const filed = l.line.startsWith('e');
    const options = hits.slice(0, 3).map((b) => {
      const only = hits.length === 1 && wanted.get(b.id) === 1;
      const confidence = !only ? 'maybe' : l.who ? 'sure' : l.tag === 'SUPP' || filed ? 'likely' : 'maybe';
      const category = supplierCategoryFor(b.vendor, queue?.categories || []) || 'Supplier Payment - Other';
      return billLine(l, b, { confidence, kind: filed ? 'apply_bill' : 'file_and_apply', category });
    });
    if (!options.length && !filed && l.suggest?.category) {
      const used = /^used (\d+) of (\d+)/.exec(l.suggest.why || '');
      options.push({
        ref: l.suggest.category, text: `file as ${l.suggest.category} (${l.suggest.why})`, kind: 'file', category: l.suggest.category,
        confidence: used && Number(used[1]) >= 3 ? 'likely' : 'maybe'
      });
    }
    // A supplier payment with no bill of its size is not an unsorted line: nothing to propose.
    if (filed && !options.length) continue;
    out.push({ line: l.line, date: l.date, amount: l.amount, who: l.who || (l.tag ? `no name, tagged ${l.tag}` : 'no name'), direction: 'out', options });
  }

  // E-transfers in that are not yet matched to an order, an invoice or a recorded payment.
  const deposits = await attempt(notRead, 'incoming e-transfers', async () => (await import('./deposit-match')).depositQueue({ status: 'new', limit: 300 }), []);
  for (const d of deposits) {
    const options = (d.suggestions || []).map((s) => ({
      ref: s.ref, confidence: s.confidence, kind: 'deposit', depositKind: s.kind, targetId: s.id, name: s.name,
      text: `${s.kind === 'payment' ? 'is the payment already entered on' : 'pays'} ${s.ref} ${s.name || ''} (${s.why.join(', ')})`.replace(/\s+/g, ' ')
    }));
    out.push({ line: `d${d.id}`, date: d.receivedOn, amount: c2(d.amountCents / 100), who: d.sender || 'no name', direction: 'in', options });
  }

  // Other money in with no label. A line that is also an e-transfer above is not listed twice.
  const income = await attempt(notRead, 'other money coming in', async () => {
    await (await import('./bank-activity')).ensureBankActivitySchema();
    return (await query(
      `SELECT a.id, to_char(a.activity_date,'YYYY-MM-DD') AS date, a.amount::float AS amount,
              COALESCE(a.who_override, a.counterparty, a.name, '') AS who, COALESCE(a.description,'') AS description
         FROM bank_activity a
        WHERE a.amount > 0 AND a.pending = false AND COALESCE(a.income_category,'') = ''
          AND NOT EXISTS (SELECT 1 FROM bank_deposits d WHERE d.ext_id = a.ext_id)
        ORDER BY a.amount DESC, a.id DESC LIMIT 500`)).rows;
  }, []);
  const recorded = income.length ? await attempt(notRead, 'payments on invoices', async () => (await import('./deposit-match')).recordedPaymentCandidates(), []) : [];
  const { rankCandidates } = income.length ? await import('./deposit-match') : {};
  for (const a of income) {
    const options = [];
    if (CARD_DEPOSIT.test(`${a.who} ${a.description}`)) {
      options.push({ ref: 'Card sales deposit', confidence: 'likely', kind: 'income', category: 'Card sales deposit', text: 'label as Card sales deposit (it reads like the card terminal)' });
    } else {
      const best = rankCandidates({ amountCents: Math.round(a.amount * 100), receivedOn: a.date, sender: a.who, memo: a.description }, recorded)[0];
      if (best) options.push({ ref: 'Product sale', confidence: best.confidence === 'sure' ? 'likely' : 'maybe', kind: 'income', category: 'Product sale', text: `label as Product sale (same amount as the payment on ${best.ref} ${best.name || ''})`.trim() });
    }
    out.push({ line: `i${a.id}`, date: a.date, amount: c2(a.amount), who: a.who || 'no name', direction: 'in', options });
  }

  for (const l of out) l.confidence = l.options[0]?.confidence || 'none';
  out.sort((a, b) => RANK[a.confidence] - RANK[b.confidence] || b.amount - a.amount);
  return { lines: out, unconfirmedCosts: (queue?.cards || []).filter((c) => c.kind === 'expense').reduce((a, c) => a + c.items.length, 0), notRead };
}

const lineText = (l) => `${l.line}: ${money(l.amount)} ${l.direction} ${l.who}, ${l.date}. ${l.options.length
  ? `${l.confidence.toUpperCase()}: ${l.options[0].text}${l.options.length > 1 ? `; or ${l.options.slice(1).map((o) => o.ref).join(', ')}` : ''}.`
  : 'No idea what this was.'}`;

async function bankReport(input) {
  const m = await bankMatches();
  if (m.notRead.length && !m.lines.length) return { error: `I could not match the bank lines: ${m.notRead.join('; ')}.` };
  const wanted = RANK[input.confidence] !== undefined ? m.lines.filter((l) => l.confidence === input.confidence) : m.lines;
  const from = Math.max(0, Math.floor(n(input.offset)));
  const count = (c) => m.lines.filter((l) => l.confidence === c).length;
  const blind = m.notRead.length ? ` I could NOT read ${m.notRead.map((x) => x.split(' (')[0]).join(' or ')}.` : '';
  return {
    headline: `${m.lines.length ? `${plural(m.lines.length, 'bank line')} waiting: ${count('sure')} sure, ${count('likely')} likely, ${count('maybe')} maybe, ${count('none')} I cannot place.` : 'No bank line is waiting to be matched.'}${blind}`,
    rows: wanted.slice(from, from + MAX_ROWS).map(lineText),
    matches: wanted.slice(from, from + MAX_ROWS).map((l) => ({ line: l.line, amount: l.amount, match: l.options[0]?.ref || null, confidence: l.confidence })),
    more: Math.max(0, wanted.length - from - MAX_ROWS), notRead: m.notRead,
    unconfirmedCosts: m.unconfirmedCosts,
    note: 'Proposals only. Nothing is recorded until he says yes to one (money_act confirm_match). Go one line at a time.'
  };
}

async function findProposal(input) {
  const m = await bankMatches();
  const line = m.lines.find((l) => l.line === String(input.line || '').trim());
  if (!line) return { error: `Line ${input.line || '(none)'} is not waiting any more. Read the list again.` };
  if (Math.abs(line.amount - c2(input.amount)) > 0.004) return { error: `Line ${line.line} is ${money(line.amount)}, not ${money(input.amount)}. Read the list again.` };
  const option = line.options.find((o) => fold(o.ref) === fold(input.match));
  if (!option) return { error: `I have no proposal "${input.match || ''}" for that line. ${line.options.length ? `It could be ${line.options.map((o) => o.ref).join(' or ')}.` : 'Use sort_bank_line and tell me the category.'}` };
  return { line, option };
}

function effectOf(line, o) {
  const what = `${money(line.amount)} ${line.direction === 'in' ? 'from' : 'to'} ${line.who} on ${line.date}`;
  if (o.kind === 'deposit' && o.depositKind === 'invoice') return `record ${what} as an e-transfer payment on ${o.ref}${o.name ? ` for ${o.name}` : ''}. If it settles the invoice the customer gets the receipt`;
  if (o.kind === 'deposit' && o.depositKind === 'order') return `confirm order ${o.ref}${o.name ? ` for ${o.name}` : ''} as paid by ${what}. That emails the customer and marks the units sold`;
  if (o.kind === 'deposit') return `mark ${what} as the payment already entered on ${o.ref}. Nothing on the invoice changes`;
  if (o.kind === 'file_and_apply') return `file ${what} as ${o.category} and tie it to bill ${o.ref}, which marks the bill paid`;
  if (o.kind === 'apply_bill') return `tie ${what} to bill ${o.ref}, which marks the bill paid`;
  if (o.kind === 'income') return `label ${what} as ${o.category}`;
  return `file ${what} as ${o.category}`;
}

async function confirmMatch(line, o) {
  if (o.kind === 'deposit') {
    const { confirmDeposit } = await import('./deposit-match');
    await confirmDeposit(Number(line.line.slice(1)), { kind: o.depositKind, id: o.targetId, by: BY });
    return;
  }
  if (o.kind === 'income') {
    const { sortIncome } = await import('./bank-activity');
    await sortIncome(Number(line.line.slice(1)), { category: o.category });
    return;
  }
  const { applyPayment } = await import('./payment-apply');
  const pick = [{ type: 'invoice', id: o.billId, amount: line.amount }];
  if (o.kind === 'apply_bill') { await applyPayment({ expenseId: Number(line.line.slice(1)), picks: pick, by: BY }); return; }
  const { sortItems, undoSort } = await import('./sort-queue');
  const r = await sortItems({ items: [{ kind: 'bank', id: Number(line.line.slice(1)) }], category: o.category, by: BY });
  if (!r.count) throw new Error('The line could not be filed.');
  if (o.kind !== 'file_and_apply') return;
  try { await applyPayment({ expenseId: r.supplierPayments[0], picks: pick, by: BY }); } catch (e) {
    await undoSort(r.undo);
    throw e;
  }
}

// ── 25. The accountant's month-end pack ─────────────────────────────────────
function monthOf(today, which) {
  const [y, m] = today.split('-').map(Number);
  const key = which === 'month' ? 'month' : 'last_month';
  const start = new Date(Date.UTC(y, m - 1 - (key === 'month' ? 0 : 1), 1, 12)).toISOString().slice(0, 10);
  const next = new Date(Date.UTC(y, m - (key === 'month' ? 0 : 1), 1, 12)).toISOString().slice(0, 10);
  return { key, from: start, to: addDays(next, -1), next, label: new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(`${start}T12:00:00Z`)) };
}

export async function monthEndPack(which, today) {
  const p = monthOf(today, which);
  const notRead = [];
  const missing = [];
  const { BOOK_SECTIONS, booksSummary } = await import('./books');
  const books = await attempt(notRead, 'the records', () => booksSummary(p.key));
  if (books?.incomplete) missing.push('Part of the records could not be read. Do not file from these downloads until that is fixed.');

  const files = [
    ...Object.entries(BOOK_SECTIONS).map(([k, label]) => {
      const s = books?.sections?.[k];
      return { label: `${label}${s ? (s.failed ? ' (COULD NOT BE READ)' : `: ${plural(s.count, 'row')}, ${money(s.total)}`) : ''}`, url: `${SITE_URL}/api/admin/books?section=${k}&period=${p.key}` };
    }),
    { label: 'Profit and loss (CSV)', url: `${SITE_URL}/api/admin/pnl?period=${p.key}` }
  ];
  const opening = await attempt(notRead, 'opening balances', async () => (await import('./ledger')).getOpeningBalances());
  if (opening?.set) files.push({ label: 'General ledger (CSV)', url: `${SITE_URL}/api/admin/ledger?to=${p.next}` });
  else if (opening) missing.push('Opening balances are not set, so there is no general ledger or balance sheet.');

  const check = (label, sql, params, say) => attempt(notRead, label, async () => {
    const r = (await query(sql, params)).rows[0];
    if (r.n > 0) missing.push(say(r));
  });
  const range = [p.from, p.to];
  await attempt(notRead, 'bank tables', async () => {
    await (await import('./finance')).ensureFinanceSchema();
    await (await import('./bank-activity')).ensureBankActivitySchema();
    await (await import('./payment-apply')).ensureApplySchema();
  });
  await check('unsorted money out', `SELECT count(*)::int AS n, COALESCE(-SUM(amount),0)::float AS v FROM bank_activity WHERE amount < 0 AND pending = false AND activity_date BETWEEN $1::date AND $2::date`, range,
    (r) => `${plural(r.n, 'bank line')} going out (${money(r.v)}) not sorted, so in no cost figure.`);
  await check('unlabelled money in', `SELECT count(*)::int AS n, COALESCE(SUM(amount),0)::float AS v FROM bank_activity WHERE amount > 0 AND pending = false AND COALESCE(income_category,'') = '' AND activity_date BETWEEN $1::date AND $2::date`, range,
    (r) => `${plural(r.n, 'bank line')} coming in (${money(r.v)}) with no label.`);
  const { notMoneyOnlySql } = await import('./supplier-payments');
  await check('expenses with no HST answered', `SELECT count(*)::int AS n, COALESCE(SUM(amount),0)::float AS v FROM expenses WHERE tax IS NULL AND incurred_on BETWEEN $1::date AND $2::date AND ${notMoneyOnlySql('expenses')}`, range,
    (r) => `${plural(r.n, 'expense')} (${money(r.v)}) with no HST answer, so no input tax credit is claimed on them.`);
  await check('unconfirmed categories', `SELECT count(*)::int AS n FROM expenses WHERE reviewed_at IS NULL AND incurred_on BETWEEN $1::date AND $2::date`, range,
    (r) => `${plural(r.n, 'expense')} still filed on the bank's guess.`);
  await check('supplier payments with no bill', `SELECT count(*)::int AS n, COALESCE(SUM(amount + COALESCE(tax,0)),0)::float AS v FROM expenses e WHERE e.category ~* '^\\s*supplier payment' AND e.incurred_on BETWEEN $1::date AND $2::date AND NOT EXISTS (SELECT 1 FROM supplier_payment_applications a WHERE a.expense_id = e.id)`, range,
    (r) => `${plural(r.n, 'supplier payment')} (${money(r.v)}) not tied to a supplier invoice.`);
  await check('the supplier invoice queue', `SELECT count(*)::int AS n FROM intake_queue WHERE status = 'pending' AND (created_at AT TIME ZONE 'America/Toronto')::date <= $1::date`, [p.to],
    (r) => `${plural(r.n, 'supplier invoice')} waiting in the intake queue, not in purchases.`);
  await check('unmatched e-transfers', `SELECT count(*)::int AS n, COALESCE(SUM(amount_cents),0)::float / 100 AS v FROM bank_deposits WHERE status = 'new' AND received_on BETWEEN $1::date AND $2::date`, range,
    (r) => `${plural(r.n, 'incoming e-transfer')} (${money(r.v)}) not matched to a sale.`);
  const start = await attempt(notRead, 'where the books start', async () => String((await getSetting('ledger_start', LEDGER_START_DEFAULT)) || LEDGER_START_DEFAULT));
  if (start && start > p.from) missing.push(`The bank feed only starts ${start}, so ${p.label} is not complete.`);
  missing.push('Bank and card statements are not in this system: download them from the bank.');
  if (p.key === 'month') missing.push(`${p.label} is not over, so these figures will still move.`);
  return { ...p, files, missing, notRead };
}

function packEmail(k) {
  const subject = `Month-end pack for the accountant: ${k.label}`;
  const gaps = [...k.missing, ...k.notRead.map((x) => `I could not check ${x}.`)];
  const html = `<p>${esc(k.label)} (${k.from} to ${k.to}). Sign in first; each link downloads a file. The links mean "${k.key === 'month' ? 'this month' : 'last month'}", so download them before the end of this month.</p>`
    + `<ul>${k.files.map((f) => `<li><a href="${f.url}">${esc(f.label)}</a></li>`).join('')}</ul>`
    + `<p><b>Missing or unfinished</b></p><ul>${gaps.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>`;
  const body = `${k.label}. Files: ${k.files.map((f) => f.label).join('; ')}. Missing: ${gaps.join(' ')}`;
  return { subject, html, body };
}

async function packReport(input, ctx) {
  const k = await monthEndPack(input.month, todayOf(ctx));
  return {
    headline: `${k.label} pack: ${plural(k.files.length, 'file')} ready, ${plural(k.missing.length + k.notRead.length, 'thing')} missing or unfinished.`,
    rows: [...k.missing, ...k.notRead.map((x) => `Could not check ${x}.`)].slice(0, 12),
    files: k.files, from: k.from, to: k.to,
    note: 'money_act email_pack sends the links to him only. He forwards it to the accountant.'
  };
}

// ── 26. HST cash two months ahead ───────────────────────────────────────────
const AHEAD_DAYS = 62;

export async function hstAhead(ctx = {}) {
  const today = todayOf(ctx);
  const y = Number(today.slice(0, 4)), q = Math.ceil(Number(today.slice(5, 7)) / 3);
  const prev = q === 1 ? [y - 1, 4] : [y, q - 1];
  const { hstForQuarter } = await import('./manager-auto-money');
  await (await import('./finance')).ensureFinanceSchema();
  const start = String((await getSetting('ledger_start', LEDGER_START_DEFAULT)) || LEDGER_START_DEFAULT);
  const { notMoneyOnlySql } = await import('./supplier-payments');
  const items = [];
  for (const [year, quarter] of [prev, [y, q]]) {
    const { from, to } = quarterBounds(year, quarter);
    if (to < start) continue;
    const due = hstDueDate(year, quarter);
    const running = to >= today;
    const soFar = await hstForQuarter(year, quarter);
    const estimate = running ? projectQuarterNet({ netToDate: soFar, today, year, quarter }) : Math.max(0, soFar);
    const paid = running ? 0 : n((await query(
      `SELECT COALESCE(SUM(amount + COALESCE(tax,0)),0) AS v FROM expenses
        WHERE category ~* '^\\s*hst remittance' AND incurred_on > $1::date AND incurred_on <= $2::date`, [to, today])).rows[0].v);
    const owing = c2(Math.max(0, estimate - paid));
    if (owing <= 1) continue;
    const unanswered = (await query(
      `SELECT count(*)::int AS v FROM expenses WHERE tax IS NULL AND incurred_on BETWEEN $1::date AND $2::date AND ${notMoneyOnlySql('expenses')}`, [from, to])).rows[0].v;
    items.push({ year, quarter, from, to, due, days: daysFrom(today, due), running, soFar: c2(soFar), owing, paid: c2(paid), unanswered, partial: start > from });
  }

  let cash = null, cashProblem = null;
  try {
    const run = ctx.forecast || (await import('./elite')).cashForecast;
    const f = await run({ today });
    if (f.error) cashProblem = f.error;
    else cash = f;
  } catch (e) { cashProblem = why(e); }

  let before = 0;
  for (const it of items) {
    if (!cash || it.days > 91) continue;
    before = c2(before + it.owing);
    const week = Math.max(0, Math.ceil(it.days / 7));
    const row = week ? cash.rows?.[week - 1] : { expected: cash.start, slow: cash.start };
    if (!row) continue;
    it.cashAfter = c2(row.expected - before);
    it.cashAfterSlow = c2(row.slow - before);
    it.short = it.cashAfter < n(cash.floor);
    it.tight = !it.short && it.cashAfterSlow < n(cash.floor);
  }
  return { today, items, cash, cashProblem };
}

function hstLine(it) {
  const when = it.days < 0 ? `was due ${it.due} and no payment is recorded` : `due ${it.due} (${it.days === 0 ? 'today' : `in ${plural(it.days, 'day')}`})`;
  const amount = it.running ? `about ${money(it.owing)} if the quarter keeps this pace (${money(it.soFar)} so far)` : money(it.owing);
  const cash = it.cashAfter === undefined ? ''
    : ` Cash after paying it: about ${money(it.cashAfter)}, or ${money(it.cashAfterSlow)} if money in drops 20%.${it.short ? ' SHORT.' : it.tight ? ' Tight.' : ''}`;
  const notes = [it.paid ? `${money(it.paid)} already paid` : '', it.unanswered ? `${plural(it.unanswered, 'expense has', 'expenses have')} no HST answer, so it may be lower` : '', it.partial ? 'the books only cover part of this quarter' : ''].filter(Boolean);
  return `HST ${it.from} to ${it.to}: ${amount}, ${when}.${cash}${notes.length ? ` Note: ${notes.join('; ')}.` : ''}`;
}

async function hstReport(input, ctx) {
  const h = await hstAhead(ctx);
  const near = h.items.filter((i) => i.days <= AHEAD_DAYS);
  return {
    headline: near.length
      ? `${money(sum(near, (i) => i.owing))} of HST falls due within two months${near.some((i) => i.short) ? ', and the cash looks SHORT for it' : near.some((i) => i.tight) ? ', and it is tight if sales slow' : ''}.`
      : 'No HST falls due in the next two months on what is recorded.',
    rows: h.items.map(hstLine), cashProblem: h.cashProblem,
    note: `${h.cashProblem ? 'I have no cash forecast, so I cannot say if the money will be there. ' : ''}Assumes quarterly filing. An estimate from the records, not the return.`
  };
}

// ── 27. Recurring bills, once a year ────────────────────────────────────────
const RECURRING_CAT = /insurance|software|utilit|rent|storage|phone|internet|lease|subscription/i;
const RECURRING_WHO = /\b(rogers|bell|telus|fido|koodo|freedom|virgin plus|twilio|google|microsoft|adobe|vercel|resend|anthropic|openai|shopify|quickbooks|intuit|zoom|elevenlabs)\b/i;

export async function recurringBills(ctx = {}) {
  const today = todayOf(ctx);
  const notRead = [];
  await (await import('./finance')).ensureFinanceSchema();
  const { isMoneyOnly } = await import('./supplier-payments');
  const rows = (await query(
    `SELECT to_char(incurred_on,'YYYY-MM-DD') AS day, COALESCE(category,'') AS category,
            COALESCE(NULLIF(payee_override,''), NULLIF(payee,''), NULLIF(vendor,''), '') AS who, (amount + COALESCE(tax,0))::float AS amount
       FROM expenses WHERE incurred_on > $1::date - 400 AND incurred_on <= $1::date AND amount > 0 ORDER BY incurred_on, id`, [today])).rows;
  const groups = new Map();
  for (const r of rows) {
    if (isMoneyOnly(r.category) || !(RECURRING_CAT.test(r.category) || RECURRING_WHO.test(r.who))) continue;
    const key = fold(r.who).replace(/\d+/g, '') || fold(r.category);
    if (!groups.has(key)) groups.set(key, { who: r.who || r.category, category: r.category, charges: [] });
    groups.get(key).charges.push(r);
  }
  const paid = [...groups.values()].map((g) => {
    const last = g.charges[g.charges.length - 1];
    const previous = g.charges[g.charges.length - 2];
    const first = g.charges[0];
    const differs = (c) => Math.abs(c.amount - last.amount) > Math.max(1, c.amount * 0.03);
    // Against the payment before; if that one matches, against the first on record.
    const moved = previous ? (differs(previous) ? previous : differs(first) ? first : null) : null;
    return {
      who: g.who, category: g.category, times: g.charges.length, last: c2(last.amount), lastOn: last.day,
      year: sum(g.charges.filter((c) => daysFrom(c.day, today) <= 365), (c) => c.amount),
      changedFrom: moved ? c2(moved.amount) : null, changedSince: moved ? moved.day : null
    };
  }).sort((a, b) => b.year - a.year);

  const listed = await attempt(notRead, 'the cost list', async () => (await query(
    `SELECT name, category, amount::float AS amount, frequency FROM recurring_costs
      WHERE active AND frequency <> 'once' AND (ends_on IS NULL OR ends_on >= $1::date) ORDER BY amount DESC`, [today])).rows, []);
  const firstDay = rows[0]?.day || null;
  return { today, paid, listed, firstDay, notRead };
}

const recurringLine = (b) => `${b.who} (${b.category}): ${money(b.year)} in the last year over ${plural(b.times, 'payment')}, last ${money(b.last)} on ${b.lastOn}${b.changedFrom !== null ? `, ${b.last > b.changedFrom ? 'UP' : 'down'} from ${money(b.changedFrom)} on ${b.changedSince}` : ''}.`;
const recurringNote = (r) => `I cannot fetch quotes from other companies; someone has to ring or ask. Amounts include tax.${r.firstDay ? ` Records here start ${r.firstDay}, so yearly bills paid before then are not shown.` : ''} A change can also be extra usage, not a price rise.`;

async function recurringReport(input, ctx) {
  const r = await recurringBills(ctx);
  const up = r.paid.filter((b) => b.changedFrom !== null && b.last > b.changedFrom);
  return {
    headline: r.paid.length ? `${plural(r.paid.length, 'recurring bill')} paid, ${money(sum(r.paid, (b) => b.year))} in the last year. ${up.length} went up.` : 'I found no insurance, phone, software, utility or rent payments in the records.',
    rows: r.paid.slice(0, 15).map(recurringLine), more: Math.max(0, r.paid.length - 15),
    costList: r.listed.slice(0, 20).map((c) => `${c.name} (${c.category}): ${money(c.amount)} ${c.frequency}, before tax.`),
    notRead: r.notRead, note: recurringNote(r)
  };
}

// ── 28. What each delivery client really makes ──────────────────────────────
export async function clientProfit({ today, days = 90 } = {}) {
  const span = Math.min(Math.max(Math.round(n(days)) || 90, 7), 365);
  const from = addDays(today, 1 - span);
  const { profitReport } = await import('./dispatch-money');
  const period = await profitReport({ from, to: today, group: 'month' });
  const { rows } = await query(
    `SELECT j.client_id, c.name AS client, j.status, j.charge_amount::float AS charge, j.pay_amount::float AS pay,
            CASE WHEN j.time_out > j.time_in THEN EXTRACT(EPOCH FROM (j.time_out - j.time_in))/60.0 END::float AS minutes,
            u1.hourly_rate::float AS rate1, COALESCE(u1.paid_as_owner,false) AS owner1,
            u2.id AS id2, u2.hourly_rate::float AS rate2, COALESCE(u2.paid_as_owner,false) AS owner2, u1.id AS id1
       FROM jobs j JOIN clients c ON c.id = j.client_id
       LEFT JOIN users u1 ON u1.id = j.driver_id LEFT JOIN users u2 ON u2.id = j.driver2_id
      WHERE j.order_id IS NULL AND j.status IN ('done','failed') AND j.job_date BETWEEN $1::date AND $2::date`, [from, today]);
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.client_id)) by.set(r.client_id, { client: r.client, stops: 0, failed: 0, priced: 0, charged: 0, cost: 0, minutes: 0, timed: 0, noCharge: 0, noCost: 0 });
    const x = by.get(r.client_id);
    x.stops += 1;
    if (r.status === 'failed') x.failed += 1;
    const sane = r.minutes > 0 && r.minutes <= MAX_SHIFT_HOURS * 60;
    if (sane) { x.minutes += r.minutes; x.timed += 1; }
    const crew = [[r.id1, r.rate1, r.owner1], [r.id2, r.rate2, r.owner2]].filter(([id]) => id);
    const cost = r.pay !== null ? r.pay
      : sane && crew.length && crew.every(([, rate, owner]) => owner || rate > 0) ? crew.reduce((a, [, rate, owner]) => a + (owner ? 0 : rate), 0) * (r.minutes / 60) : null;
    // A done stop with no charge is unpriced; a failed one earns what was typed, else nothing.
    const charge = r.charge !== null ? (r.status === 'done' || r.charge ? r.charge : 0) : r.status === 'failed' ? 0 : null;
    if (charge === null) x.noCharge += 1;
    if (cost === null) x.noCost += 1;
    if (charge === null || cost === null) continue;
    x.priced += 1; x.charged += charge; x.cost += cost;
  }
  const t = period.totals || {};
  const allStops = n(t.jobs) + n(t.failed);
  const pool = c2(n(t.gas) + n(t.truck) + n(t.otherCost));
  const share = allStops ? c2(pool / allStops) : null;
  const clients = [...by.values()].map((x) => {
    const perCharge = x.priced ? c2(x.charged / x.priced) : null;
    const perCost = x.priced ? c2(x.cost / x.priced) : null;
    return {
      ...x, charged: c2(x.charged), cost: c2(x.cost), left: c2(x.charged - x.cost), perCharge, perCost,
      avgMinutes: x.timed ? Math.round(x.minutes / x.timed) : null,
      perAfterShare: x.priced && share !== null ? c2(perCharge - perCost - share) : null
    };
  }).sort((a, b) => (a.perAfterShare ?? Infinity) - (b.perAfterShare ?? Infinity));
  return { from, to: today, clients, share, pool, fuel: n(t.gas), truck: n(t.truck), other: n(t.otherCost), shiftWages: n(t.labour), unpricedShifts: n(t.unpricedShifts) };
}

async function clientReport(input, ctx) {
  const r = await clientProfit({ today: todayOf(ctx), days: input.days });
  if (!r.clients.length) return { headline: `No finished or failed stops for a delivery client from ${r.from} to ${r.to}.`, rows: [] };
  const who = fold(input.client);
  const list = who ? r.clients.filter((c) => fold(c.client).includes(who)) : r.clients;
  if (!list.length) return { headline: `No stops for "${input.client}" in that time.`, rows: [] };
  const losing = list.filter((c) => c.perAfterShare !== null && c.perAfterShare < 0);
  return {
    headline: `${r.from} to ${r.to}: ${plural(list.length, 'client')}. ${losing.length ? `${losing.map((c) => c.client).join(', ')} ${losing.length === 1 ? 'does' : 'do'} not cover a share of truck and fuel.` : 'None falls below cost on the figures I can price.'}`,
    rows: list.slice(0, 10).map((c) => (c.priced
      ? `${c.client}: ${plural(c.stops, 'stop')}${c.failed ? ` (${c.failed} failed)` : ''}, per stop charged ${money(c.perCharge)}, crew cost ${money(c.perCost)}${c.avgMinutes ? ` (${c.avgMinutes} min at the door)` : ''}, after an even share of truck and fuel ${money(c.perAfterShare)}.${c.stops > c.priced ? ` Only ${c.priced} of ${c.stops} could be priced.` : ''}`
      : `${c.client}: ${plural(c.stops, 'stop')}, none can be priced (${c.noCharge} with no charge, ${c.noCost} with no pay or times).`)),
    notAllocated: [
      `Fuel ${money(r.fuel)}, truck ${money(r.truck)} and other delivery costs ${money(r.other)} are not recorded per stop. The even share is ${r.share === null ? 'unknown' : `${money(r.share)} a stop`}, a guess that ignores distance and size.`,
      `Driving and waiting time is not split by client. Clocked shift wages were ${money(r.shiftWages)} for the whole period, including time at doors${r.unpricedShifts ? `; ${plural(r.unpricedShifts, 'shift')} could not be costed` : ''}.`,
      'Office time, insurance, damage claims and rent are not in it.'
    ],
    note: 'Where a client is under cost, the real figure is worse than shown once driving time is added.'
  };
}

// ── 29. A supplier payment plan, drafted for him ────────────────────────────
async function planBills() {
  const { ensureApplySchema } = await import('./payment-apply');
  await ensureApplySchema();
  // payablesAging answers an empty list when its read fails, so prove the read first.
  await query(`SELECT i.id, s.terms_days FROM purchase_invoices i LEFT JOIN suppliers s ON s.id = i.supplier_id WHERE i.paid_at IS NULL LIMIT 1`);
  const aging = await (await import('./suppliers')).payablesAging();
  const applied = new Map((await query(`SELECT purchase_invoice_id AS id, SUM(amount)::float AS v FROM supplier_payment_applications WHERE purchase_invoice_id IS NOT NULL GROUP BY 1`)).rows.map((r) => [Number(r.id), n(r.v)]));
  const held = await getSetting('manager_money_held_bills', HELD_DEFAULT);
  const skip = new Set((Array.isArray(held) ? held : HELD_DEFAULT).map((s) => String(s).trim().toLowerCase()));
  const all = [...aging.over30, ...aging.overdue, ...aging.week, ...aging.later, ...aging.unknownTerms].map((r) => ({
    supplier: r.supplier_name || r.vendor || 'unnamed supplier', number: r.invoice_number || '(no number)',
    owing: c2(n(r.total) - (applied.get(Number(r.id)) || 0)), daysOver: r.days_over === null ? null : Number(r.days_over),
    held: skip.has(String(r.invoice_number || '').trim().toLowerCase())
  })).filter((b) => b.owing > 0.5);
  // Longest past due first, then bills with no terms, then ones not yet due.
  const rank = (b) => (b.daysOver === null ? 1 : b.daysOver > 0 ? 0 : 2);
  all.sort((a, b) => rank(a) - rank(b) || n(b.daysOver) - n(a.daysOver) || b.owing - a.owing);
  return { open: all.filter((b) => !b.held), held: all.filter((b) => b.held) };
}

export async function supplierPlan(input = {}, ctx = {}) {
  const today = todayOf(ctx);
  const bills = await planBills();
  const who = fold(input.supplier);
  const mine = who ? bills.open.filter((b) => fold(b.supplier).includes(who)) : bills.open;
  const names = [...new Set(mine.map((b) => b.supplier))];
  if (who && names.length > 1) return { error: `More than one supplier matches: ${names.join(', ')}. Which one?` };
  if (!mine.length) return { error: who ? `I have no unpaid bill for ${input.supplier}.` : 'No unpaid supplier bill is on record.' };

  const run = ctx.forecast || (await import('./elite')).cashForecast;
  const f = await run({ today });
  if (f.error) return { error: `I will not draft a plan without a cash forecast: ${f.error}` };
  if (f.notRead?.length) return { error: `I could not read ${f.notRead.join(' and ')}, so I will not draft a plan.` };
  const weeks = Math.max(1, n(f.basedOnWeeks) || 8);
  const usualSuppliers = c2(n((await query(
    `SELECT COALESCE(SUM(amount + COALESCE(tax,0)),0) AS v FROM expenses WHERE source = 'plaid' AND category ~* '^\\s*supplier payment'
        AND incurred_on BETWEEN $1::date AND $2::date`, [addDays(today, -56), addDays(today, -1)])).rows[0].v) / Math.min(weeks, 8));

  // What can go to supplier bills each week without the bank falling, even if money in drops 20%.
  const room = c2(usualSuppliers + n(f.weeklyIn) * 0.8 - n(f.weeklyOut));
  const owed = sum(mine, (b) => b.owing);
  const portion = who ? owed / Math.max(owed, sum(bills.open, (b) => b.owing)) : 1;
  const canPay = Math.max(0, Math.floor((room * portion) / 50) * 50);
  const asked = n(input.weekly) > 0 ? c2(input.weekly) : null;
  const weekly = asked || canPay;
  const base = {
    today, supplier: who ? names[0] : null, bills: mine, held: bills.held, owed, weekly, canPay, asked, usualSuppliers,
    cash: f.start, floor: n(f.floor), balanceOld: !!f.balanceOld
  };
  if (!(weekly > 0)) return { ...base, schedule: [], none: true };

  const schedule = [];
  const left = mine.map((b) => ({ ...b, left: b.owing }));
  let remaining = owed;
  for (let w = 1; remaining > 0.004 && w <= 104; w += 1) {
    const pay = c2(Math.min(weekly, remaining));
    let spend = pay;
    const covers = [];
    for (const b of left) {
      if (spend <= 0.004) break;
      if (b.left <= 0.004) continue;
      const part = c2(Math.min(b.left, spend));
      b.left = c2(b.left - part); spend = c2(spend - part);
      covers.push(`${who ? '' : `${b.supplier} `}${b.number}${b.left > 0.004 ? ' (part)' : ''}`);
    }
    remaining = c2(remaining - pay);
    schedule.push({ week: w, date: addDays(today, w * 7), amount: pay, covers });
  }
  const lowest = schedule.slice(0, 13).reduce((acc, s) => {
    const bal = c2(n(f.start) + s.week * (n(f.weeklyIn) * 0.8 - n(f.weeklyOut) + usualSuppliers) - schedule.slice(0, s.week).reduce((a, x) => a + x.amount, 0));
    return acc === null || bal < acc ? bal : acc;
  }, null);
  return { ...base, schedule, lowest, tooMuch: lowest !== null && lowest < n(f.floor) };
}

function planCaveats(p) {
  return [
    p.balanceOld ? 'The bank balance is OLD. Check it before offering anything.' : null,
    `The weekly figure assumes your usual ${money(p.usualSuppliers)} a week to suppliers all goes to these old bills. Stock you keep buying on top is NOT covered and would have to come out of this.`,
    p.tooMuch ? `At ${money(p.weekly)} a week and money in 20% down, the bank would drop to ${money(p.lowest)}, under your floor of ${money(p.floor)}.` : null,
    p.held.length ? `Left out, held on purpose: ${p.held.map((x) => `${x.number} ${money(x.owing)}`).join(', ')}.` : null,
    'Only uploaded supplier invoices are counted. Compare with their statement first.'
  ].filter(Boolean);
}

function planEmail(p) {
  const name = p.supplier || 'suppliers';
  const subject = `DRAFT payment plan for ${name}: ${money(p.weekly)} a week`;
  const lines = p.schedule.map((s) => `${s.date}: ${money(s.amount)} (${s.covers.join(', ')})`);
  const toSupplier = p.supplier
    ? `Hi, our records show ${money(p.owed)} outstanding with you. We would like to clear it at ${money(p.weekly)} a week starting ${p.schedule[0].date}, finishing ${p.schedule[p.schedule.length - 1].date}. Please let us know if that works.`
    : null;
  const html = `<p><b>Draft for you only. Nothing has been sent to any supplier and no payment is set up.</b></p><p>Owed: ${esc(money(p.owed))}. Cash now: ${esc(money(p.cash))}.</p>`
    + `<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`
    + (toSupplier ? `<p><b>Message you could send:</b></p><p>${esc(toSupplier)}</p>` : '<p>Ask me for one supplier to get a message you could send them.</p>')
    + `<ul>${planCaveats(p).map((c) => `<li>${esc(c)}</li>`).join('')}</ul>`;
  return { subject, html, body: `Draft only. ${lines.join('; ')}.` };
}

async function planReport(input, ctx) {
  const p = await supplierPlan(input, ctx);
  if (p.error) return p;
  if (p.none) {
    return {
      headline: `I would not propose a weekly figure: on the usual week with money in 20% down there is nothing spare for the ${money(p.owed)} owed.`,
      rows: planCaveats(p), note: 'If he names a weekly amount I can lay it out and show what it does to the cash.'
    };
  }
  return {
    headline: `Draft: ${money(p.weekly)} a week clears ${money(p.owed)}${p.supplier ? ` to ${p.supplier}` : ''} in ${plural(p.schedule.length, 'week')}.${p.tooMuch ? ' The cash does not carry that.' : ''}`,
    rows: p.schedule.slice(0, MAX_ROWS).map((s) => `${s.date}: ${money(s.amount)} for ${s.covers.join(', ')}.`),
    more: Math.max(0, p.schedule.length - MAX_ROWS), caveats: planCaveats(p),
    note: 'A draft for him. money_act email_plan sends it to him only. Nothing goes to the supplier and nothing is paid.'
  };
}

// ── The two tools ───────────────────────────────────────────────────────────
const REPORTS = {
  bank_matches: bankReport, month_end_pack: packReport, hst_ahead: hstReport,
  recurring_bills: recurringReport, client_pricing: clientReport, supplier_plan: planReport
};
const month = { type: 'string', enum: ['last_month', 'month'], description: 'Default last_month' };
const supplierProp = { type: 'string', description: 'supplier_plan: one supplier' };
const weeklyProp = { type: 'number', description: 'supplier_plan: weekly amount, only if he named one' };

export const TOOLS_MN = [
  {
    name: 'money_work',
    description: 'Read only: bank_matches (what unsorted bank lines were), month_end_pack, hst_ahead, recurring_bills, client_pricing (delivery client profit), supplier_plan (draft). Headline first.',
    input_schema: {
      type: 'object',
      properties: {
        report: { type: 'string', enum: Object.keys(REPORTS) },
        confidence: { type: 'string', enum: Object.keys(RANK), description: 'bank_matches filter' },
        offset: { type: 'number', description: 'bank_matches: skip this many' },
        month, days: { type: 'number', description: 'client_pricing: days back, default 90' },
        client: { type: 'string', description: 'client_pricing: one client' },
        supplier: supplierProp, weekly: weeklyProp
      },
      required: ['report']
    }
  },
  {
    name: 'money_act',
    description: 'confirm_match (record ONE bank match he agreed to; line, amount, match exactly as money_work gave), email_pack or email_plan (to him only). Read back, runs after his yes. Moves no money.',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['confirm_match', 'email_pack', 'email_plan'] },
        line: { type: 'string' }, amount: { type: 'number' }, match: { type: 'string' },
        month, supplier: supplierProp, weekly: weeklyProp
      },
      required: ['action']
    }
  }
];
export const NAMES_MN = new Set(TOOLS_MN.map((t) => t.name));
export const GATED_MN = ['money_act'];

export async function readBackMN(name, input = {}) {
  if (name !== 'money_act') return name;
  try {
    if (input.action === 'email_pack') return `email you the ${monthOf(torontoToday(), input.month).label} month-end pack. Nobody else gets it`;
    if (input.action === 'email_plan') return `email you the draft payment plan${input.supplier ? ` for ${input.supplier}` : ''}${n(input.weekly) > 0 ? ` at ${money(input.weekly)} a week` : ''}. Nothing goes to the supplier`;
    if (input.action === 'confirm_match') {
      const p = await findProposal(input);
      return p.error ? `record a bank match I cannot find: ${p.error}` : effectOf(p.line, p.option);
    }
  } catch (e) { return `do a money record I could not check (${why(e)})`; }
  return 'do something with the money records I do not recognise';
}

async function mailOwner(ctx, { subject, html }) {
  const send = ctx.mail || (await import('./email')).sendEmail;
  const r = await send({ to: SERVICE_EMAIL, subject, html });
  if (r?.ok === false) throw new Error(r.reason || r.error || 'the email did not go');
}

async function act(input, ctx, said) {
  const log = async (line, detail) => { if (said) await said(ctx.callId, ctx.dept, 'money_act', line, detail); };
  if (input.action === 'email_pack') {
    const k = await monthEndPack(input.month, todayOf(ctx));
    const line = `emailed you the ${k.label} month-end pack, with ${plural(k.missing.length + k.notRead.length, 'thing')} still missing`;
    if (ctx.dry) return { ok: true, said: `I would have ${line}` };
    await mailOwner(ctx, packEmail(k));
    await log(line, { action: input.action, from: k.from });
    return { ok: true, said: line };
  }
  if (input.action === 'email_plan') {
    const p = await supplierPlan(input, ctx);
    if (p.error) return p;
    if (p.none) return { error: 'There is nothing spare, so there is no plan to send. Name a weekly amount if you want one anyway.' };
    const line = `emailed you the draft plan: ${money(p.weekly)} a week against ${money(p.owed)}`;
    if (ctx.dry) return { ok: true, said: `I would have ${line}` };
    await mailOwner(ctx, planEmail(p));
    await log(line, { action: input.action, supplier: p.supplier, weekly: p.weekly });
    return { ok: true, said: line };
  }
  if (input.action === 'confirm_match') {
    const p = await findProposal(input);
    if (p.error) return p;
    const line = effectOf(p.line, p.option);
    if (ctx.dry) return { ok: true, said: `I would ${line}` };
    await confirmMatch(p.line, p.option);
    const done = `recorded: ${line}`;
    await log(done, { action: input.action, line: p.line.line, match: p.option.ref, amount: p.line.amount });
    return { ok: true, said: done };
  }
  return { error: 'What should I do: confirm_match, email_pack or email_plan?' };
}

export async function runToolMN(name, input = {}, ctx = {}, said) {
  if (!NAMES_MN.has(name)) return { error: 'Unknown tool.' };
  if (!hasDb()) return { error: 'I cannot reach the records.' };
  try {
    if (name === 'money_act') return await act(input, ctx || {}, said);
    const report = Object.hasOwn(REPORTS, input.report) ? REPORTS[input.report] : null;
    if (!report) return { error: 'Which money report?' };
    return await report(input, ctx || {});
  } catch (e) {
    console.error(`${name} ${input.report || input.action} failed`, e?.message || e);
    return { error: `I could not do that, so nothing is settled: ${why(e)}` };
  }
}

// ── The automatic jobs (emails to the owner only; they record nothing) ──────
export const JOBS_MN = {
  mn_bank_match: { label: 'Overnight: proposed matches for unsorted bank lines', audience: 'owner', defaultOn: true, hours: [6, 9], cap: 1 },
  mn_month_end: { label: 'First week of the month: the accountant\'s pack', audience: 'owner', defaultOn: true, hours: [9, 12], cap: 1 },
  mn_hst_ahead: { label: 'HST cash warning two months ahead', audience: 'owner', defaultOn: true, hours: [9, 12], cap: 1 },
  mn_recurring_review: { label: 'January: yearly look at recurring bills', audience: 'owner', defaultOn: true, hours: [9, 12], cap: 1 }
};

const mark = (k) => createHash('sha1').update(String(k)).digest('base64url').slice(0, 10);

// Each thing once: a sent ref is the list of what was in it.
async function digest(job, problems, { subject, intro = '', link, html = null }) {
  if (!problems.length) return [];
  let said = new Set();
  try {
    said = new Set((await query('SELECT ref FROM manager_auto_sends WHERE job = $1', [job])).rows.flatMap((r) => String(r.ref).split('.')));
  } catch (e) {
    if (!/does not exist/i.test(e?.message || '')) throw e;
  }
  const fresh = problems.filter((p) => !said.has(mark(p.key))).slice(0, 25);
  if (!fresh.length) return [];
  const title = typeof subject === 'function' ? subject(fresh.length) : subject;
  return [{
    ref: fresh.map((p) => mark(p.key)).join('.'), channel: 'email', to: SERVICE_EMAIL, subject: title, label: title,
    body: fresh.map((p) => p.text).join('\n'),
    html: html || `${intro ? `<p>${esc(intro)}</p>` : ''}<ul>${fresh.map((p) => `<li>${esc(p.text)}</li>`).join('')}</ul><p><a href="${SITE_URL}${link}">Open it</a></p>`
  }];
}
const unread = (what, e, today) => {
  console.error(`manager-next-money: ${what} unreadable`, e?.message || e);
  return { key: `unread:${what}:${today.slice(0, 7)}`, text: `I could not check ${what} (${why(e)}). Do not read that as all fine.` };
};

async function bankPlan(ctx = {}) {
  const today = todayOf(ctx);
  let problems;
  try {
    const m = await bankMatches();
    // Only lines with a proposal: the rest are on Sort money already.
    problems = [
      ...m.lines.filter((l) => l.options.length).map((l) => ({ key: `${l.line}:${l.options[0].ref}`, text: lineText(l) })),
      ...m.notRead.map((x) => unread(x.split(' (')[0], new Error(x), today))
    ];
  } catch (e) { problems = [unread('the bank lines', e, today)]; }
  return digest('mn_bank_match', problems, { subject: (k) => `Bank lines: ${k} with a proposed match`, intro: 'Proposals only. Nothing has been recorded.', link: '/admin/categorize' });
}

async function monthPlan(ctx = {}) {
  const today = todayOf(ctx);
  if (Number(today.slice(8)) > 7) return [];
  try {
    const k = await monthEndPack('last_month', today);
    const mail = packEmail(k);
    return digest('mn_month_end', [{ key: `pack:${k.from}`, text: mail.body }], { subject: mail.subject, html: mail.html, link: '/admin/reports/books' });
  } catch (e) {
    return digest('mn_month_end', [unread('the month-end pack', e, today)], { subject: 'I could not build the month-end pack', link: '/admin/reports/books' });
  }
}

// Inside three weeks the existing money_hst_due job takes over.
async function hstPlan(ctx = {}) {
  const today = todayOf(ctx);
  let problems = [];
  try {
    const h = await hstAhead(ctx);
    problems = h.items.filter((i) => i.days > 21 && i.days <= AHEAD_DAYS).map((i) => ({
      key: `hst:${i.year}q${i.quarter}${i.short ? ':short' : ''}`,
      text: `${hstLine(i)}${h.cashProblem ? ' I have no cash forecast to set against it.' : ''}`
    }));
  } catch (e) { problems = [unread('the HST coming due', e, today)]; }
  return digest('mn_hst_ahead', problems, { subject: 'HST coming due: set the cash aside', link: '/admin/dashboard' });
}

async function recurringPlan(ctx = {}) {
  const today = todayOf(ctx);
  if (today.slice(5, 7) !== '01' || Number(today.slice(8)) > 14) return [];
  let problems = [];
  try {
    const r = await recurringBills(ctx);
    if (r.paid.length) {
      const y = today.slice(0, 4);
      problems = [
        ...r.paid.slice(0, 22).map((b) => ({ key: `${y}:${fold(b.who)}`, text: recurringLine(b) })),
        { key: `${y}:note`, text: recurringNote(r) }
      ];
    }
  } catch (e) { problems = [unread('recurring bills', e, today)]; }
  return digest('mn_recurring_review', problems, { subject: 'Yearly look at your recurring bills', link: '/admin/costs' });
}

export const PLANS_MN = { mn_bank_match: bankPlan, mn_month_end: monthPlan, mn_hst_ahead: hstPlan, mn_recurring_review: recurringPlan };
