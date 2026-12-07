// The Cyber Monday prices come off by themselves once Nov 30 is over in Toronto, once, and nothing else moves.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { getSettingStrict, setSetting } from '../lib/settings.js';
import { endCyberMondaySale, DONE_KEY } from '../lib/sale-end.js';

const rows = async () => Object.fromEntries((await query(
  'SELECT sku, price, warranty_months, note, active FROM clearance')).rows.map((r) => [r.sku, r]));

suite('the sale ends itself');
test('nothing moves on the last day; after midnight prices go back, once', async () => {
  const db = await withTestDb();
  try {
    const add = (sku, price, note) => query(
      'INSERT INTO clearance (sku, price, warranty_months, note, active) VALUES ($1, $2, 12, $3, true)', [sku, price, note]);
    await add('PLAIN', 500, 'Black Friday');
    await add('SS-12345678-018', 1999, 'Black Friday');
    await add('DIWALI', 595, 'Diwali price: 5% off, through Nov 8');
    await add('AGED', 300, 'Aged-stock clearance');
    await setSetting('member_price_overrides', { 'SS-11236-017': 919, 'SS-113407-021': 200, 'SS-12345678-018': 2499 });

    // 11:59pm Toronto on Nov 30.
    equal((await endCyberMondaySale({ now: new Date('2026-12-01T04:59:00Z') })).skipped, 'sale still on');
    equal((await rows()).PLAIN.active, true);

    const r = await endCyberMondaySale({ now: new Date('2026-12-01T05:00:30Z') });
    equal(r.off, 2);
    equal(r.restored, 1);
    equal(r.memberPrices, 1);
    const after = await rows();
    equal(after.PLAIN.active, false);
    equal(after.DIWALI.active, false);
    equal(after.AGED.active, true, 'ordinary clearance stays');
    equal(Number(after['SS-12345678-018'].price), 2999);
    equal(after['SS-12345678-018'].warranty_months, 3);
    assert(after['SS-12345678-018'].active);
    const ov = await getSettingStrict('member_price_overrides', null);
    assert(!('SS-11236-017' in ov), 'the sale figure is removed');
    equal(ov['SS-113407-021'], 200, 'one changed since is left alone');
    equal(ov['SS-12345678-018'], 2499, 'one set before the sale stays');
    equal((await getSettingStrict(DONE_KEY, null)).before.length, 3);

    // A later "Black Friday" markdown is not swept up.
    await query(`UPDATE clearance SET active = true, note = 'Black Friday' WHERE sku = 'PLAIN'`);
    equal((await endCyberMondaySale({ now: new Date('2026-12-02T05:00:00Z') })).skipped, 'already done');
    equal((await rows()).PLAIN.active, true);
  } finally { db.done(); }
});
