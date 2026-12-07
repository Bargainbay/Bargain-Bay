// Everything waiting for a person to say what it was, in ONE list (/admin/categorize).
//
// There are two queues underneath and the screen should not care which is which:
//   bank      money that left by transfer (every TD e-transfer). Not an expense until sorted, so it is in no
//             profit figure. This is the "not sorted yet" number on the Sales dashboard.
//   expense   already counted as a cost under the bank's own guess; a person has not confirmed it.
import { query, hasDb } from './db';
import {
  ensureFinanceSchema, bulkCategorize, restoreCategorized, annotateExpenses, saveExpenseRule,
  EXPENSE_CATEGORIES, getExtraCategories, categoryPicks
} from './finance';
import { ensureBankActivitySchema, promoteActivity } from './bank-activity';
import { payeeKey } from './payee';
import { transferTag, cleanBankText, groupKeyFor, suggestFor } from './sort-suggest';
import { torontoToday } from './constants';
import { releaseOrphans } from './payment-apply';
import { isSupplierPayment } from './supplier-payments';
import { getSetting } from './settings';

const c2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const iso = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);

function item(kind, r) {
  const bankDesc = cleanBankText(kind === 'bank' ? r.description : r.bank_desc);
  const row = kind === 'bank'
    ? { payeeOverride: r.who_override || '', payee: r.counterparty || '', vendor: r.name || '', bankDesc }
    : { payeeOverride: r.payee_override || '', payee: r.payee || '', vendor: r.vendor || '', bankDesc };
  const raw = cleanBankText(row.payeeOverride || row.payee || row.vendor || bankDesc);
  // A "payee" that is only the bank's own transfer wording names nobody.
  const named = !!raw && !/e-?\s?(tfr|transfer)\b/i.test(raw) && !/^mrch\d/i.test(raw);
  return {
    key: `${kind === 'bank' ? 'b' : 'e'}${r.id}`, kind, id: r.id,
    date: iso(kind === 'bank' ? r.activity_date : r.incurred_on),
    amount: kind === 'bank' ? c2(-Number(r.amount)) : c2(Number(r.amount) + Number(r.tax || 0)),
    who: named ? raw : '', named, bankDesc, memo: r.memo || '', note: (kind === 'bank' ? r.note : r.user_note) || '',
    account: r.account_label || '', current: kind === 'expense' ? (r.category || '') : '',
    tag: transferTag(bankDesc || row.vendor),
    payeeKey: payeeKey({ ...row, payeeOverride: row.payeeOverride, bankDesc, vendor: cleanBankText(row.vendor) })
  };
}

// What was decided before for each payee: the commonest category a person or a rule settled on.
async function history() {
  const { rows } = await query(
    `SELECT vendor, payee, payee_override, bank_desc, category FROM expenses
      WHERE cat_source IN ('manual','bulk','rule') AND reviewed_at IS NOT NULL AND category IS NOT NULL AND category <> ''
      ORDER BY id DESC LIMIT 20000`);
  const by = new Map();
  for (const r of rows) {
    const k = payeeKey({ payeeOverride: r.payee_override, payee: r.payee, vendor: cleanBankText(r.vendor), bankDesc: cleanBankText(r.bank_desc) });
    if (!groupKeyFor(k)) continue;
    const m = by.get(k) || new Map();
    m.set(r.category, (m.get(r.category) || 0) + 1);
    by.set(k, m);
  }
  const out = new Map();
  for (const [k, m] of by) {
    const [category, count] = [...m.entries()].sort((a, b) => b[1] - a[1])[0];
    const total = [...m.values()].reduce((t, v) => t + v, 0);
    out.set(k, { category, count, total });
  }
  return out;
}

export async function sortCategories() {
  const extra = await getExtraCategories().catch(() => []);
  return [...new Set([...EXPENSE_CATEGORIES, ...extra])];
}

/** The whole queue, folded into cards: one per named payee, one per line where nobody is named. */
export async function sortQueue() {
  const today = torontoToday();
  if (!hasDb()) return { today, cards: [], categories: EXPENSE_CATEGORIES, picks: [], sorted: 0 };
  await ensureFinanceSchema();
  await ensureBankActivitySchema();
  const [bank, exp, done, past, categories, maybe] = await Promise.all([
    query(`SELECT * FROM bank_activity WHERE amount < 0 AND pending = false ORDER BY activity_date DESC, id DESC LIMIT 2000`),
    query(`SELECT * FROM expenses WHERE reviewed_at IS NULL ORDER BY incurred_on DESC, id DESC LIMIT 2000`),
    query(`SELECT count(*)::int AS c FROM expenses WHERE reviewed_at IS NOT NULL AND source = 'plaid'`),
    history(),
    sortCategories(),
    getSetting('sort_possible_names', {}).catch(() => ({}))
  ]);
  const items = [...bank.rows.map((r) => item('bank', r)), ...exp.rows.map((r) => item('expense', r))];
  const cards = new Map();
  for (const it of items) {
    // Never mix the two queues in a card: they differ in whether the money is in profit yet.
    // Nobody named, but the sender tagged it (SALA, SUPP, EXP): those go in one pile per tag, ticked line by line.
    const group = it.named ? groupKeyFor(it.payeeKey) : it.tag ? `tag-${it.tag}` : null;
    const key = group ? `${it.kind}:${group}` : it.key;
    const card = cards.get(key) || { key, kind: it.kind, who: it.who, items: [] };
    card.items.push(it);
    cards.set(key, card);
  }
  const list = [...cards.values()].map((c) => {
    const first = c.items[0];
    const guesses = new Set(c.items.map((i) => i.current));
    return {
      ...c,
      total: c2(c.items.reduce((t, i) => t + i.amount, 0)),
      latest: c.items.reduce((a, i) => (i.date > a ? i.date : a), ''),
      current: guesses.size === 1 ? first.current : '',
      suggest: suggestFor(first, past.get(first.payeeKey), categories)
    };
  }).sort((a, b) => (a.kind === b.kind ? b.total - a.total : a.kind === 'bank' ? -1 : 1));
  const picks = await categoryPicks(categories);
  return { today, cards: list, categories, picks, maybe: maybe || {}, sorted: done.rows[0]?.c || 0 };
}

const idsOf = (items, kind) => [...new Set((Array.isArray(items) ? items : [])
  .filter((i) => i && i.kind === kind).map((i) => Number(i.id)).filter((x) => Number.isInteger(x) && x > 0))].slice(0, 500);

/** One decision on any mix of lines. Returns what is needed to undo it. */
export async function sortItems({ items, category, taxMode, remember = false, by = '' } = {}) {
  const cat = String(category || '').trim();
  if (!cat) throw new Error('Choose a category.');
  if (cat.length > 60) throw new Error('That category name is too long.');
  const bankIds = idsOf(items, 'bank'), expIds = idsOf(items, 'expense');
  if (!bankIds.length && !expIds.length) throw new Error('Pick at least one transaction.');
  await ensureFinanceSchema();
  await ensureBankActivitySchema();
  const undo = { bank: [], expenses: [] };
  const failed = [];
  const filed = [];   // supplier payments just filed, so the screen can ask what each one paid
  let count = 0, rules = [];
  for (const id of bankIds) {
    const { rows } = await query(`SELECT *, to_char(activity_date,'YYYY-MM-DD') AS day FROM bank_activity WHERE id = $1`, [id]);
    try {
      const r = await promoteActivity(id, { category: cat, by });
      const a = rows[0];
      if (isSupplierPayment(cat)) {
        const made = await query('SELECT id FROM expenses WHERE ext_id = $1', [r.extId]);
        if (made.rows[0]) filed.push(made.rows[0].id);
      }
      undo.bank.push({
        extId: r.extId, date: a.day, amount: Number(a.amount), name: a.name, description: a.description, memo: a.memo,
        category: a.category, accountLabel: a.account_label, counterparty: a.counterparty, who: a.who_override,
        note: a.note
      });
      count++;
    } catch (e) { failed.push(e.message); }
  }
  if (expIds.length) {
    const r = await bulkCategorize({ ids: expIds, category: cat, taxMode: taxMode || (cat === 'Wages' ? 'none' : undefined), makeRule: remember, by });
    count += r.updated; rules = r.rules; undo.expenses = r.before;
    if (isSupplierPayment(cat)) filed.push(...expIds);
  }
  if (!count && failed.length) throw new Error(failed[0]);
  await releaseOrphans();
  return { count, rules, failed, undo, supplierPayments: filed };
}

/** Put the last decision back. Only lines a person sorted in the last day can be returned to the bank queue. */
export async function undoSort({ bank = [], expenses = [] } = {}) {
  await ensureFinanceSchema();
  await ensureBankActivitySchema();
  let count = 0;
  for (const a of (Array.isArray(bank) ? bank : []).slice(0, 500)) {
    if (!a?.extId || !/^\d{4}-\d{2}-\d{2}$/.test(a.date || '') || !(Number(a.amount) < 0)) continue;
    const gone = await query(
      `DELETE FROM expenses WHERE ext_id = $1 AND source = 'plaid' AND cat_source IN ('manual','bulk')
          AND reviewed_at > now() - interval '1 day' AND ROUND(amount + COALESCE(tax,0), 2) = $2`,
      [String(a.extId), c2(-Number(a.amount))]);
    if (!gone.rowCount) continue;
    await query(
      `INSERT INTO bank_activity (ext_id, activity_date, amount, pending, name, description, memo, category, account_label, counterparty, who_override, note)
       VALUES ($1,$2,$3,false,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (ext_id) DO NOTHING`,
      [a.extId, a.date, a.amount, a.name, a.description, a.memo, a.category, a.accountLabel, a.counterparty, a.who, a.note]);
    count++;
  }
  if (Array.isArray(expenses) && expenses.length) count += (await restoreCategorized(expenses)).updated;
  if (!count) throw new Error('Nothing could be undone.');
  await releaseOrphans();
  return { count };
}

/** "That was Ravi": a name typed by a person, which the bank feed never overwrites. */
export async function nameItems({ items, name } = {}) {
  const who = String(name || '').trim().slice(0, 120);
  if (!who) throw new Error('Type a name.');
  const bankIds = idsOf(items, 'bank'), expIds = idsOf(items, 'expense');
  if (!bankIds.length && !expIds.length) throw new Error('Pick at least one transaction.');
  await ensureBankActivitySchema();
  if (bankIds.length) await query(`UPDATE bank_activity SET who_override = $2 WHERE id = ANY($1::int[])`, [bankIds, who]);
  if (expIds.length) await annotateExpenses({ ids: expIds, payee: who });
  return { count: bankIds.length + expIds.length };
}
