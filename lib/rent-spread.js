// Rent is paid for a calendar month, in one cheque or several, so the Financial page counts it by the DAY:
// a month's recorded rent over that month's days, for the days of the period that have already happened.
// A finished month adds back to exactly what was paid. No imports: tests run it as is.
export const isRent = (category) => /^\s*rent\b/i.test(String(category || ''));

const DAY = 86400000;
const at = (d) => Date.parse(`${d}T00:00:00Z`);

// months: [{ month: 'YYYY-MM', category, amount }]. from is inclusive, to exclusive, today counts.
// Returns [{ category, amount }] for the share that belongs to the period.
export function spreadRent(months, from, to, today) {
  const end = Math.min(at(to), at(today) + DAY);
  const out = new Map();
  for (const m of months) {
    const [y, mo] = m.month.split('-').map(Number);
    const first = Date.UTC(y, mo - 1, 1);
    const next = Date.UTC(y, mo, 1);
    const days = Math.max(0, (Math.min(end, next) - Math.max(at(from), first)) / DAY);
    if (!days) continue;
    out.set(m.category, (out.get(m.category) || 0) + (Number(m.amount) * days) / ((next - first) / DAY));
  }
  return [...out].map(([category, amount]) => ({ category, amount: Math.round(amount * 100) / 100 }));
}

// A carrier's bill covers weeks of runs and lands whenever it lands, so it is judged by the MONTH, never against
// one day or week (owner, 2026-12-07).
export const isCarrier = (category) => /carrier/i.test(String(category || ''));
