// What makes a profit figure less than certain, said plainly. No database: every screen shows the same sentences.
import { money, round2 } from './constants';

export function profitNotes({ meta, income = [], unsorted = 0, unsortedCount = 0 }) {
  const notes = [];
  if (unsorted > 0) notes.push({ key: 'unsorted', amount: unsorted, text: `${money(unsorted)} left the bank${unsortedCount ? ` in ${unsortedCount} lines` : ''} with no category. It is not counted, so profit reads higher than it is.`, href: '/admin/categorize', link: 'Sort them' });
  const missing = income.reduce((a, d) => a + (d.missing || 0), 0);
  const missingSales = round2(income.reduce((a, d) => a + (d.missingSales || 0), 0));
  if (missing) notes.push({ key: 'missingCost', amount: missingSales, text: `${missing} unit${missing === 1 ? '' : 's'} sold (${money(missingSales)}) with no cost on file, counted as if free. Profit reads high.`, href: '/admin/cost-fix', link: 'Fix costs' });
  if (meta?.check?.length) {
    const total = round2(meta.check.reduce((a, c) => a + c.amount, 0));
    const names = meta.check.slice(0, 4).map((c) => `${c.category} ${money(c.amount)}`).join(', ');
    notes.push({ key: 'check', amount: total, text: `${money(total)} counted as a cost may not be one (${names}). A deposit that comes back, or a refund already off the sale, should be refiled.`, href: '/admin/categorize', link: 'Check them' });
  }
  if (meta?.noTax?.count) notes.push({ key: 'noTax', amount: meta.noTax.total, text: `${meta.noTax.count} bills (${money(meta.noTax.total)}) have no HST answered, so they count in full. Answering them can only raise profit and lower the HST you send.`, href: '/admin/bookkeeping', link: 'Answer HST' });
  const vendorTax = round2(income.reduce((a, d) => a + (d.vendorTax || 0), 0));
  if (vendorTax > 0) notes.push({ key: 'vendorTax', amount: vendorTax, text: `Drop-off units are costed before tax (your rule). If the vendor gives no HST invoice, the real cost is ${money(vendorTax)} higher.` });
  return notes;
}
