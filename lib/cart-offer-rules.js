// The abandoned-cart offer's figures. No imports: the browser uses these too.
export const CART_OFFER_PCT = 5;
export const CART_OFFER_MINUTES = 30;     // from the moment the shopper claims it, enforced server-side
export const CART_OFFER_CLAIM_DAYS = 3;   // how long the emailed link can be claimed
export const CART_OFFER_KEY = 'bb_offer'; // localStorage
export const CART_OFFER_EVENT = 'bb_offer_change';
export const clock = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
