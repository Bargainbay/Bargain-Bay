// Sorting bank lines on a call (owner, 2026-12-07: "sort financial lines over the phone with me if I'm ever busy").
// The same list and the same functions as Sort money (lib/sort-queue.js), so the phone and the screen cannot disagree.
// Sorting and recording a cash deposit are `gated` in lib/manager-policy.js: read back, then a yes on a later turn.
// Nothing here moves money; it records what already happened.
import { query } from './db';
import { logAction } from './manager-actions';
import { sortQueue, sortItems, undoSort, nameItems } from './sort-queue';
import { ensureBankActivitySchema, sortIncome, INCOME_CATEGORIES } from './bank-activity';
import { addCashDeposit } from './bankroll';
import { torontoDay } from './manager-business';

const S = (props = {}, required = []) => ({ type: 'object', properties: props, required });
const str = (d) => ({ type: 'string', description: d });
const numb = (d) => ({ type: 'number', description: d });
const T = (name, description, input_schema = S()) => ({ name, description, input_schema });
const c2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const dollars = (v) => `$${c2(v).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const BY = 'manager@bargainbay.ca';

export const TOOLS_E = [
  T('bank_lines_to_sort', 'Bank lines waiting for someone to say what they were, biggest first, with the allowed categories. Say them ONE at a time. kind: "out" (money sent, not yet in the books, the default), "in" (money received, not labelled), "unconfirmed" (already counted as a cost under a guess). Read only.',
    S({ kind: { type: 'string', enum: ['out', 'in', 'unconfirmed'] }, search: str('Only lines whose name or amount contains this.') })),
  T('sort_bank_line', 'File one or more bank lines under ONE category, when HE says what they were. Use line and amount exactly as bank_lines_to_sort gave them, and a category from its list. Read back, runs after his yes. Never guess a category for him.',
    S({ lines: { type: 'array', items: S({ line: str('The line key, e.g. b1324.'), amount: numb('Its amount.'), who: str('Name on the line.'), date: str('Its date.') }, ['line', 'amount']) }, category: str('Exact category name.'), who_it_was: str('A name he gave for an unnamed line.') }, ['lines', 'category'])),
  T('undo_bank_sort', 'Put back the last sorting done on a call, when he says it was wrong. Done at once.'),
  T('record_cash_deposit', 'Record that cash from the till was taken to the bank, so it is not counted twice. Only when he says so. Read back, runs after his yes.', S({ amount: numb('Cash deposited.'), date: str('YYYY-MM-DD. Default today.') }, ['amount']))
];
export const TOOL_E_NAMES = new Set(TOOLS_E.map((t) => t.name));

export function readBackE(name, i = {}) {
  if (name === 'record_cash_deposit') return `record ${dollars(i.amount)} of cash as deposited to the bank${i.date ? ` on ${i.date}` : ''}`;
  const lines = Array.isArray(i.lines) ? i.lines : [];
  const each = lines.map((l) => `${dollars(l.amount)}${l.who ? ` ${l.who}` : ''}${l.date ? ` on ${l.date}` : ''}`).join(', and ');
  return `file ${each} as ${i.category}${i.who_it_was ? `, paid to ${i.who_it_was}` : ''}`;
}
export function amountOfE(name, i = {}) {
  if (name === 'record_cash_deposit') return Number(i.amount) || 0;
  return (Array.isArray(i.lines) ? i.lines : []).reduce((t, l) => t + (Number(l.amount) || 0), 0);
}

async function moneyIn() {
  await ensureBankActivitySchema();
  const { rows } = await query(
    `SELECT id, to_char(activity_date,'YYYY-MM-DD') AS date, amount, COALESCE(who_override, counterparty, name, description) AS who
       FROM bank_activity WHERE amount > 0 AND pending = false AND COALESCE(income_category,'') = '' ORDER BY amount DESC, id DESC LIMIT 500`);
  return rows.map((r) => ({ line: `i${r.id}`, id: r.id, date: r.date, amount: c2(r.amount), who: r.who || '' }));
}

async function list(i) {
  const kind = ['in', 'unconfirmed'].includes(i.kind) ? i.kind : 'out';
  let items, categories;
  if (kind === 'in') { items = await moneyIn(); categories = INCOME_CATEGORIES; } else {
    const q = await sortQueue();
    categories = q.categories;
    items = q.cards.filter((c) => c.kind === (kind === 'out' ? 'bank' : 'expense'))
      .flatMap((c) => c.items.map((it) => ({ line: it.key, date: it.date, amount: it.amount, who: it.who || it.tag || 'no name', filed_as: it.current || undefined, usually: c.suggest?.category || undefined })))
      .sort((a, b) => b.amount - a.amount);
  }
  const find = String(i.search || '').trim().toLowerCase().replace(/[$,]/g, '');
  const hits = find ? items.filter((l) => `${l.who} ${l.amount}`.toLowerCase().includes(find)) : items;
  return { kind, waiting: hits.length, total: c2(hits.reduce((t, l) => t + l.amount, 0)), lines: hits.slice(0, 6).map(({ id, ...l }) => l), categories };
}

// Every line is checked against what is really there BEFORE anything is written: a misheard line number must not file the wrong money.
async function sort(i, dept) {
  const lines = Array.isArray(i.lines) ? i.lines.slice(0, 10) : [];
  if (!lines.length) return { error: 'Which line?' };
  const kinds = new Set(lines.map((l) => String(l.line || '')[0]));
  const incoming = kinds.has('i');
  if (incoming && kinds.size > 1) return { error: 'Money in and money out are filed separately.' };
  const known = incoming ? INCOME_CATEGORIES : (await sortQueue()).categories;
  const category = known.find((c) => c.toLowerCase() === String(i.category || '').trim().toLowerCase());
  if (!category) return { error: `"${i.category}" is not one of the categories. Ask him which he means: ${known.join('; ')}.` };
  await ensureBankActivitySchema();
  const items = [];
  for (const l of lines) {
    const m = /^([bei])(\d+)$/.exec(String(l.line || ''));
    if (!m) return { error: `I do not have a line called ${l.line}. Nothing was changed.` };
    const id = Number(m[2]);
    const { rows } = m[1] === 'e'
      ? await query('SELECT amount + COALESCE(tax,0) AS amount FROM expenses WHERE id = $1', [id])
      : await query('SELECT abs(amount) AS amount FROM bank_activity WHERE id = $1 AND pending = false AND (amount < 0) = $2', [id, m[1] === 'b']);
    if (!rows[0] || Math.abs(c2(rows[0].amount) - c2(l.amount)) > 0.004) return { error: `Line ${l.line} is not ${dollars(l.amount)} any more. Read the list again. Nothing was changed.` };
    items.push({ kind: m[1] === 'e' ? 'expense' : m[1] === 'b' ? 'bank' : 'in', id });
  }
  let undo, count;
  if (incoming) {
    for (const it of items) await sortIncome(it.id, { category, who: i.who_it_was });
    undo = { income: items.map((x) => x.id) }; count = items.length;
  } else {
    if (i.who_it_was) await nameItems({ items, name: i.who_it_was });
    const r = await sortItems({ items, category, by: BY });
    undo = r.undo; count = r.count;
    if (!count) return { error: 'Nothing could be filed.' };
  }
  const said = `${count === 1 ? 'one line' : `${count} lines`}, ${dollars(amountOfE('sort_bank_line', i))}, filed as ${category}`;
  await logAction({ kind: 'sort_bank_line', summary: said, detail: { dept, undo }, via: 'voice' });
  return { ok: true, said, ...(/^supplier payment/i.test(category) ? { note: 'Which supplier bill it paid is not recorded yet. Ask if he wants it marked paid.' } : {}) };
}

async function undoLast(dept) {
  const { rows } = await query(
    `SELECT id, summary, detail FROM manager_actions
      WHERE kind = 'sort_bank_line' AND at > now() - interval '1 day' AND NOT (detail ? 'undone') ORDER BY id DESC LIMIT 1`);
  const last = rows[0];
  if (!last) return { error: 'There is no sorting from the last day to undo.' };
  const undo = last.detail?.undo || {};
  if (undo.income) for (const id of undo.income) await sortIncome(id, { category: '' });
  else await undoSort(undo);
  await query(`UPDATE manager_actions SET detail = detail || '{"undone":true}'::jsonb WHERE id = $1`, [last.id]);
  const said = `put back: ${last.summary}`;
  await logAction({ kind: 'undo_bank_sort', summary: said, detail: { dept }, via: 'voice' });
  return { ok: true, said };
}

export async function runToolE(name, i = {}, { dept = 'gm' } = {}) {
  switch (name) {
    case 'bank_lines_to_sort': return list(i);
    case 'sort_bank_line': return sort(i, dept);
    case 'undo_bank_sort': return undoLast(dept);
    case 'record_cash_deposit': {
      const r = await addCashDeposit({ date: i.date || torontoDay(), amount: i.amount, by: BY });
      const said = `${dollars(r.amount)} of cash recorded as deposited`;
      await logAction({ kind: name, summary: said, detail: { dept }, via: 'voice' });
      return { ok: true, said };
    }
    default: return { error: 'Unknown tool.' };
  }
}
