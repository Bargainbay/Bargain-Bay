// The stock prices the invoice and quote screens quote: what the WEBSITE is asking today (sale and clearance prices
// included), for the owner and the reps alike (owner, 2026-11-30). Public prices — never a member's rate.
import { getAll } from './inventory';
import { decorate } from './pricing';

export async function sellingCatalog() {
  const units = await getAll().catch(() => []);
  try { return await decorate(units, null); } catch (e) {
    console.error('selling catalog: sale prices unavailable', e?.message || e);
    return units;
  }
}
