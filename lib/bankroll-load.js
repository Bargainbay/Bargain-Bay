// One load for the Financial page's first section: link any card receipts the bank has since shown, then
// read the bankroll and the receipt list together, so what is on screen agrees with itself.
import { bankrollSummary } from './bankroll';
import { listReceipts, linkWaitingReceipts } from './receipts';
import { payBalances, linkWaitingPayments } from './pay-ledger';
import { getExtraCategories, categoryPicks } from './finance';
import { sortCategories } from './sort-queue';
import { plaidStatus } from './plaid';

export async function loadBankroll(date, opts = {}) {
  await linkWaitingReceipts().catch((e) => console.error('receipt linking failed', e?.message || e));
  await linkWaitingPayments().catch((e) => console.error('payment linking failed', e?.message || e));
  const summary = await bankrollSummary(date, opts);
  const receipts = await listReceipts(200).catch(() => []);
  const pay = await payBalances().catch(() => ({ people: [], names: [] }));
  const customCategories = await getExtraCategories().catch(() => []);
  // The same list and "Most used" buttons Sort money offers.
  const categories = await sortCategories().catch(() => []);
  const picks = await categoryPicks(categories).catch(() => []);
  // Banks that have stopped sending until somebody signs in again. Shown right under the total.
  const bankSignIn = await plaidStatus()
    .then((s) => s.institutions.filter((i) => i.needsReauth).map((i) => ({ itemId: i.itemId, institution: i.institution })))
    .catch(() => []);
  return { ...summary, receipts, pay, customCategories, categories, picks, bankSignIn };
}
