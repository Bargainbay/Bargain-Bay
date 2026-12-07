// A Vesta item with ordering on: it is in the Meta feed, the real checkout takes the order, and confirming it works.
import { suite, test, assert, equal } from './_harness.mjs';
import { sharedCheckoutDb } from './shared-checkout-db.mjs';
import { withoutDeliveryPromo } from './no-delivery-promo.mjs';
import { query, __useTestDatabase } from '../lib/db.js';
import { syncVesta } from '../lib/vesta.js';
import { POST } from '../app/api/checkout/route.js';
import { GET as feed } from '../app/feed/route.js';
import { updateOrderStatus } from '../lib/orders.js';

suite('Vesta ordering on — feed and checkout');

test('listed only while orderable, and an order goes through to confirmed', async () => {
  await sharedCheckoutDb();
  const saved = process.env.VESTA_ORDERING;
  try {
    await syncVesta({ fetcher: async () => ({ ok: true, json: async () => ({ products: [{
      id: 99001, handle: 'h', title: '30" Under Cabinet Range Hood', product_type: 'Under Cabinet', body_html: '<p>Quiet</p>', tags: [],
      variants: [{ price: '399.00', compare_at_price: '499.00', available: true }], images: [{ src: 'https://cdn/a.jpg' }, { src: 'https://cdn/b.jpg' }]
    }] }) }) });
    delete process.env.VESTA_ORDERING;
    assert(!(await (await feed()).text()).includes('VS-99001'), 'not advertised while it cannot be bought');
    process.env.VESTA_ORDERING = '1';
    const csv = await (await feed()).text();
    assert(csv.includes('VS-99001') && csv.includes('399.00 CAD') && csv.includes('https://cdn/b.jpg'));
    await withoutDeliveryPromo(async () => {
      const res = await POST(new Request('http://localhost/api/checkout', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.9.9.9' },
        body: JSON.stringify({ email: 'vestabuyer@gmail.com', name: 'Buyer', phone: '4165559911', paymentMethod: 'etransfer', skus: ['VS-99001'], deliveryMethod: 'delivery', address: '1 Main St', city: 'Pickering', postal: 'L1V 1A1' })
      }));
      const r = await res.json();
      equal(res.status, 200);
      const o = (await query('SELECT * FROM orders WHERE order_number = $1', [r.orderNumber])).rows[0];
      equal(Number(o.subtotal), 399);
      await updateOrderStatus(o.id, 'confirmed');
      equal((await query('SELECT status FROM orders WHERE id = $1', [o.id])).rows[0].status, 'confirmed');
    });
  } finally {
    if (saved === undefined) delete process.env.VESTA_ORDERING; else process.env.VESTA_ORDERING = saved;
    await query(`DELETE FROM vesta_products WHERE sku = 'VS-99001'`).catch(() => {});
    __useTestDatabase(null);
  }
});
