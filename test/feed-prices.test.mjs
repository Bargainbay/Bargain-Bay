// The Meta feed quotes the price the site charges, including dated holiday stage prices.
import assert from 'node:assert/strict';
import { test } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { GET as meta } from '../app/feed/route.js';
import { decorate } from '../lib/pricing.js';
import { getAll } from '../lib/inventory.js';
import { setSetting } from '../lib/settings.js';
import { STAGE_KEY, stageIndex, clearStageCache } from '../lib/stage-prices.js';
import { torontoToday } from '../lib/constants.js';

test('the Meta feed price is the site price', async () => {
  const { client, done } = await withTestDb();
  try {
    await client.query(`INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, image_url) VALUES
      ('T-STAGE','LG','WDP6B','Laundry Pedestal','Pedestal','New in Box',200,300,'https://img.test/c.jpg')`);
    await setSetting(STAGE_KEY, { 'T-STAGE': [149.99, 149.99, 149.99] });
    clearStageCache();
    const [site] = await decorate(await getAll(), null);
    if (stageIndex(torontoToday()) >= 0) assert.equal(site.price, 149.99);
    const row = (await (await meta()).text()).split('\n').find((l) => l.startsWith('T-STAGE,'));
    assert.ok(row.includes(`,300.00 CAD,${site.price.toFixed(2)} CAD,`), row);
  } finally { clearStageCache(); done(); }
});
