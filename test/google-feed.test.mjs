// The Google feeds carry the locked pair (as one set) and Vesta's range.
import assert from 'node:assert/strict';
import { test } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { syncVesta } from '../lib/vesta.js';
import { GET as feed } from '../app/api/merchant-feed/route.js';
import { GET as meta } from '../app/feed/route.js';
import { GET as local } from '../app/api/merchant-local-inventory/route.js';
import sitemap from '../app/sitemap.js';

test('set listing and orderable Vesta units reach Google; Vesta stays out of the in-store feed', async () => {
  const { client, done } = await withTestDb();
  const before = process.env.VESTA_ORDERING;
  process.env.VESTA_ORDERING = '1';
  try {
    await client.query(`INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, image_url) VALUES
      ('S-ORD116266-023','Electrolux','ELFW7437AW','Washer','Washer','New Scratch & Dent',600,1000,'https://img.test/a.jpg'),
      ('S-ORD116266-024','Electrolux','ELFE743CAW','Dryer','Dryer','New Scratch & Dent',700,1100,'https://img.test/b.jpg'),
      ('T-PED','LG','WDP6B','Laundry Pedestal','Pedestal','New in Box',200,300,'https://img.test/c.jpg')`);
    await syncVesta({ fetcher: async () => ({ ok: true, json: async () => ({ products: [{
      id: 7, handle: 'h', title: '30" Under Cabinet Range Hood', product_type: 'Under Cabinet', body_html: '', tags: [],
      variants: [{ price: '199.00', available: true }], images: [{ src: 'https://cdn.test/v.jpg' }] }] }) }) });

    const xml = await (await feed()).text();
    assert.ok(xml.includes('<g:id>S-ORD116266-023</g:id>'));
    assert.ok(!xml.includes('<g:id>S-ORD116266-024</g:id>'));
    assert.ok(xml.includes('<g:is_bundle>yes</g:is_bundle>'));
    assert.ok(xml.includes('<g:id>VS-7</g:id>'));

    const csv = await (await meta()).text();
    assert.ok(csv.includes('LG 27 Inch Laundry Pedestal, Black Steel - WDP6B (New in Box)'));

    const tsv = await (await local()).text();
    assert.ok(tsv.includes('S-ORD116266-023'));
    assert.ok(!tsv.includes('VS-7'));

    const urls = (await sitemap()).map((e) => e.url);
    // Vesta's pages are noindex, so the sitemap leaves them out; the shopping feed above still carries them.
    assert.ok(!urls.some((u) => u.endsWith('/VS-7') || u.endsWith('/vesta')));
  } finally {
    if (before === undefined) delete process.env.VESTA_ORDERING; else process.env.VESTA_ORDERING = before;
    done();
  }
});
