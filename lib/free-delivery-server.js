// The server half of lib/free-delivery.js: measure the address, then apply the rule to the lines about to be saved.
// Degrades open — a failed lookup leaves the invoice exactly as typed.
import { quoteDelivery } from './delivery-fee';
import { applyFreeDelivery, withoutIncludedLine, isPlainDeliveryLine, FREE_DELIVERY_AUTO_FROM } from './free-delivery';
import { torontoToday } from './constants';

/**
 * @param previous on an edit, the stored lines: a sale already CHARGED for delivery keeps its charge.
 * @param onDate the sale's date (YYYY-MM-DD); blank means today.
 */
export async function withFreeDelivery(items, {
  deliveryMethod, address, city, postal, addHst = false, taxInclusive = false, onDate = null, previous = null,
  quoteFor = quoteDelivery
} = {}) {
  // The old "included" line comes off on every save, whether or not the address can be measured.
  const clean = withoutIncludedLine(items, { taxInclusive: !!taxInclusive && !!addHst });
  const untouched = { items: clean, applied: clean !== items };
  try {
    if (deliveryMethod !== 'delivery' || !String(address || '').trim() || !String(city || '').trim()) return untouched;
    const day = /^\d{4}-\d{2}-\d{2}/.test(String(onDate || '')) ? String(onDate).slice(0, 10) : torontoToday();
    if (day < FREE_DELIVERY_AUTO_FROM) return untouched;
    if (previous?.some((l) => isPlainDeliveryLine(l) && Number(l.amount) > 0)) return untouched;
    const quote = await quoteFor({ address, city, postal });
    const r = applyFreeDelivery(clean, { quote, now: new Date(`${day}T17:00:00Z`), taxInclusive: !!taxInclusive && !!addHst });
    return { ...r, applied: r.applied || untouched.applied };
  } catch (e) {
    console.error('free delivery check failed', e?.message || e);
    return untouched;
  }
}
