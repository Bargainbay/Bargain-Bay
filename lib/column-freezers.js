// The column freezer offer that leads the homepage (owner, 2026-12-20). Prices are read from the units on sale, so the
// banner always shows what checkout charges, and a brand (then the whole banner) drops off when its freezers sell.
import { money, productPath } from './constants.js';

export const COLUMN_FREEZERS = {
  Frigidaire: ['7405738040-017', 'S-ORD116219-015', 'S-ORD116219-016', 'S-ORD116275-042', 'S-ORD116275-043'],
  Electrolux: ['7405738040-015']
};
const DEAL_PRICE = 1799;

/** Slide data from the decorated units on sale, or null when none is left at the offer price. */
export function columnFreezerSlide(units) {
  const offers = Object.entries(COLUMN_FREEZERS).map(([brand, skus]) => {
    const left = units.filter((u) => skus.includes(u.id) && u.price <= DEAL_PRICE && u.compareAt > u.price);
    if (!left.length) return null;
    const u = left[0];
    const save = u.compareAt - u.price;
    return {
      brand, image: u.image, href: productPath(u), count: left.length,
      price: money(u.price), was: money(u.compareAt),
      save: money(Math.floor(save)).replace(/\.00$/, ''), off: Math.round((save / u.compareAt) * 100), saveValue: save
    };
  }).filter(Boolean);
  if (!offers.length) return null;
  const best = offers.reduce((a, b) => (b.saveValue > a.saveValue ? b : a));
  return { id: 'columns', offers, price: offers[0].price, bestSave: best.save };
}
