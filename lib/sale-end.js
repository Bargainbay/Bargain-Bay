// The end of the 2026 Black Friday / Cyber Monday sale (owner, 2026-11-30: "all prices go back to regular until next
// promo once today is over"). Runs from the 20-minute sale-integrity cron; does nothing until the day is over in Toronto,
// then works ONCE and records what it changed in the `sale_end_2026_cm` setting, which is also how to undo it.
import { query, hasDb } from './db';
import { getSettingStrict, setSetting } from './settings';
import { clearMemberRatesCache } from './member-rates';
import { torontoToday } from './constants';
import { audit } from './audit';

export const LAST_DAY = '2026-11-30';
export const DONE_KEY = 'sale_end_2026_cm';

// Units that were already marked down before the sale: they go back to THAT price, not to the tracker price.
export const RESTORE = {
  'SS-12345678-018': { price: 2999, warrantyMonths: 3, note: 'Owner price' },
  'SS-114430-012': { price: 3672.25, warrantyMonths: 12, note: null },
  'SS-Caledon-Lot-011': { price: 399, warrantyMonths: 3, note: 'Caledon lot - refurbished, 3-month warranty' }
};

// Member prices typed DURING the sale to hold members under the sale price. Each is removed only if it still holds that
// exact figure, so one somebody has changed since is left alone. Ones set before the sale are not listed.
const lot = (n, k) => `S-ORD${n}-${k}`;
export const SALE_MEMBER_PRICES = {
  'SS-11236-017': 919, 'SS-113407-021': 229, 'SS-114238-008': 850, 'SS-Haulaways-020': 1665,
  'SS-Storage-Lot-004': 351, 'SS-PS-INV117385-010': 249, 'SS-PS-INV117385-012': 107,
  [lot(116219, '009')]: 639, [lot(116219, '013')]: 959, [lot(116219, '015')]: 2031, [lot(116219, '016')]: 2031,
  [lot(116219, '019')]: 510, [lot(116219, '020')]: 510, [lot(116219, '024')]: 588, [lot(116219, '025')]: 588,
  [lot(116219, '026')]: 588, [lot(116219, '031')]: 549, [lot(116219, '032')]: 549, [lot(116219, '034')]: 1096,
  [lot(116219, '036')]: 876, [lot(116219, '039')]: 876,
  [lot(116266, '007')]: 689, [lot(116266, '008')]: 1922, [lot(116266, '011')]: 1206, [lot(116266, '013')]: 779,
  [lot(116266, '016')]: 987, [lot(116266, '017')]: 389, [lot(116266, '023')]: 574, [lot(116266, '024')]: 531,
  [lot(116266, '026')]: 432,
  // Sold during the sale; listed so a unit that comes back is not stuck at its sale figure.
  [lot(116266, '001')]: 848, [lot(116266, '002')]: 550, [lot(116266, '015')]: 864
};

// The markdowns that end: the sale's own, and the Diwali ones whose note says they ended Nov 8.
const ENDING = `(note ILIKE '%black friday%' OR note ILIKE 'diwali price%')`;

export async function endCyberMondaySale({ now = new Date() } = {}) {
  if (!hasDb()) return { skipped: 'no database' };
  if (torontoToday(now) <= LAST_DAY) return { skipped: 'sale still on' };
  if (await getSettingStrict(DONE_KEY, null)) return { skipped: 'already done' };

  const { rows } = await query(
    `SELECT sku, price, warranty_months, note FROM clearance WHERE active = true AND ${ENDING}`
  );
  let restored = 0;
  for (const r of rows) {
    const back = /black friday/i.test(r.note || '') ? RESTORE[r.sku] : null;
    if (back) {
      await query(
        `UPDATE clearance SET price = $2, warranty_months = $3, note = $4, updated_at = now() WHERE sku = $1`,
        [r.sku, back.price, back.warrantyMonths, back.note]
      );
      restored += 1;
    } else {
      await query(`UPDATE clearance SET active = false, updated_at = now() WHERE sku = $1`, [r.sku]);
    }
  }

  const stored = (await getSettingStrict('member_price_overrides', null)) || {};
  const kept = { ...stored };
  const removedMember = {};
  for (const [sku, price] of Object.entries(SALE_MEMBER_PRICES)) {
    if (sku in kept && Number(kept[sku]) === price) {
      removedMember[sku] = kept[sku];
      delete kept[sku];
    }
  }
  if (Object.keys(removedMember).length) {
    await setSetting('member_price_overrides', kept);
    clearMemberRatesCache();
  }

  const summary = `Sale ended: ${rows.length - restored} markdowns switched off, ${restored} put back to the earlier price, `
    + `${Object.keys(removedMember).length} sale member prices removed`;
  await setSetting(DONE_KEY, {
    at: new Date(now).toISOString(),
    before: rows.map((r) => ({ sku: r.sku, price: Number(r.price), warrantyMonths: r.warranty_months, note: r.note })),
    removedMember
  });
  await audit(null, { action: 'clearance.sale_end', entity: 'clearance', summary });
  return { ended: true, off: rows.length - restored, restored, memberPrices: Object.keys(removedMember).length };
}
