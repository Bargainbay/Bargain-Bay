// What a waiting bank line probably was, and why. Pure (only lib/payee) so the tests and the screen share it.
import { distinctiveWords } from './payee';

// TD sends "View more E-TRANSFER ***Eg9 View more E-TRANSFER ***Eg9": the link text, twice.
export function cleanBankText(text) {
  const t = String(text || '').replace(/view more/gi, ' ').replace(/\s+/g, ' ').trim();
  const half = (t.length - 1) / 2;
  return Number.isInteger(half) && t[half] === ' ' && t.slice(0, half) === t.slice(half + 1) ? t.slice(0, half) : t;
}

// The word the sender typed on the e-transfer: SUPP, SALA, EXP, RLS.
export function transferTag(desc) {
  const m = /e-?\s?(?:tfr|transfer)\s+\*+\S+\s+([a-z]{3,4})\b/i.exec(String(desc || ''));
  const t = m ? m[1].toUpperCase() : '';
  return ['SUPP', 'SALA', 'EXP', 'RLS'].includes(t) ? t : '';
}

export const TAG_WORDS = { SUPP: 'Tagged SUPP: supplier', SALA: 'Tagged SALA: salary', EXP: 'Tagged EXP: expense', RLS: 'Tagged RLS' };

// A payee key worth grouping on: it must say who, not only how the money moved.
const NOT_A_NAME = new Set(['view', 'more', 'sala', 'supp', 'exp', 'rls', 'unknown']);
export function groupKeyFor(key) {
  return distinctiveWords(key).some((w) => !NOT_A_NAME.has(w)) ? key : null;
}

const fold = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/** The supplier-payment category that names this payee ("Supplier Payment Secondshop" for SECONDSHOP INC.). */
export function supplierCategoryFor(who, categories = []) {
  const w = fold(who);
  if (!w) return null;
  return categories.find((c) => {
    const m = /^\s*supplier payment[\s-]*(.+)$/i.exec(c);
    if (!m || /^other$/i.test(m[1].trim())) return false;
    const name = m[1].trim().split(/\s+/)[0];
    return fold(name).length >= 3 && w.startsWith(fold(name));
  }) || null;
}

/** { category, why } or null. Never applied by itself: a person presses it. */
export function suggestFor(item, past, categories = []) {
  const agreed = past?.category && past.count / (past.total || past.count) >= 0.7;
  if (agreed) return { category: past.category, why: `used ${past.count} of ${past.total || past.count} times before for them` };
  const supplier = item.named ? supplierCategoryFor(item.who, categories) : null;
  if (supplier) return { category: supplier, why: 'matches a supplier' };
  if (item.tag === 'SUPP') return { category: 'Supplier Payment - Other', why: 'the transfer was tagged SUPP' };
  if (item.tag === 'SALA') return { category: 'Wages', why: 'the transfer was tagged SALA' };
  if (/\bmsp\b|monthly plan fee|service charge|overdraft/i.test(`${item.bankDesc} ${item.who}`)) return { category: 'Card & bank fees', why: 'a bank or card-terminal fee' };
  // Somebody paid for different things at different times gets no one-press answer.
  if (item.current) return { category: item.current, why: "the bank's guess" };
  return null;
}
