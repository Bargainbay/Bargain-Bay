// The line a promo code puts on a staff invoice. No imports: the form uses it too.
export const PROMO_PREFIX = 'Promo code ';
export const isPromoLine = (it) => it?.kind === 'discount' && String(it.description || '').startsWith(PROMO_PREFIX);
export const withoutPromoLines = (items) => (items || []).filter((it) => !isPromoLine(it));
